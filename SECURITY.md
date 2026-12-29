# Security

## Reporting a problem

Please don't open a public issue. Go to this repository's **Security** tab and choose **Report a vulnerability**, which only the maintainer can see.

Say what could happen, how to reproduce it, and which version you used. Leave out real network details, such as MAC addresses, public IP addresses, passwords and full reports.

This is a one-person project. I aim to reply within a week, and will tell you when a fix is released. I'm happy to credit you if you'd like.

## Supported versions

Only the latest release gets fixes.

## What counts

- Another device, a website or another account on your Mac being able to reach the app, start scans or read results
- Another program using the app's server without its key. A program that can already read your files can read the scans directly, so that alone doesn't count
- Saved router passwords being exposed, or sent anywhere but the router
- A device on the network making the app run code or show misleading results
- Scan data leaving your Mac in a way the README doesn't describe
- Problems with how releases are built or signed

A device wrongly identified, or a risk the app missed, is an ordinary bug. Please open an issue for those.

## Checking a download

Versions after 0.5.0 are signed with an Apple certificate and checked by Apple. To see who signed your copy, run this in Terminal:

```bash
codesign -dv "/Applications/Wi-Fi Detective.app"
```

It should include `TeamIdentifier=6D282KN292`.
