# Wi-Fi Detective 🔍

**Find out what's on your home network, what's risky, and why your Wi-Fi is slow.**

[Website](https://byrness.github.io/wifi-detective/)

[![Download for Mac](https://img.shields.io/badge/Download_for_Mac-0369a1?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/byrness/wifi-detective/releases/latest)

For Macs with Apple silicon, on macOS 13 or later. On an Intel Mac, you can [run it from source](#run-from-source).

- **See every device** that answers on your network, with new ones pointed out after each scan.
- **Find risky settings**, such as open ports, weak Wi-Fi security and outdated software. Each one comes with why it matters and what to do, in plain language.
- **Spot cameras.** Each scan looks for cameras and video recorders on your network, and points out any you haven't trusted. It can't find one that's off, on another network or only recording to a memory card.
- **Know who's here.** Get a notification when a device joins or leaves, and see when each one visited.
- **Track down slow Wi-Fi.** See whether the problem is likely your Wi-Fi or something past your router.
- **Keep it private.** There's no account, and your scan data stays on your Mac.

Free and open source, under the [MIT license](LICENSE).

## What it looks like

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.png">
  <img src="docs/screenshots/overview-light.png" alt="The overview: a security score of 51 out of 100, 13 devices online with 1 new, and a map of which addresses on the network answered">
</picture>

<table>
<tr>
<td width="50%" valign="top">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/findings-dark.png">
  <img src="docs/screenshots/findings-light.png" alt="The Findings page listing nine issues by severity, starting with Telnet open on a printer">
</picture>

**Findings** ranks what to look at first, says why it matters and what to do, and notes what's new or fixed since the last scan. You can accept the ones you've decided to live with.

</td>
<td width="50%" valign="top">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/devices-dark.png">
  <img src="docs/screenshots/devices-light.png" alt="The Devices page listing each device with its type, address, open ports and whether it's trusted">
</picture>

**Devices** shows everything that answered, sorted by type, with its open ports and whether you've marked it as trusted. Devices that have gone offline are listed too, and one that was there a few minutes ago but didn't reply is marked “may be offline”.

</td>
</tr>
<tr>
<td width="50%" valign="top">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/device-dark.png">
  <img src="docs/screenshots/device-light.png" alt="A printer's device panel, with a high-severity Telnet issue, a Trust button and its identity details">
</picture>

**A device's panel** gives its issues, how it was identified and its open ports, and lets you trust it, name it, correct its type or add a note. A timeline shows when it came and went.

</td>
<td width="50%" valign="top">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/deep-scan-dark.png">
  <img src="docs/screenshots/deep-scan-light.png" alt="The printer's deep scan results: what it is, Telnet and SNMP warnings, response times and all its open ports">
</picture>

**A deep scan** checks every port on one device and explains what it found in plain words.

</td>
</tr>
<tr>
<td width="50%" valign="top">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/health-dark.png">
  <img src="docs/screenshots/health-light.png" alt="The Health page: a chart of the Wi-Fi signal over 24 hours, and how well the Wi-Fi works in four rooms, from a weak signal in the garage to an excellent one in the living room">
</picture>

**Health** charts your Wi-Fi signal and the speed tests you've run, compares the Wi-Fi in each room, and shows which devices have a weak signal, apart from the security score.

</td>
<td width="50%" valign="top">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/slowdown-dark.png">
  <img src="docs/screenshots/slowdown-light.png" alt="The slowdown check: likely past your router when it's busy, with reply times for the router and the internet, quiet and busy">
</picture>

**Where's the slowdown?** says whether a slow connection is likely your Wi-Fi or something past your router.

</td>
</tr>
</table>

The screenshots show a made-up network from `pnpm demo`, and match your Mac's light or dark appearance.

## Install the Mac app

For Macs with Apple silicon, on macOS 13 or later.

1. Download the `.dmg` file from the [latest release](https://github.com/byrness/wifi-detective/releases/latest), open it, and drag Wi-Fi Detective to Applications.
2. Open the app, and click **Open** when macOS asks whether you're sure.
3. Run your first scan, and click **Allow** when macOS asks about finding devices on your local network. Without this, the app can't check anything, so it stops the scan and tells you.

Versions after 0.5.0 update themselves. The app tells you when there's a new version, and nothing is downloaded until you click **Update**. Then restart when it suits you, or it installs when you quit. You can also choose **Wi-Fi Detective > Check for Updates…**, or turn the daily check off under **Settings > App updates**.

To update version 0.5.0 or older, download the new version and replace the old one. Your data is kept either way.

## Run from source

Needs macOS, Node 22.13 or newer, and [pnpm](https://pnpm.io/installation) (`npm install -g pnpm`). This is also the way to use it on an Intel Mac.

```bash
pnpm install
pnpm start            # builds the dashboard, and prints the link to open it
```

| Command | What it does |
| --- | --- |
| `pnpm dev` | Development with hot reload, with the dashboard on http://127.0.0.1:5173 |
| `pnpm test` | Runs the automated tests |
| `pnpm lint` | Looks for common mistakes in the code |
| `pnpm demo` | Shows the dashboard with a made-up network, at http://127.0.0.1:4550, without scanning |
| `pnpm site:dev` | Shows the public website, with hot reload, at http://127.0.0.1:5174 |
| `pnpm app:start` | Opens the Mac app without packaging it |
| `pnpm app:build` | Builds the installer in `release/` |

If scans are blocked, turn on your terminal app or `node` under **System Settings > Privacy & Security > Local Network**.

Both versions run a small server that binds to `127.0.0.1` only and rejects requests whose `Host` header isn't localhost, so other machines can't reach it. It also refuses changes asked for by any web page other than the dashboard, so a website you visit can't start a scan, and other sites can't show the dashboard inside their own pages.

Other programs on your Mac can't use it either, because every request needs a key. The Mac app makes a new one each time it opens and adds it to its own window's requests. In a browser, the link that `pnpm start` prints puts the key in a cookie, so you only need the link once in each browser. That key is kept in the data folder, or you'd need a new link after every restart. To replace it, delete `dashboard-key` there and start the server again. A program running as you that can read the data folder can still read your scans.

## What it checks

| Area | How |
| --- | --- |
| **Device discovery** | Ping sweep of your subnet + ARP table, Bonjour/mDNS browsing, UPnP/SSDP discovery, ONVIF camera discovery, reverse DNS via your router, and IPv6 neighbors |
| **Identification** | MAC manufacturer lookup (IEEE OUI database), hostnames, advertised services, UPnP and ONVIF model info, HTTP page titles |
| **Risky services** | SNMP with the default `public` community, NetBIOS names, and TCP probes of ~30 common ports: Telnet, FTP, RDP, VNC, exposed databases, Docker API, TR-069, camera/DVR ports… |
| **Wi-Fi security** | Encryption mode (open / WEP / WPA / WPA2 / WPA3), nearby open networks |
| **Network anomalies** | One MAC claiming several IPs (possible ARP spoofing), DNS pointing at an unexpected local server, UPnP port-forwarding on the router, router admin over plain HTTP |
| **Open to the internet** | Asks the router over UPnP which ports it forwards and to which device. It only reads the list. Some routers don't share it, or leave out ports opened by hand, and the app says when it couldn't get it |
| **IPv6** | Finds devices' IPv6 addresses and tries the same ports over IPv6, since a port can be closed on IPv4 and open there |
| **Software versions** | When nmap is installed, every scan identifies the software and version on each open port and checks it against a small built-in list of well-known vulnerabilities (offline; nothing is sent anywhere) |
| **Change tracking** | Remembers every device it has seen; new ones stay flagged until you **trust** them or mark them as **reviewed**, even if they leave |
| **Several networks** | Keeps each network's scans, history and findings apart, and lets you switch between them (see below) |
| **Router page** | The **Network** page links to your router's own settings page, when the scan found one and your Mac is on that network. It opens in your browser, and what you type there stays there |

### Several networks

Each network you scan gets its own history, so a device that's normal on one network still shows as new on another. A network is its router's MAC address plus its address range: scans from them always go to it, whatever it's called. It's named after the router (with the address range added if another network already has that name) until you rename it under **Settings**. Renaming only changes the label. The app follows the network your Mac is on and shows it automatically, even when you switch networks while it's open. On a network it hasn't scanned before, it says so and offers a scan. The picker above each page shows an earlier network's results; scans always check the network you're connected to. **Delete scans** (under **Scan history** or **Settings**) deletes everything saved about a network, after asking, so its next scan treats it as a network the app has never seen.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/networks-dark.png">
  <img src="docs/screenshots/networks-light.png" alt="The Networks settings: two networks, Home (connected) and Upstairs, each with its router, MAC address, address range and scan count, and Rename and Delete scans buttons" width="720">
</picture>

Two other choices are under **Settings**:

- **Trusted devices and nicknames** apply on every network by default. They can be kept separate for each network instead, for example when you scan a network you share with other people.
- **Wi-Fi network names** are off by default. Turned on, scans record the Wi-Fi name and list it with the network, and a network with an automatic name takes the first Wi-Fi name seen. Wi-Fi names are only labels, so a router's 2.4 GHz and 5 GHz names stay one network, while a guest network on its own address range is a network of its own. macOS only gives Wi-Fi names to apps with Location access, so turning this on in the Mac app makes macOS ask once. A small helper app inside Wi-Fi Detective (`Contents/Helpers`) asks for the access and reads only the network name, never your location. macOS may ask once more after you update from version 0.5.0 or older, because those weren't signed with an Apple certificate. Browser mode can't read the name, so it always uses the router.

### Automatic scans and notifications

Under **Settings**, you can have a network scanned every hour, 6 hours or day. It's off until you turn it on for that network, so your Mac never scans one you haven't chosen. Scans run while your Mac is awake, connected to that network, and the app (or the server, in browser mode) is running.

In the Mac app, **Keep running in the menu bar** lets it carry on after you close the window. It also sends a notification when a scan finds a new device or a new issue of medium severity or higher. You can turn notifications off.

### Who's here

Some devices only turn up now and then, such as a phone belonging to a friend of your kids. Under **Settings > Who's here**, your Mac can check who's on a network every 1, 2 or 5 minutes, and note when each device came and went. It's off until you turn it on for that network.

- **Notifications** (in the Mac app) can say when a device joins, leaves or both. Choose this for all the devices you haven't trusted, or for one device in its own panel, which comes first. Turning one on starts the checks too. They're ordinary macOS notifications, and clicking one opens the device.
- **Visits** are listed in each device's timeline, so you can spot a pattern such as Tuesday afternoons.
- **Leaving takes a while to notice.** Phones go quiet when they sleep, so a device only counts as gone after 15 minutes without an answer, or 30 or 60 if you prefer. The time shown is when it last answered. A phone that sleeps for longer can still look as if it left and came back.
- **Nothing is guessed about time when your Mac wasn't checking,** such as while it was asleep. Visits then say "or earlier" or "or later", and there's no alert about a device leaving.
- **Phones can change their private address,** for example after forgetting the network. One that does looks like a new device, so use the setting for devices you haven't trusted to catch it.

A check pings each address on the network (at most 254) and reads which devices answered. It doesn't look at ports or names, so scan to find out more about a new device. Checks wait while a scan or a test is running.

### Health

The **Health** page shows how well the connection works. It's separate from the security score, which it never changes.

- **Wi-Fi signal** is charted over the last 24 hours, 7 days or 30 days. It's checked every minute while the app (or the server, in browser mode) is running and your Mac is on the Wi-Fi of a network you've scanned, and past scans are included. Under **Settings**, you can check every 5 or 15 minutes instead, or turn it off. It's the signal at your Mac.
- **Rooms** compares the Wi-Fi around your home. Carry your Mac to a room, name it and click **Measure this room**. It takes about 10 to 15 seconds, reading the signal and timing replies from your router and from Cloudflare or Google. It then says whether the signal is weak there, whether the Wi-Fi is unreliable despite a good signal, or whether the problem isn't about that room. Measure a room again after moving the router to see what changed. Testing speed too is optional, and uses as much data as a speed test. It's the signal at your Mac, so a phone may do worse in the same spot.
- **Channel** shows the Wi-Fi channel your Mac was on in the last scan, how many nearby networks overlap it, and what to change if it's on the crowded 2.4 GHz band, on a channel other than 1, 6 or 11 there, or using a wider channel than that band has room for. It doesn't recommend a "best" channel, because macOS doesn't say how strong most nearby networks are, and can't tell them from your own access points.
- **Other devices** shows how well your router hears each device on its Wi-Fi, and which are weak. Only some routers share this, and for some others it's estimated (see below).
- **Internet speed** charts the speed tests you've run, over up to a year. **Run speed test** measures download and upload speed, and how long replies take when the connection is quiet and when it's busy. It uses `networkQuality`, the test built into macOS, which connects to Apple's servers. It takes about 30 seconds and can use several hundred megabytes, or 2 GB or more on a fast connection, so it only runs when you start it. Scans and speed tests never run at the same time, because each would spoil the other.
- **Where's the slowdown?** compares how quickly your router replies with how quickly the internet does, to tell a Wi-Fi problem from one past your router, which is usually the provider. It runs with each speed test, to see what happens when the connection is busy, or on its own as a **Quick check** that takes about 10 seconds. It sends `ping` messages to your router and to a public server: Cloudflare's `1.1.1.1`, or Google's `8.8.8.8` if that doesn't reply. On its own, that can't tell a provider problem from a router struggling with its internet side, so its answers say "likely".
- **Your provider's line** is part of the slowdown check when a router in your home says how it's doing, which the AT&T BGW320 does without a password. The app reads that before and after it times replies, so only errors that appear during the check count. If the internet is slow while they rise, or the line is down, the answer names your provider. A Cisco Meraki MX says whether each of its internet ports is working, also without a password, but not who your provider is or how many errors there were. It also works when your Mac is on another router that plugs into that one. A healthy line only clears the stretch between your home and the provider.

- **Data usage** charts how much your whole home downloads and uploads, over the last 24 hours, 7 days or 30 days. It appears once a router in your home has shared its totals, which the AT&T BGW320 does without a password, including when your Mac is on another router that plugs into it. The totals are read every hour while the app is running. Under **Settings**, you can choose 15 or 30 minutes, 6 hours or a day instead, or turn it off.
  - It's for the whole home. It can't say which device or site used the data.
  - The BGW320 only counts IPv4, so your provider's figure may be higher.
  - Usage is the difference between two readings. If they're too far apart to say when it was used, such as after your Mac was asleep, the amount is shown beside the chart instead of being guessed at. If the router restarts, some use before that is missing, and the page says so.
  - Each network keeps its own history, even when they share one internet line.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/usage-dark.png">
  <img src="docs/screenshots/usage-light.png" alt="Data usage over 7 days: total downloaded and uploaded, above a chart with a bar for every 6 hours, split into download and upload">
</picture>

The charts cover only as much time as there's data for, and widen up to the range you choose as more is collected. The charts and checks can also be shown as tables.

### Device signal from your router

Only a router knows how well it hears each device. Some list it on a status page that needs no password, some only after you sign in, and each scan can read it.

| Supported router | Where it comes from | What counts as weak or poor |
| --- | --- | --- |
| **AT&T BGW320** | The router's own list | 2 bars or fewer, out of 5 |
| **ASUS**, signed in (Mac app only) | The router's own list | Below -75 dBm |
| **ASUS**, not signed in | Estimated | 20% or more of replies lost |
| **TP-Link Deco** | Estimated | 20% or more of replies lost |
| **Cisco Meraki MX** | Estimated | 20% or more of replies lost |

A Deco doesn't share signal, a Meraki MX only lists devices in its online dashboard, and an ASUS router only shares signal after signing in. Without that, the scan makes a best effort instead: it sends each device 20 `ping` messages and looks at how many replies are lost and how long they take. That says how reliable the connection is, not how strong the signal is. Phones and other battery devices nap, so slow replies alone never count as poor, and a device that hardly replies is left out. If this Mac's own link to the router is unsteady, nothing is judged. The Health page says when results are estimated.

On other networks, nothing about signal is shown for other devices. If your router has a page like this, or you'd like estimates for it, you can [add support for it](CONTRIBUTING.md#add-support-for-a-router).

- **Devices** shows each one's connection, such as "5 GHz · 2 of 5 bars" "Ethernet" or "25% of replies lost", and has a **Weak signal** or **Poor connection** filter.
- **Health** sums it up under **Other devices**, with what might help, and says when a device keeps being weak.
- It's a snapshot from the last scan, and never affects the security score.
- The app only reads from the router, and never changes its settings. To stop it, turn off **Check device connections during scans** under **Settings**, which appears once a scan has found a router this works with.

**Signing in to an ASUS router** is optional, and only in the Mac app. After your first scan, go to **Settings**, then **Router details**. ASUS support has been tried on an RT-BE58 Go; other models may work.

- The username and password are encrypted with a key kept in your Mac's Keychain, in a file of their own that database backups don't include. macOS may ask you to allow that, and may ask once more after you update from version 0.5.0 or older.
- They're only sent to that router, over its HTTPS address. Most routers make their own certificate, which nothing can vouch for, so the app shows it and asks whether you trust it before sending anything. After that it only accepts that certificate. If it ever changes, the app stops and asks you again.
- Each scan signs in, reads the device list and signs out. If the router refuses the password, the app doesn't try it again until you sign in again, so it can't lock you out.
- A router login can change the router's settings, so only save it if you're comfortable with this app holding it. **Remove saved password** deletes it.

Devices behind a second router aren't listed separately, because the main router only sees that one.

### Accepting a finding

Some findings are fine as they are, such as a camera's video stream you use. **Accept this finding** moves it to its own list and stops it lowering the score, on that network only. If its details or severity change, it counts again. New devices can't be accepted: trust them or mark them as reviewed instead.

### Saving a report

**Save report** on the overview makes a single web page with the score, findings and devices, to keep or to send to someone who's helping you. It leaves out names and addresses unless you choose otherwise, listing devices as "Printer 1". The full version is a map of your network, so be careful who gets it.

### Deep scan

Open any device and press **Run deep scan** (usually two to three minutes) to dig further. It first checks where the device is now, because a router can give its old address to something else. If it can't be found, the scan stops and says so.

A deep scan:

- Tries **all 65,535 TCP ports**, checking known and common ones more carefully, and grabs each service's greeting, which often reveals software and OS versions (for example `OpenSSH … Debian`). Raw printing ports (9100 to 9107) are listed but never sent anything, because printers print whatever arrives there.
- Queries **UDP discovery services** directly: Bonjour, NetBIOS machine name, SNMP with the default `public` password, UPnP, ONVIF.
- Measures **ping patterns**: TTL for an OS guess, plus response-time swings that suggest a power-saving IoT radio.
- **Optional nmap integration:** if [nmap](https://nmap.org) is installed (`brew install nmap`), the open ports are also fingerprinted with nmap's version detection and its "default and safe" scripts, which give exact software versions and checks like anonymous FTP. If a device is too slow for those, nmap runs quicker checks instead, and the results say so. It runs without root (TCP connect scan), so OS fingerprinting and UDP scans aren't used. The app detects nmap automatically, and the device panel shows install instructions when it's missing.
- **Privileged scan (optional, needs nmap):** some checks need root: scanning the top 100 UDP ports, OS fingerprinting, and finding every DHCP server on the network (a second one is a classic man-in-the-middle setup). The app never runs as root. Instead, **Prepare command** gives you a `sudo nmap …` command to run yourself in Terminal. When nmap finishes writing its result file, the app imports it automatically and shows the OS fingerprint, open UDP services and any findings (TFTP, IPMI, outdated software). Its DHCP result goes to the dashboard (below). A command only counts on the network it was made for, so if your Mac joins another one, it's canceled.
- **DHCP check (network-wide, needs nmap):** the "DHCP servers" section lists every DHCP server found and when it was checked. Any server other than your router becomes a high-severity finding on the dashboard and lowers the score. **Check now** gives a quick `sudo nmap --script broadcast-dhcp-discover` command (about 10 seconds); every privileged device scan also updates it. A check older than 7 days is marked "Not checked recently" and stops counting toward findings and the score.
- Explains what it found in plain language, flags extra risks (open SNMP, network ADB, hidden Telnet), and links to a lookup of the manufacturer prefix.

Issues from a deep or privileged scan join the main findings and the score for 30 days, unless a later network scan shows they're gone.

Each scan produces a 0–100 security score, a prioritized list of findings with fixes, and a history chart.

## Architecture

At the center of Wi-Fi Detective is a small server that scans the network, stores the results and serves the dashboard. It starts in one of two ways: inside the Electron Mac app, which shows the dashboard in its own window, or from Node, for use in your browser. Everything past that point is the same code. It's TypeScript throughout: an Express server, a React dashboard built with Vite and Tailwind, and a shared set of types that keeps the two in step.

```mermaid
flowchart TB
  MAC["Mac app (Electron)<br/>electron/main.ts"]
  WEB["Browser mode (Node)<br/>server/index.ts"]
  UI["Dashboard<br/>in the app window or your browser<br/>client/"]
  subgraph app["Wi-Fi Detective server, on 127.0.0.1 only"]
    API["API and live updates<br/>server/app.ts"]
    SCAN["Scanner<br/>server/scanner/"]
    STORE[("Store and SQLite<br/>server/store/")]
  end
  TERM["Your Terminal<br/>optional sudo nmap"]
  LAN["Devices on your network"]

  MAC -- "starts" --> API
  WEB -- "starts" --> API
  UI <-- "HTTP and live events" --> API
  API --> SCAN
  API <--> STORE
  SCAN --> STORE
  SCAN -- "scans" --> LAN
  TERM -- "scans" --> LAN
  TERM -- "result file" --> API
```

### How the Mac app works

`electron/main.ts` starts the server inside Electron's main process, then opens a window that loads the dashboard from it over `127.0.0.1`, just as a browser would.

| | Mac app | Browser mode |
| --- | --- | --- |
| Starts from | `electron/main.ts` | `server/index.ts` |
| Runs on | The Node built into Electron, so there's nothing else to install | Your own Node |
| Address | `127.0.0.1:4546`, or any free port if that's taken | `127.0.0.1:4545`, or the port in `PORT` |
| Data | `~/Library/Application Support/Wi-Fi Detective/data` | `data/`, or the folder in `WIFI_DETECTIVE_DATA` |

- **Scanning stays in the main process,** so macOS links the local network permission to Wi-Fi Detective itself.
- **It only scans while it's running.** Closing the window quits the app, unless you've chosen to keep it in the menu bar (`electron/tray.ts`). If a scan or a Health page test is running, quitting asks first, then stops any `ping` or nmap commands it started.
- **It updates through Electron's own updater** (`electron/updates.ts`, with the steps in `server/updates.ts`). It reads `releases.json` from the newest published GitHub release. macOS only installs an update signed with the same Apple certificate, and never an older version. A copy run from source doesn't check.
- **Only one copy runs at a time,** because two would share one database. Opening it again brings the first window forward.

`pnpm app:build` packages it in five steps:

1. Vite builds the dashboard into `dist/`, and bundles the server and Electron code into `dist-electron/`.
2. `electron/licenses.mjs` collects the license notices of everything bundled, and stops the build if one is missing.
3. `electron/wifi-name/build.sh` compiles the Swift helper app that reads the Wi-Fi name. It's a separate app so that it alone can have Location access.
4. [electron-builder](https://www.electron.build) puts these together with Electron. `electron/after-pack.mjs` then removes the camera, microphone, Bluetooth and audio capture entries that Electron adds, since the app uses none of them. It also gives the app its own ID in place of the one every Electron app shares, which macOS uses to decide whether it may use the local network.
5. The result is saved as a `.dmg` in `release/`. It isn't signed with an Apple certificate, so it's only for your own Mac. For a release, `electron/sign.sh` then signs it and has Apple check it, and makes the `.zip` and `releases.json` that installed copies update from.

### What happens in a network scan

1. **Read the network:** find the router, subnet, DNS servers and Wi-Fi settings using macOS commands. Then confirm macOS allows access to the local network, and stop if it doesn't.
2. **Listen:** collect Bonjour, UPnP and ONVIF (camera) announcements. This comes first because replies are easy to miss once the ping sweep starts.
3. **Sweep:** ping every address (at most a /24, so 254 hosts), then read the ARP table to match IP addresses to MAC addresses. Then ask IPv6 devices to answer, and match their addresses the same way. macOS remembers a device for a few minutes after it leaves, so any that nothing was heard from are tried up to three more times, a couple of seconds apart. Many devices ignore pings, but they all have to answer ARP, so that's what decides. One that stays silent is kept in the list, marked “may be offline”, because it could just be asleep.
4. **Identify:** look up names, manufacturers and NetBIOS and SNMP replies.
5. **Check ports:** try about 30 common TCP ports on each device. Devices with an IPv6 address are tried over that too. If nmap is installed, it then identifies the software on the open ones.
6. **Analyze:** classify each device, apply the risk rules and calculate the score.
7. **Save and compare:** work out which network this is from the router and address range, store the scan against it, then compare it with that network's previous scan to mark what's new and what's resolved.

Alongside these, the scan asks each adapter in `server/routers/` whether it supports the router. If one does, it reads the router's list of devices in the background, signing in first if that's needed and a password is saved. That's limited to a minute, and a failure never stops the scan.

Between scans, the server keeps track of which network the Mac is on, in `server/scanner/connection.ts`. It runs `scutil` to hear from macOS when the network changes, then reads the router's MAC address (from the ARP table) and the address range, which takes about a tenth of a second and needs no permission. A check once a minute catches anything macOS doesn't announce, and starts an automatic scan if one is due. The dashboard uses this to show the connected network, or "not scanned yet".

A deep scan is a separate path for one device, in `server/scanner/deep.ts`. It checks known and common ports gently first, because small devices ignore many connections when they arrive quickly, then sweeps every port. If a port that was open before still hasn't answered, it lets the device recover and asks again. Deep scans use IPv4, so ports open only over IPv6 are named but not checked. Only one scan of either kind runs at a time. Privileged scans run outside the app, in your Terminal.

### Where things are

| Path | What it does |
| --- | --- |
| `client/src/` | React dashboard. `views.ts` lists its pages, and `api.ts` handles all communication with the server |
| `site/`, `vite.site.config.ts` | The public website. It shares the dashboard's stylesheet and the pictures in `docs/screenshots/` |
| `electron/` | The Mac app: window, menus, updates, menu bar icon, notifications, icon, license notices and packaging checks. `wifi-name/` is the helper that reads the Wi-Fi name |
| `electron-builder.yml`, `vite.electron.config.ts` | How the Mac app is bundled and packaged |
| `.github/workflows/` | `checks.yml` tests every pull request and builds the Mac app, `codeql.yml` looks for security problems, `release.yml` builds and checks the installer for a release, and `pages.yml` publishes the website |
| `docs/database.md` | [What's in the database](docs/database.md), with a diagram, and how to read it yourself |
| `tests/` | Automated tests, using made-up devices and databases |
| `shared/types.ts` | Types used by both the server and the dashboard |
| `shared/names.ts` | What a device is called, everywhere. A name you gave it always comes first |
| `server/app.ts` | Starts the server, and decides which requests it accepts |
| `server/access-key.ts` | The key that keeps other programs on the Mac from using the API |
| `server/routes/` | The API, one file for each part of the dashboard |
| `server/jobs/` | Work that runs in the background: scans, timed readings, checks of who's here, and importing privileged scan results |
| `server/live.ts` | What the server is doing now, and telling open dashboards about it |
| `server/current-network.ts` | Follows which network the Mac is on, and checks it hasn't changed before a result is saved |
| `server/index.ts` | Starts the server for browser mode |
| `server/store.ts`, `server/store/`, `server/db.ts` | Saving and reading scans, database setup, upgrades and backups. The rest of the app only uses `store.ts` |
| `server/log.ts` | The Mac app's error log: its size limit, and taking out private details |
| `server/updates.ts` | Finding, downloading and installing a new version of the Mac app |
| `server/schedule.ts` | When an automatic scan or another timed check is due, and what a notification says |
| `server/report.ts` | The saved report, with or without names and addresses |
| `server/net/` | How the app reaches the network and runs commands. Everything has a time limit, and the linter stops the rest of the server from going around it |
| `server/scanner/scan.ts` | Runs the steps above in order |
| `server/scanner/network.ts`, `discovery.ts` | Network details and finding devices |
| `server/scanner/ipv6.ts`, `upnp.ts` | IPv6 neighbors, and the router's list of forwarded ports |
| `server/scanner/access.ts` | Checks that macOS allows access to the local network |
| `server/scanner/connection.ts` | Which network the Mac is on, and listening for network changes |
| `server/scanner/presence.ts` | The quick check of who's here. `server/store/visits.ts` works out from it who came and went |
| `server/scanner/health.ts` | Reads the Wi-Fi signal, runs the speed test and times replies. `shared/slowdown.ts` turns those into an answer, and `shared/rooms.ts` does the same for a room. `shared/channel.ts` turns a scan's Wi-Fi details into channel tips |
| `server/routers/` | Reads how devices are connected from routers that list it. Each supported router has its own adapter file, and nothing outside this folder knows one brand from another |
| `server/router-logins.ts` | Router passwords people choose to save, encrypted by the Mac app |
| `server/routers/line.ts` | Finds a router that reports on the provider's line, for the slowdown check and data usage. `shared/usage.ts` turns its totals into bars |
| `server/scanner/wifi-name.ts` | Runs the Wi-Fi name helper, when that setting is on |
| `server/scanner/ports.ts`, `tcp.ts`, `probes.ts`, `nmap.ts` | TCP ports, UDP checks and the optional nmap integration |
| `server/scanner/analyze.ts`, `versions.ts` | Risk rules, scoring and known-vulnerable versions. Start here to add a check |
| `server/scanner/deep.ts`, `privileged.ts` | Single-device deep scans, and `sudo` commands and their results |
| `server/scanner/merge.ts` | Which deep and privileged scan findings still count |

### Design choices

- **The app never needs root.** Checks that do need it are handed to you as a command to run, and the app only reads the result file.
- **A blocked scan never looks like a clean one.** If macOS refuses local network access, the scan stops and saves nothing, instead of giving a good score to a network it couldn't check.
- **A scan through a VPN is refused.** When a VPN carries all of your Mac's traffic, a scan would look at the VPN instead of the devices around you, and find nothing wrong. The app says so and saves nothing. A VPN that only carries some traffic doesn't get in the way.
- **One device can't hold up a scan.** A device that sends its replies a little at a time could keep a scan waiting for hours. Each reply gets at most 10 seconds, and each device 30 seconds in all, which you can change under **Settings › Scan time limit**. What arrived by then is used.
- **Results stay with their network.** If your Mac changes networks during a scan or test, the result isn't saved, because devices left behind would look gone and their problems fixed.
- **The app window is just a web page.** It runs in Electron's sandbox with no access to Node or your files, can't use any permission except copying to the clipboard, and opens links in your normal browser.
- **nmap is optional.** The built-in scanner works alone, and nmap adds detail to what it finds.
- **Scan data stays on your machine.** The server makes one request to the internet per scan, automatic ones included, to [ipify](https://www.ipify.org), to find your public IP address. It sends no scan data. A speed test connects to Apple's servers, and it, the slowdown check and room checks send `ping` messages to Cloudflare or Google. Those only run when you start them. To find a router that yours plugs into, the slowdown check and the data usage readings send one `traceroute` message addressed to Cloudflare that is dropped at the second router it reaches. If you only have one router, that's your provider's equipment. It isn't sent through a VPN. Data usage readings only do this when your own router can't say, and turning them off under Settings stops it. The installed Mac app asks GitHub for the newest version when it opens and once a day, which you can turn off under Settings. GitHub sees your IP address and the app's version, but no scan data. The dashboard loads nothing from other sites; the research links open one only when you click them.
- **Findings have stable IDs**, such as `port:<mac>:23`, which is how the app can tell a new issue from an ongoing or resolved one.

## Notes

- macOS only for now (uses `arp`, `route`, `scutil`, `system_profiler`, `osascript` and `networkQuality`). No root/sudo needed.
- macOS hides the Wi-Fi network name (SSID) unless an app has Location access, so it shows as "Hidden" unless you turn on Wi-Fi names under Settings in the Mac app.
- Scan data is stored locally in a SQLite database (Node's built-in `node:sqlite`, so nothing extra to install). For each network it keeps full detail for the last 100 scans or 90 days, whichever is more, and the latest deep scan for every device. Visits are kept for 90 days, signal readings for 30, data usage readings for 32, and speed tests and slowdown checks until you delete the network's scans. The last 10 checks of each room are kept until you delete the room or the network's scans. Wi-Fi names, when turned on, are saved too. It's a detailed map of your home network, so treat it as private. [The database](docs/database.md) has a diagram of what's stored, and how to read it yourself.
  - **Mac app:** `~/Library/Application Support/Wi-Fi Detective/data`. Deleting the app leaves this folder behind.
  - **From source:** the `data/` folder, which is git-ignored.
  - The two don't share history. To start fresh, quit and delete the folder.
- Before a new version changes the database structure, it saves a copy in `backups/` inside that folder and keeps the newest three. An older version won't open data from a newer one.
- **Delete scans** under Settings erases a network from the database file, not just from view. It also deletes those copies and any nmap result files that aren't still being waited for, because they can hold the same details. Copies you've made yourself, including Time Machine's, aren't touched.
- **The Mac app keeps an error log,** so a problem can be looked into afterwards. It's in `~/Library/Application Support/Wi-Fi Detective/logs`, and **Help > Show Error Log** opens the folder.
  - It records errors and crashes, when scans start, reach each step and end, and when your Mac sleeps and wakes.
  - It never takes up more than 10 MB. You can choose from 1 to 50 MB under **Settings > Error log**. When it's full, the oldest entries are deleted to make room.
  - It stays on your Mac. IP and MAC addresses, web addresses, local network names and anything after a quotation mark are taken out before anything is written. An unusual error could still include a name, so look through it before you share it.
- The data folder's files can only be opened by your own account on the Mac.
- Only scan networks you own or have permission to test.

## Contributing

Bug reports, new checks and fixes are welcome. Start with the [contributing guide](CONTRIBUTING.md), and never post real network details in an issue or pull request. Report security problems privately, as the [security policy](SECURITY.md) explains.

## Releasing

New releases are signed with an Apple certificate and checked by Apple before they go out. [RELEASING.md](RELEASING.md) has the steps.

## Credits

- [Nmap](https://nmap.org) powers the optional version detection, privileged scans and DHCP check. It isn't included here: you install it yourself, and it has [its own license](https://nmap.org/npsl/). This project isn't affiliated with or endorsed by the Nmap Project.
- [oui-data](https://github.com/silverwind/oui-data) provides the manufacturer lookup, from the IEEE's public registry (BSD-2-Clause).
- [Inter](https://github.com/rsms/inter) and [Lexend](https://github.com/googlefonts/lexend) are the typefaces (SIL Open Font License 1.1).
- [Lucide](https://lucide.dev) provides the icons (ISC).
- [Electron](https://www.electronjs.org) runs the Mac app (MIT). The app includes the full notices for everything it bundles, under **Help > Third-Party Licenses**.

## License

Wi-Fi Detective's own code is under the [MIT license](LICENSE). Its dependencies keep their own licenses.
