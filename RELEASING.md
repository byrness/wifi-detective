# Releasing Wi-Fi Detective

1. Change `version` in `package.json` in a pull request, and merge it once its checks pass. `main` only accepts changes this way.
2. Update your local `main`, then tag that commit with the matching version, such as `v0.2.0`, and push the tag.
3. GitHub Actions runs the tests and builds the installer. The signing job then waits for approval: open the run under **Actions**, check it's the commit you meant, and approve it.
4. That job signs the installer with `electron/sign.sh`, waits for Apple to check it, which can take half an hour, and runs `electron/check-package.sh` on the result. A draft release is then created, with three files: the `.dmg` people download, and the `.zip` and `releases.json` that installed copies update from.
5. Check the draft has all three files, then publish it as the latest release, not a pre-release. That's when installed copies start offering it: they check once a day and when opened. Published releases can't be changed, so fixing one takes a new version.

The signing job needs five secrets, in a GitHub environment called `release` that only `v*` tags can use. Without them it stops, so an unsigned release can't go out by mistake.

| Secret | What it is |
| --- | --- |
| `MAC_CERTIFICATE` | The **Developer ID Application** certificate and its private key, exported from Keychain Access as a `.p12` file, in base64 |
| `MAC_CERTIFICATE_PASSWORD` | The password chosen when exporting it |
| `NOTARY_KEY` | The contents of an App Store Connect API key's `.p8` file. It's a team key with the Developer role |
| `NOTARY_KEY_ID` | That key's ID |
| `NOTARY_ISSUER` | The issuer ID shown above the list of keys |

## Testing an update

A version that can't update itself can't be fixed by an update, so test one before releasing a change to `electron/updates.ts`, `server/updates.ts` or `electron/sign.sh`. You need the certificate in your Keychain and a way to sign in to Apple (see `electron/sign.sh`).

1. Set `VITE_UPDATE_FEED=http://127.0.0.1:4878/releases.json` and `DOWNLOADS=http://127.0.0.1:4878`. Only a build made this way looks anywhere but GitHub, so never release one.
2. Build and sign a version, then raise `version` in `package.json` and do it again. Use versions higher than the one you have installed.
3. Serve the folder with the second one's `.zip` and `releases.json`: `python3 -m http.server 4878 --bind 127.0.0.1`.
4. Install the first one, open it, and update. Try both **Restart now** and quitting. It uses your real scan history, so back that up first.

## Rehearsing signing

To rehearse signing without any of these, run `SIGN_IDENTITY=- electron/sign.sh` with the path of an installer. That gives the app the same restrictions as a release, but doesn't send it to Apple.
