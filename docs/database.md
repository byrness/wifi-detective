# The database

Wi-Fi Detective keeps everything it learns in one SQLite file on your Mac, `wifi-detective.db`. This page shows what's in it and how to read it yourself. For how the app uses it, see the [architecture section](../README.md#architecture) of the README.

It's a detailed map of your home network, so treat the file, and anything you copy out of it, as private.

- [How it fits together](#how-it-fits-together)
- [What each table holds](#what-each-table-holds)
- [Read the data yourself](#read-the-data-yourself)
- [Change the structure](#change-the-structure)

## How it fits together

Almost everything belongs to a **network**, which is one router and its address range. A network has **scans**, and a scan has the devices, services and findings it saw at that moment. What's true of a device over time, such as its name and whether you trust it, is kept apart from any scan.

The diagram shows each table's keys and main columns. Solid lines are links the database enforces. Dotted lines are matched by MAC address only, because a scan can keep details of a device that has since been forgotten.

```mermaid
erDiagram
    networks ||--o{ scans : "has"
    networks ||--o{ network_devices : "has seen"
    networks ||--o{ visits : "has"
    networks ||--o{ network_wifi_names : "is called"
    networks ||--o{ accepted_findings : "accepts"
    networks ||--o{ dhcp_checks : "has"
    networks ||--o{ privileged_requests : "waits for"
    networks ||--o{ signal_readings : "has"
    networks ||--o{ speed_tests : "has"
    networks ||--o{ connection_checks : "has"
    networks ||--o{ usage_readings : "has"
    networks ||--o{ room_checks : "has"
    scans ||--o{ observations : "saw"
    scans ||--o{ services : "found open"
    scans ||--o{ findings : "raised"
    scans ||--o{ script_results : "collected"
    devices ||..o{ network_devices : "is known on"
    devices ||..o{ observations : "was seen as"
    devices ||..o{ visits : "came and went"

    networks {
        text id PK
        text name
        text router_mac
        text cidr
        integer auto_scan_hours
        integer presence_minutes
        text presence_notify
        integer presence_gone_minutes
    }
    devices {
        text mac PK
        text nickname
        text hostname
        integer trusted
        text kind
        text note
    }
    network_devices {
        text network_id PK, FK
        text mac PK
        text first_seen
        text last_seen
        integer trusted
        text nickname
        text review
        text notify
    }
    visits {
        text network_id PK, FK
        text mac PK
        text started_at PK
        integer saw_arrival
        text last_at
        text ended
    }
    network_wifi_names {
        text network_id PK, FK
        text wifi_name PK
    }
    scans {
        text id PK
        text network_id FK
        text kind
        text target_mac
        text finished_at
        integer score
    }
    observations {
        text scan_id PK, FK
        text mac PK
        text ip
        text hostname
        text vendor
        text kind
        integer quiet
    }
    services {
        text scan_id PK, FK
        text mac PK
        text proto PK
        integer port PK
        text service
        text product
        text version
    }
    script_results {
        text scan_id FK
        text mac
        integer port
        text script_id
        text output
    }
    findings {
        text scan_id PK, FK
        text finding_key PK
        text severity
        text mac
        text title
        text first_seen_at
    }
    accepted_findings {
        text network_id PK, FK
        text finding_key PK
        text severity
        text note
        text accepted_at
    }
    dhcp_checks {
        text id PK
        text network_id FK
        text checked_at
        text servers_json
    }
    privileged_requests {
        text mac PK
        text network_id FK
        text command
        text output_path
    }
    signal_readings {
        text network_id PK, FK
        text at PK
        integer signal_dbm
    }
    speed_tests {
        text network_id PK, FK
        text at PK
        real down_mbps
        real up_mbps
    }
    connection_checks {
        text network_id PK, FK
        text at PK
        text quiet_json
        text busy_json
        text line_json
    }
    usage_readings {
        text network_id PK, FK
        text at PK
        text router
        integer received
        integer sent
    }
    room_checks {
        text network_id PK, FK
        text at PK
        text room
        integer signal_dbm
        text quiet_json
    }
    settings {
        text key PK
        text value
    }
```

## What each table holds

Deleting a network's scans under **Settings** deletes everything here that belongs to it, and overwrites the space it took up. Devices known from another network stay. Backups in `backups/` are deleted too, since each one is a copy of every network.

### Networks and devices

| Table | One row for each | Kept |
| --- | --- | --- |
| `networks` | Network you've scanned, with its name and its own settings | Until you delete its scans |
| `network_wifi_names` | Wi-Fi name seen with a network, if you turned that on | With its network |
| `devices` | Device ever seen, by MAC address: its names, your type and note, and your trust and nickname if those apply everywhere | Until no network has it |
| `network_devices` | Device on one network: when it was first and last scanned there, whether it needs a review, its alerts, and your trust and nickname if those are kept for each network | With its network |
| `visits` | Stretch of time a device was on a network, if **Who's here** is on | 90 days |

In `visits`, `ended` is empty while a device is still here, and `left` once it has gone. `unknown` means it went while nothing was checking, such as when your Mac was asleep. `saw_arrival` is 0 when the device was already there as checking began.

### Scans

| Table | One row for each | Kept |
| --- | --- | --- |
| `scans` | Scan. `kind` is `network`, `deep` or `privileged` | For each network, the last 100 network scans or 90 days, whichever is more. Deep and privileged scans for 90 days, and always the latest for each device |
| `observations` | Device in a network scan, as it was then. `quiet` is 1 if it was listed but didn't answer | With its scan |
| `services` | Open port on a device in a scan | With its scan |
| `script_results` | Piece of extra detail nmap found on a port | With its scan |
| `findings` | Issue a scan raised. `finding_key` stays the same from scan to scan | With its scan |
| `accepted_findings` | Issue you've chosen to live with | Until you stop accepting it, or with its network |
| `dhcp_checks` | Check for DHCP servers | 90 days, and always the latest for each network |
| `privileged_requests` | `sudo` command waiting for its result | Until the result arrives or you cancel it |

### Health

| Table | One row for each | Kept |
| --- | --- | --- |
| `signal_readings` | Reading of your Mac's Wi-Fi signal | 30 days |
| `usage_readings` | Reading of the router's data totals, in bytes since it started | 32 days |
| `speed_tests` | Speed test | With its network |
| `connection_checks` | Slowdown check | With its network |
| `room_checks` | Room check | The last 10 for each room |

### Settings

`settings` holds one row for each setting you've changed that applies to the whole app, with its value as JSON.

## Read the data yourself

> [!WARNING]
> **Only read the database. Don't edit it.** The app relies on its tables agreeing with each other, so a change made by hand can lose your history or stop the app opening. The commands below open it read-only, so they can't change anything. To change a name, trust or a setting, use the app.

The file is at:

- **Mac app:** `~/Library/Application Support/Wi-Fi Detective/data/wifi-detective.db`
- **From source:** `data/wifi-detective.db` in the project folder

macOS includes the `sqlite3` command. Which command to use depends on whether the app is running, because recent changes are kept in a second file while it is.

**While Wi-Fi Detective is running:**

```bash
sqlite3 -readonly -box "$HOME/Library/Application Support/Wi-Fi Detective/data/wifi-detective.db"
```

**After quitting it.** Never use this one while the app is running, because `immutable` tells SQLite that nothing else is using the file, so what you see could be wrong:

```bash
sqlite3 -box "file:$HOME/Library/Application Support/Wi-Fi Detective/data/wifi-detective.db?immutable=1"
```

If you see `unable to open database file` with the first command, the app isn't running. If you use another SQLite app, choose its read-only option.

At the `sqlite>` prompt, `.tables` lists the tables, `.schema visits` shows one, and `.quit` leaves.

### Example queries

Times are stored in UTC, so these convert them to your own.

Who came and went recently:

```sql
SELECT n.name AS network, COALESCE(d.nickname, d.hostname, v.mac) AS device,
       datetime(v.started_at, 'localtime') AS arrived, datetime(v.last_at, 'localtime') AS last_answered,
       COALESCE(v.ended, 'here') AS state
FROM visits v
JOIN networks n ON n.id = v.network_id
LEFT JOIN devices d ON d.mac = v.mac
ORDER BY v.started_at DESC LIMIT 20;
```

Devices you haven't trusted, and when a scan last found them. If you keep trust separate for each network, use `nd.trusted` instead of `d.trusted`:

```sql
SELECT n.name AS network, COALESCE(d.nickname, d.hostname, d.mac) AS device, datetime(nd.last_seen, 'localtime') AS last_seen
FROM network_devices nd
JOIN networks n ON n.id = nd.network_id
JOIN devices d ON d.mac = nd.mac
WHERE NOT d.trusted
ORDER BY nd.last_seen DESC;
```

Your latest scans:

```sql
SELECT datetime(s.finished_at, 'localtime') AS scanned, s.score, COUNT(o.mac) AS devices
FROM scans s JOIN observations o ON o.scan_id = s.id
WHERE s.kind = 'network'
GROUP BY s.id ORDER BY s.finished_at DESC LIMIT 10;
```

The structure can change in any new version, so a query of your own may need updating.

## Change the structure

This is for people working on the app. The structure is built by the numbered steps in `MIGRATIONS` in [`server/db.ts`](../server/db.ts), and SQLite's `user_version` records how many have run. Before an upgrade, the app saves a complete copy in a `backups` folder beside the database, and keeps the newest three.

To change it, add a step at the end and follow [the notes for contributors](../CONTRIBUTING.md#before-you-open-a-pull-request). Then update the diagram and tables above. A test fails if a table is missing here, or if the diagram names a column that doesn't exist.
