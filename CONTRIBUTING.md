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

**Found a security problem in Wi-Fi Detective itself?** Don't describe it in public. Open an issue that only says you have a security report, and we'll arrange a private way to share it.

## Set up

You need macOS, Node 22.13 or newer, and [pnpm](https://pnpm.io/installation). [nmap](https://nmap.org) is optional, but install it if you're changing anything that uses it. Building the Mac app also needs the Swift compiler from the Xcode Command Line Tools (`xcode-select --install`).

```bash
git clone https://github.com/byrness/wifi-detective.git
cd wifi-detective
pnpm install
pnpm dev
```

The dashboard opens at http://127.0.0.1:5173. If scans are blocked, turn on your terminal app or `node` under **System Settings > Privacy & Security > Local Network**.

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
| Change the database structure | Add a new entry at the end of `MIGRATIONS` in `server/db.ts`. Never edit one that has been released |
| Change the dashboard | `client/src/components/` |
| Add a test | `tests/`, using the made-up devices in `tests/helpers.ts` |

### Writing a check

- **Avoid false alarms.** Only flag problems that are well documented and that you can detect reliably. For version rules, include the CVE number where there is one, and use exact version limits.
- **Write for someone who isn't a security expert.** Say what's wrong, why it matters and what to do about it.
- **Keep finding IDs stable.** IDs such as `port:<mac>:23` are how the app tells a new issue from an ongoing one.

## Ground rules

These protect the people who use the app, so changes that break them won't be merged:

- **Never run as root.** If a check needs `sudo`, give the user a command to run themselves.
- **Listen on `127.0.0.1` only,** and keep the `Host` and `Origin` header checks. An action must never be a `GET` request, because those aren't checked for `Origin`.
- **Keep scan data on the computer.** Don't add internet requests, analytics or online lookups without discussing it in an issue first.
- **Look, don't attack.** No password guessing, exploits or tests that could disrupt a device.
- **Keep nmap optional,** and don't bundle it or copy its data files.
- **Never show a clean result for a check that couldn't run.**

## Before you open a pull request

Automated tests cover scoring, tracking and accepting findings, reviewing new devices, reports, reading a router's forwarded ports, automatic scan timing, keeping networks apart, following the connected network, signal history, speed test results, finding a slowdown, database upgrades and the port-checking logic. They can't cover real devices, so please also check your change by hand and say in the pull request what you tested.

1. Run `pnpm typecheck` and `pnpm test`. If you change how something is scored or stored, add or update a test.
2. Run the kind of scan your change affects, and compare the result with what you know about your network.
3. For dashboard changes, check light and dark themes and a narrow window. For changes to how networks are told apart or followed, switch Wi-Fi networks with the app open, including to one you haven't scanned.
4. For database changes, add a made-up database in the current structure to `tests/fixtures/` before you change it, and test the upgrade from it. Never edit the existing ones.
5. For changes to the Mac app or its packaging, quit Wi-Fi Detective, then run `pnpm app:build` and `./electron/check-package.sh`. If you change the window, menu bar or quitting, also try closing the window with the menu bar setting on and off.
6. Read through your changes for network details. Wi-Fi names count: use made-up ones in tests and examples.

Keep each pull request to one change, and explain why it's needed. New dependencies need a good reason and a license that allows them to be included in the app. If your change affects how people use the app, update the README too.

GitHub runs the type check, the tests, the Mac app build and a security scan on every pull request. They need to pass before it's merged.

By contributing, you agree that your work is released under the project's [MIT license](LICENSE).
