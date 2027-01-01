# Contributing to Wi-Fi Detective

Bug reports, new checks and fixes are all welcome. For anything large, please open an issue first so we can agree on the approach before you put time into it.

## Keep network details private

Scan results are a map of someone's home. This repository is public, so before you post an issue, pull request, commit or screenshot, remove:

- IP and MAC addresses, including your public IP address
- device names, nicknames and hostnames
- Wi-Fi network names
- database files and nmap result files

Use made-up examples instead, such as `192.0.2.10` and `00:00:5e:00:53:01`. Only scan networks you own or have permission to test.

For screenshots, use the demo instead of your own scans. `pnpm demo` serves the dashboard with a made-up network and can't scan. With it running, `pnpm screenshots` retakes the README's pictures in `docs/screenshots/`, in light and dark. It refuses to run against anything but the demo.

## Report a bug

[Open an issue](https://github.com/byrness/wifi-detective/issues) with:

- what you did, what you expected and what happened
- your macOS version, and whether you use the Mac app or run from source
- whether nmap is installed, and its version
- any error message, with the details above removed
- in the Mac app, the part of the error log from when it happened (**Help > Show Error Log**). Addresses are taken out of it, but check it for names

**Found a security problem in Wi-Fi Detective itself?** Don't describe it in public. Report it privately, as the [security policy](SECURITY.md) explains.

## Set up

You need macOS, Node 22.13 or newer, and [pnpm](https://pnpm.io/installation). [nmap](https://nmap.org) is optional, but install it if you're changing anything that uses it. Building the Mac app also needs the Swift compiler from the Xcode Command Line Tools (`xcode-select --install`).

```bash
git clone https://github.com/byrness/wifi-detective.git
cd wifi-detective
pnpm install
pnpm dev
```

Open the dashboard with the link it prints, which is at http://127.0.0.1:5173 and lets your browser in. You only need it once in each browser. If scans are blocked, turn on your terminal app or `node` under **System Settings > Privacy & Security > Local Network**.

pnpm refuses packages published in the last day, as protection against tampered releases. If an install fails for that reason, wait rather than turning the check off.

### Use a separate data folder

Test with throwaway data so a mistake can't damage your own history:

```bash
WIFI_DETECTIVE_DATA=/tmp/wifi-detective-test PORT=4600 pnpm start
```

`pnpm app:start` uses the same data as the installed Mac app unless you give it another folder:

```bash
pnpm app:start --user-data-dir=/tmp/wifi-detective-app-test
```

## Find your way around

The [architecture section](README.md#architecture) of the README explains how a scan works and what each file does. Common changes start here:

| To do this | Start with |
| --- | --- |
| Flag a risky open port | `PORT_RULES` in `server/scanner/analyze.ts`. If the port is new, also add it to `PORTS` in `server/scanner/ports.ts` |
| Flag a vulnerable software version | `RULES` in `server/scanner/versions.ts` |
| Improve how devices are identified | `classifyDevice` in `server/scanner/analyze.ts` |
| Support another router's device list | `server/routers/`. See [Add support for a router](#add-support-for-a-router) |
| Change the database structure | Add a new entry at the end of `MIGRATIONS` in `server/db.ts`. Never edit one that has been released. Then update [the database page](docs/database.md) |
| Change the API | `server/routes/`. Anything that runs in the background goes in `server/jobs/`. `tests/contract.test.ts` checks every route, including new ones |
| Change the dashboard | `client/src/components/` |
| Add a test | `tests/`, using the made-up devices in `tests/helpers.ts` |

### Writing a check

- **Avoid false alarms.** Only flag problems that are well documented and that you can detect reliably. For version rules, include the CVE number where there is one, and use exact version limits.
- **Write for someone who isn't a security expert.** Say what's wrong, why it matters and what to do about it.
- **Keep finding IDs stable.** IDs such as `port:<mac>:23` are how the app tells a new issue from an ongoing one.

### Add support for a router

Some routers list how well they hear each device. An **adapter** reads that list from one kind of router and returns it in a form the rest of the app understands. It's the only code that knows anything about that router, so adding one doesn't involve the scanner, the database or the dashboard.

Its list can be read if it's on a page that:

- opens over plain `http://` without signing in,
- opens over HTTPS without signing in, at a name the router sends you to and has a valid certificate for (`meraki-mx.ts` is an example, using `redirect` and `getNamed`), or
- opens after signing in with the router's own password, over HTTPS (see [Routers that need a password](#routers-that-need-a-password))

If it isn't, the app can still estimate connections (see below).

To add one:

1. **Write the adapter** in `server/routers/`, such as `example-ex3000.ts`. It implements `RouterAdapter` from `adapter.ts`, and `att-bgw320.ts` is a complete example.

   ```ts
   export const exampleEx3000: RouterAdapter = {
     name: "Example EX-3000",

     // The model if it's one you support, or null. This runs on everyone's network, so ask for one small page
     async detect(router) {
       const page = await router.get("/status.html");
       const model = page && cell(page, "Model");
       return model === "EX-3000" ? model : null;
     },

     // Each connected device by MAC address, or null if the page isn't what you expected
     async readDevices(router) {
       const page = await router.get("/devices.html", { timeoutMs: 20_000 });
       return page === null ? null : parseDevices(page);
     },
   };
   ```

2. **List it** in `ADAPTERS` in `server/routers/index.ts`.
3. **Add a sample** in `tests/routers/`: a copy of the router's pages with its real layout and made-up contents, and what your adapter should return. Then add it to `SAMPLES` in `tests/routers.test.ts`. That runs a set of checks on it, such as missing, changed and cut-off pages, and stops if an address could be real.
4. **Add it to the table** of supported routers in the README, with what counts as weak.
5. **Try it on the real router**, and compare the Devices page with the router's own list. Say in the pull request which model and firmware you used.

**If the router doesn't share signal,** the app can estimate it from how reliably each device replies to this Mac. Leave out `readDevices`, and set `estimate` and a note that tells people it's an estimate. `tplink-deco.ts` is an example. Its sample has `devices: null`.

```ts
estimate: true,
note: { tone: "info", text: "This router doesn't share how well it hears each device, so…" },
```

Any adapter can have a `note`, with the tone `"info"` or `"warning"`. It's shown with the results on the Health page. Leave it out if the results need no explaining. If the adapter sets `estimate`, it's only shown with estimates.

#### Routers that need a password

Open an issue first, because a router's password can change its settings. `asus.ts` is an example.

- **Set `signIn`** with the router's HTTPS port, how to sign in, and the page that signs out. `readDevices` then gets a `router` that's signed in.
- **Set `estimate` and a `note` too.** Signing in is optional and only possible in the Mac app, so most people see estimates.
- **Sign in once per scan.** Throw a `SignInError` if it fails, and mark it `final` unless trying the same password again is harmless. The app then stops until the person signs in again.
- **Only for the router's own password.** Leave out routers that want an online account, such as a TP-Link ID.
- **Never log, save or show** a username, password or session. The app stores logins, asks people to trust the router's certificate and checks it before anything is sent, and signs out afterwards.
- **Test it** against a stand-in router, as `tests/router-sign-in.test.ts` does, with made-up logins. Its sample in `tests/routers/` covers what happens before signing in.

What `readDevices` returns for each device:

| Field | Meaning |
| --- | --- |
| `type` | `"wifi"` or `"ethernet"` |
| `band` | Such as `"5 GHz"`, or null for a cable or if the router doesn't say |
| `strength` | `"strong"`, `"fair"` or `"weak"`, or null if it doesn't say. Follow the router's own levels if it has them. For a figure in dBm, use weak below -75 and strong from -65 up |
| `reading` | What the router shows, such as `"2 of 5 bars"` or `"-71 dBm"`. People see this |

#### Routers that report on the provider's line

If a status page says whether the internet line is up, and ideally counts its errors, set `line`. **Where's the slowdown?** then uses it, including when the Mac is on another router that plugs into this one.

- It must work **without signing in**, and be quick: about a second.
- `up` comes from the router's own wording. Return null if the page isn't what you expected.
- `errors` is the total since the router started. The app compares two readings. **Leave out dropped packets**, because routers drop some on purpose when the line is full.
- Add the page to your sample as `line`, with made-up numbers.

If it also counts the data going over the line, add `readTraffic` for the **Data usage** chart. Return bytes since the router started, and how long it has been on, so the app can tell when it restarts. Check that the numbers are for the internet line, not the home network, and that downloads and uploads are the right way round. Add the totals to your sample as `traffic`.

Rules for adapters:

- **Only use the `router` you're given** to reach the network. It reads pages from the router being scanned, limits their size and time, and doesn't follow redirects.
- **Only read.** Some routers change settings from an ordinary link, so never ask for a page that does something, such as restarting or clearing a list.
- **Don't trust the page.** Device and Wi-Fi names can contain anything, so make sure one can't be mistaken for the details you're looking for.
- **Return null when you're not sure.** An empty list means the router has no devices connected, so don't use it for a page you couldn't read.
- **Leave out devices that have left.** Many routers keep listing them.

**Saved pages are private.** A router's device list is full of real names and addresses. Never attach one to an issue or commit it, even for a moment, because Git keeps the history. Build the sample by typing made-up devices into the layout, rather than editing a real list.

## Ground rules

These protect the people who use the app, so changes that break them won't be merged:

- **Never run as root.** If a check needs `sudo`, give the user a command to run themselves.
- **Listen on `127.0.0.1` only,** and keep the `Host` and `Origin` header checks. An action must never be a `GET` request, because those aren't checked for `Origin`. Everything under `/api` also needs the access key (`server/access-key.ts`).
- **Keep scan data on the computer.** Don't add internet requests, analytics or online lookups without discussing it in an issue first.
- **Reach the network through `server/net/`,** so every request has a time limit and every command stops with the app. The linter checks this. If a rule is ever loosened, `tests/lint.test.ts` fails.
- **Look, don't attack.** No password guessing, exploits or tests that could disrupt a device.
- **Keep nmap optional,** and don't bundle it or copy its data files.
- **Never show a clean result for a check that couldn't run.** `tests/unknown.test.ts` tries missing details and bad readings, so add to it when a check depends on something new.
- **Never save a result to the wrong network.** Work that takes a while has to check the Mac is still on the network it started on, with `holdNetwork` and `saveOn` from `server/current-network.ts`. Saving anything without that check doesn't compile, and neither does scanning a remembered address. `tests/guards.test.ts` keeps it that way, so don't get around it with a cast.

## Before you open a pull request

Automated tests cover scoring, tracking and accepting findings, reviewing new devices, reports, reading a router's forwarded ports, automatic scan timing, keeping networks apart, following the connected network, discarding results when it changes, data usage readings, noticing devices come and go, signal history, reading a router's device list, updating the app, speed test results, finding a slowdown, database upgrades and the port-checking logic. They can't cover real devices, so please also check your change by hand and say in the pull request what you tested.

1. Run `pnpm typecheck`, `pnpm lint` and `pnpm test`. If you change how something is scored or stored, add or update a test. Claude Code runs all three by itself before it finishes, and is sent back if one fails (`.claude/hooks/quality-checks.mjs`).
2. Run the kind of scan your change affects, and compare the result with what you know about your network.
3. For dashboard changes, run `pnpm check:dashboard`. It opens every page and device in the demo and fails on any browser error. Then check light and dark themes and a narrow window yourself. For changes to how networks are told apart or followed, switch Wi-Fi networks with the app open, including to one you haven't scanned.
4. For database changes, add a made-up database in the current structure to `tests/fixtures/` before you change it, and test the upgrade from it. Never edit the existing ones.
5. For changes to the Mac app or its packaging, quit Wi-Fi Detective, then run `pnpm app:build` and `./electron/check-package.sh`. If you change the window, menu bar or quitting, also try closing the window with the menu bar setting on and off.
6. Read through your changes for network details. Wi-Fi names count: use made-up ones in tests and examples.

Keep each pull request to one change, and explain why it's needed. New dependencies need a good reason and a license that allows them to be included in the app. If your change affects how people use the app, update the README too.

GitHub runs the type check, the linter, the tests, the dashboard check, the Mac app build and a security scan on every pull request. It also quits the built app at several moments while it opens. They need to pass before it's merged.

By contributing, you agree that your work is released under the project's [MIT license](LICENSE).
