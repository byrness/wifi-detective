import assert from "node:assert/strict";
import net from "node:net";
import { describe, test, type TestContext } from "node:test";
import { describePort, tcpInsights } from "../server/scanner/deep.ts";
import { identify } from "../server/scanner/nmap.ts";
import type { Outcome } from "../server/net/command.ts";
import { readPage } from "../server/net/http.ts";
import { greeting, probe, RAW_PRINTING_PORTS } from "../server/net/tcp.ts";
import { askAgain, checkGently, sweep } from "../server/scanner/tcp.ts";
import { ports } from "./helpers.ts";

const quiet = () => {};

describe("checking a short list of ports", () => {
  test("asks again when a busy device ignores the first attempts", async () => {
    const asked = new Map<number, number>();
    const answersThirdTime = async (port: number) => {
      asked.set(port, (asked.get(port) ?? 0) + 1);
      return port === 80 || (port === 443 && asked.get(port) === 3);
    };
    assert.deepEqual(await checkGently([443, 80, 23, 80], answersThirdTime), [80, 443]);
    assert.deepEqual([...asked].sort((a, b) => a[0] - b[0]), [[23, 3], [80, 1], [443, 3]]); // stops once a port answers
  });

  test("never has more connections open than the limit", async () => {
    let [open, most] = [0, 0];
    await checkGently(Array.from({ length: 40 }, (_, i) => i + 1), async () => {
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 1));
      open--;
      return false;
    }, { concurrency: 8 });
    assert.equal(most, 8);
  });

  test("tells a real open port from a closed one", async () => {
    const server = net.createServer().listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const { port } = server.address() as net.AddressInfo;
    assert.equal(await probe("127.0.0.1", port, 1000), true);
    await new Promise((r) => server.close(r));
    assert.equal(await probe("127.0.0.1", port, 1000), false);
  });
});

describe("asking an open port what it is", () => {
  /** A stand-in service that says nothing until it's sent something. Uses the first of these ports that's free. */
  async function quietService(candidates: Iterable<number>) {
    let received = "";
    const server = net.createServer((sock) => {
      sock.on("error", () => {});
      sock.on("data", (chunk) => {
        received += chunk.toString();
        sock.end("HTTP/1.0 200 OK\r\nServer: Example\r\n\r\n");
      });
    });
    for (const port of candidates) {
      const listening = await new Promise<boolean>((resolve) => {
        const failed = () => resolve(false);
        server.once("error", failed);
        server.listen(port, "127.0.0.1", () => (server.off("error", failed), resolve(true)));
      });
      if (listening) {
        return {
          port: (server.address() as net.AddressInfo).port,
          received: () => received,
          close: () => new Promise((r) => server.close(r)), // waits for open connections, so nothing arrives later
        };
      }
    }
    return assert.fail("no free port to listen on");
  }

  test("sends nothing to a raw printing port", async () => {
    const printer = await quietService(RAW_PRINTING_PORTS);
    const found = await describePort("127.0.0.1", printer.port, AbortSignal.timeout(20_000));
    await printer.close();
    assert.equal(printer.received(), "");
    assert.deepEqual(found, { port: printer.port, service: "JetDirect (printer)", banner: undefined });
  });

  test("names every raw printing port without a banner", async () => {
    assert.deepEqual([...RAW_PRINTING_PORTS], [9100, 9101, 9102, 9103, 9104, 9105, 9106, 9107]);
    for (const port of RAW_PRINTING_PORTS) {
      assert.deepEqual(await describePort("127.0.0.1", port, AbortSignal.timeout(20_000)), { port, service: "JetDirect (printer)", banner: undefined });
    }
  });

  test("still nudges a quiet service on an ordinary port", async () => {
    const web = await quietService([0]);
    const found = await describePort("127.0.0.1", web.port, AbortSignal.timeout(20_000));
    await web.close();
    assert.match(web.received(), /^GET \/ HTTP\/1\.0\r\n/);
    assert.equal(found.banner, "HTTP · 200 OK · Example");
  });
});

describe("a service that sends its reply too slowly to ever finish", () => {
  const drip = async (t: TestContext, start: string) => {
    const server = net.createServer((sock) => {
      sock.write(start);
      const timer = setInterval(() => sock.write("x"), 100);
      sock.on("error", () => {}).on("close", () => clearInterval(timer));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    t.after(() => server.close());
    return (server.address() as net.AddressInfo).port;
  };
  const timed = async <T>(work: Promise<T>) => {
    const from = Date.now();
    const result = await work;
    assert.ok(Date.now() - from < 1500, `took ${Date.now() - from} ms`);
    return result;
  };

  test("is cut off at the deadline, keeping what it did say", async (t) => {
    const port = await drip(t, "SSH-2.0-Example");
    assert.match((await timed(greeting("127.0.0.1", port, AbortSignal.timeout(500)))).toString(), /^SSH-2\.0-Example/);
  });

  test("the same goes for a web page", async (t) => {
    const port = await drip(t, "HTTP/1.1 200 OK\r\nServer: Example\r\nContent-Type: text/html\r\n\r\n<title>Camera</title>");
    const page = await timed(readPage("127.0.0.1", port, false, AbortSignal.timeout(500)));
    assert.equal(page?.server, "Example");
    assert.match(page!.html, /<title>Camera<\/title>/);
  });

  test("and for headers that never end", async (t) => {
    const port = await drip(t, "HTTP/1.1 200 OK\r\nX-Example: ");
    assert.equal(await timed(readPage("127.0.0.1", port, false, AbortSignal.timeout(500))), null);
  });

  test("once a device's time is up, its other ports aren't tried", async (t) => {
    const port = await drip(t, "x");
    assert.equal((await greeting("127.0.0.1", port, AbortSignal.abort())).length, 0);
    assert.equal(await readPage("127.0.0.1", port, false, AbortSignal.abort()), null);
  });
});

describe("asking again about ports that were open before", () => {
  const quick = { waitMs: 200, pauseMs: 1 };

  test("waits for every port that answered before, not just the first", async () => {
    let asked443 = 0;
    const attempt = async (port: number) => {
      if (port === 443) return ++asked443 > 5;
      return port === 80 || (port === 631 && asked443 > 5); // 631 only answers once the device has recovered
    };
    assert.deepEqual(await askAgain([631, 9100], [80, 443], attempt, quick), [631]);
    assert.equal(asked443, 6);
  });

  test("still asks if the device never fully recovers", async () => {
    assert.deepEqual(await askAgain([631], [443], async (port) => port === 631, { waitMs: 20, pauseMs: 1 }), [631]);
  });

  test("does nothing when every known port has answered", async () => {
    assert.deepEqual(await askAgain([], [80], async () => assert.fail("shouldn't connect"), quick), []);
  });
});

describe("identifying services with nmap", () => {
  const ip = "192.0.2.2";
  const answered = `<nmaprun><host><address addr="${ip}" addrtype="ipv4"/><ports><port protocol="tcp" portid="80"><state state="open"/><service name="http"/></port></ports></host></nmaprun>`;
  const timedOut = `<nmaprun><host starttime="1" endtime="2" timedout="true"><address addr="${ip}" addrtype="ipv4"/></host></nmaprun>`;
  const nmap = (...replies: (string | Outcome)[]) => {
    const calls: string[][] = [];
    const say = (r: string | Outcome): Outcome => (typeof r === "string" ? { ok: true, text: r } : r);
    return { calls, ask: async (args: string[]) => (calls.push(args), say(replies[calls.length - 1]!)) };
  };

  test("runs once when the full checks finish", async () => {
    const { calls, ask } = nmap(answered);
    const r = await identify(ip, ask);
    assert.deepEqual([r.status, r.note, r.services.map((s) => s.port), calls.length], ["ok", undefined, [80], 1]);
  });

  test("falls back to quicker checks, and says the others didn't finish", async () => {
    const { calls, ask } = nmap(timedOut, answered);
    const r = await identify(ip, ask);
    assert.deepEqual([r.status, r.services.map((s) => s.port)], ["ok", [80]]);
    assert.match(r.note!, /didn’t finish/);
    assert.deepEqual(calls[1], ["--version-light"]);
  });

  test("an answer that's empty, cut off or about something else isn't a finished check", async () => {
    const cutOff = answered.replace("</nmaprun>", "");
    for (const reply of ["", "nmap: error", "<nmaprun>", cutOff, "<nmaprun></nmaprun>", answered.replace(ip, "192.0.2.3")]) {
      assert.equal((await identify(ip, nmap(reply).ask)).status, "error", reply);
      assert.equal((await identify(ip, nmap(timedOut, reply).ask)).status, "error", `quicker checks: ${reply}`);
    }
  });

  test("being stopped is a failure, whatever it had printed by then", async () => {
    const r = await identify(ip, nmap({ ok: false, error: "It took too long", finished: false, partial: answered }).ask);
    assert.deepEqual(r, { status: "error", note: "It took too long", services: [] });
  });

  test("a finished check that found nothing is still finished", async () => {
    const nothing = `<nmaprun><host><address addr="${ip}" addrtype="ipv4"/></host></nmaprun>`;
    assert.deepEqual(await identify(ip, nmap(nothing).ask), { status: "ok", services: [] });
  });

  test("reports a failure if both time out", async () => assert.equal((await identify(ip, nmap(timedOut, timedOut).ask)).status, "error"));
});

describe("sweeping every port", () => {
  test("covers all ports and reports only ones that weren't known", async () => {
    const seen = new Map<number, number>();
    const r = await sweep([80], async (p) => (seen.set(p, (seen.get(p) ?? 0) + 1), p === 80 || p === 5000), quiet, { total: 10_000 });
    assert.deepEqual(r, { found: [5000], answerRate: 1 });
    assert.equal(seen.size, 10_000);
    assert.equal(seen.get(80), 10); // only the repeat checks
  });

  test("finds a low port that was ignored in the opening rush", async () => {
    let n = 0;
    const r = await sweep([], async (p) => ++n > 3000 && p === 2323, quiet, { total: 20_000 });
    assert.deepEqual(r.found, [2323]);
  });

  test("measures how often known-open ports answer", async () => {
    let n = 0;
    const r = await sweep([80, 443], async (p) => (p === 80 || p === 443) && n++ % 4 === 0, quiet, { total: 8000 });
    assert.equal(r.answerRate, 0.25);
  });

  test("has no answer rate without a known-open port", async () => {
    assert.equal((await sweep([], async () => false, quiet, { total: 2000 })).answerRate, null);
  });
});

describe("explaining the results", () => {
  const labels = (over: Partial<Parameters<typeof tcpInsights>[0]>) =>
    tcpInsights({ open: [], answerRate: null, previouslyOpen: [], ipv6Only: [], responded: true, ...over }).map((i) => i.label);

  test("an awake device with no open ports is good news", () => assert.deepEqual(labels({}), ["No listening services found"]));
  test("a silent device isn't called safe", () => assert.deepEqual(labels({ responded: false }), ["No answer"]));
  test("nor is one whose known ports stopped answering", () => assert.deepEqual(labels({ previouslyOpen: [80] }), ["No answer"]));
  test("a missing port is mentioned", () => assert.deepEqual(labels({ open: ports(80), previouslyOpen: [80, 443], answerRate: 1 }), ["Listening services", "Not answering now"]));
  test("a port open only over IPv6 isn't called silent", () =>
    assert.deepEqual(labels({ open: ports(80), previouslyOpen: [80], ipv6Only: [23] }), ["Listening services", "Open over IPv6"]));
  test("nor is its device called free of services", () => assert.deepEqual(labels({ ipv6Only: [23] }), ["Nothing found over IPv4", "Open over IPv6"]));
  test("it isn't mentioned if it answered over IPv4 this time", () => assert.deepEqual(labels({ open: ports(23), ipv6Only: [23] }), ["Listening services"]));
  test("a device that ignored repeat checks gets a warning", () => assert.deepEqual(labels({ open: ports(80), answerRate: 0.4 }), ["Listening services", "Some checks ignored"]));
});
