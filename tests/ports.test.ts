import assert from "node:assert/strict";
import net from "node:net";
import { describe, test } from "node:test";
import { tcpInsights } from "../server/scanner/deep.ts";
import { checkGently, probe, sweep } from "../server/scanner/tcp.ts";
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
    tcpInsights({ open: [], answerRate: null, previouslyOpen: [], responded: true, ...over }).map((i) => i.label);

  test("an awake device with no open ports is good news", () => assert.deepEqual(labels({}), ["No listening services found"]));
  test("a silent device isn't called safe", () => assert.deepEqual(labels({ responded: false }), ["No answer"]));
  test("nor is one whose known ports stopped answering", () => assert.deepEqual(labels({ previouslyOpen: [80] }), ["No answer"]));
  test("a missing port is mentioned", () => assert.deepEqual(labels({ open: ports(80), previouslyOpen: [80, 443], answerRate: 1 }), ["Listening services", "Not answering now"]));
  test("a device that ignored repeat checks gets a warning", () => assert.deepEqual(labels({ open: ports(80), answerRate: 0.4 }), ["Listening services", "Some checks ignored"]));
});
