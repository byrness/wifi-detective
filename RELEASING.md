# Releasing Wi-Fi Detective

1. Change `version` in `package.json` in a pull request, and merge it once its checks pass. `main` only accepts changes this way.
2. Update your local `main`, then tag that commit with the matching version, such as `v0.2.0`, and push the tag.
3. GitHub Actions runs the tests and builds the installer. The signing job then waits for approval: open the run under **Actions**, check it's the commit you meant, and approve it.
4. That job signs the installer with `electron/sign.sh`, waits for Apple to check it, which can take half an hour, and runs `electron/check-package.sh` on the result. A draft release is then created.
5. Check the draft, then publish it. Published releases can't be changed, so fixing one takes a new version.

The signing job needs five secrets, in a GitHub environment called `release` that only `v*` tags can use. Without them it stops, so an unsigned release can't go out by mistake.

| Secret | What it is |
| --- | --- |
| `MAC_CERTIFICATE` | The **Developer ID Application** certificate and its private key, exported from Keychain Access as a `.p12` file, in base64 |
| `MAC_CERTIFICATE_PASSWORD` | The password chosen when exporting it |
| `NOTARY_KEY` | The contents of an App Store Connect API key's `.p8` file. It's a team key with the Developer role |
| `NOTARY_KEY_ID` | That key's ID |
| `NOTARY_ISSUER` | The issuer ID shown above the list of keys |

To rehearse signing without any of these, run `SIGN_IDENTITY=- electron/sign.sh` with the path of an installer. That gives the app the same restrictions as a release, but doesn't send it to Apple.
