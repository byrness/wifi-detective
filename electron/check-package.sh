#!/bin/bash
# Checks the packaged app before it's released: the installer is intact, nothing private is inside, and the app opens.
#
#   electron/check-package.sh            Checks the installer in release/
#   electron/check-package.sh --signed   Also checks it's signed with an Apple certificate and approved by Apple
#
# If electron/sign.sh has run, also checks the update it made for installed copies.
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "FAILED: $1" >&2; exit 1; }

signed=""
if [ "${1:-}" = "--signed" ]; then signed=yes; fi
dmg=$(ls release/*.dmg)
work=$(mktemp -d)
pid=""
cleanup() {
  [ -n "$pid" ] && kill "$pid" 2> /dev/null && wait "$pid" 2> /dev/null
  hdiutil detach "$work/dmg" > /dev/null 2>&1
  rm -rf "$work"
}
trap cleanup EXIT

hdiutil verify -quiet "$dmg" || fail "the installer is damaged"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$work/dmg" "$dmg"
cp -R "$work/dmg/Wi-Fi Detective.app" "$work/"
app="$work/Wi-Fi Detective.app"
resources="$app/Contents/Resources"

codesign --verify --deep --strict "$app" || fail "the signature is invalid"
echo "ok: installer and signature"

if [ -n "$signed" ]; then
  xcrun stapler validate -q "$dmg" || fail "Apple's approval isn't attached to the installer"
  spctl --assess --type open --context context:primary-signature "$dmg" || fail "macOS would block the installer"
  spctl --assess --type execute "$app" || fail "macOS would block the app"
  # An app without a certificate has no team, and "not set" here
  team=$(codesign -dv "$app" 2>&1 | sed -n 's/^TeamIdentifier=//p')
  [ -n "$team" ] && [ "$team" != "not set" ] || fail "the app isn't signed with an Apple certificate"
  echo "ok: signed by team $team and approved by Apple"
fi

# macOS can block scans without asking if another app has the same ID (electron/after-pack.mjs)
id() { dwarfdump --uuid "$1" | cut -d " " -f 2; }
[ -n "$(id "$app/Contents/MacOS/Wi-Fi Detective")" ] || fail "the app has no ID"
electron=node_modules/electron/dist/Electron.app/Contents/MacOS/Electron # not there when a release is signed
if [ -f "$electron" ] && [ "$(id "$app/Contents/MacOS/Wi-Fi Detective")" = "$(id "$electron")" ]; then fail "the app still has Electron's ID"; fi
echo "ok: its own ID"

# An update that's wrong would leave people unable to update, so it has to be the same app as in the installer
[ "$(plutil -extract ElectronSquirrelPreventDowngrades raw "$app/Contents/Info.plist")" = "true" ] || fail "an update could put back an older version"
if [ -n "$signed" ] || [ release/releases.json -nt "$dmg" ]; then # one left from an earlier build is older
  field() { plutil -extract "$1" raw release/releases.json; }
  version=$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")
  zip="release/$(basename "$(field releases.0.updateTo.url)")"
  [ -f "$zip" ] || fail "the update is missing"
  [ "$(field currentRelease)" = "$version" ] && [ "$(field releases.0.version)" = "$version" ] || fail "the update file gives the wrong version"
  [ "$(field releases.0.updateTo.sha256)" = "$(shasum -a 256 "$zip" | cut -d " " -f 1)" ] || fail "the update doesn't match its checksum"
  mkdir "$work/update"
  ditto -x -k "$zip" "$work/update"
  updated="$work/update/Wi-Fi Detective.app"
  codesign --verify --deep --strict "$updated" || fail "the update's signature is invalid"
  cdhash() { codesign -dvvv "$1" 2>&1 | sed -n 's/^CDHash=//p'; }
  [ "$(cdhash "$updated")" = "$(cdhash "$app")" ] || fail "the update isn't the app in the installer"
  if [ -n "$signed" ]; then
    xcrun stapler validate -q "$updated" || fail "Apple's approval isn't attached to the update"
    spctl --assess --type execute "$updated" || fail "macOS would block the update"
  fi
  echo "ok: update for installed copies"
fi

# Other programs mustn't be able to run code as this app, or swap its files. Each setting is a 0 or 1 after a marker
node -e '
  const file = require("fs").readFileSync(process.argv[1]);
  const marker = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";
  const at = file.indexOf(marker) + marker.length + 2;
  const want = { 0: "0", 2: "0", 3: "0", 4: "1", 5: "1", 7: "0" }; // run as Node, NODE_OPTIONS, --inspect, check the files, only the packed files, file pages
  process.exit(at > marker.length + 1 && Object.entries(want).every(([i, v]) => String.fromCharCode(file[at + Number(i)]) === v) ? 0 : 1);
' "$app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework" || fail "a developer switch is still on"
echo "ok: developer switches are off"

# The Wi-Fi name helper is its own app, so it alone asks for Location access; the main app must never ask for it
helper="$app/Contents/Helpers/Wi-Fi Detective Network Name.app"
[ -x "$helper/Contents/MacOS/Wi-Fi Detective Network Name" ] || fail "the Wi-Fi name helper is missing"
plutil -extract NSLocationWhenInUseUsageDescription raw "$helper/Contents/Info.plist" > /dev/null || fail "the helper doesn't explain why it wants Location access"
if plutil -extract NSLocationWhenInUseUsageDescription raw "$app/Contents/Info.plist" > /dev/null 2>&1; then fail "the main app asks for Location access"; fi
if codesign -d --entitlements - "$app" 2> /dev/null | grep -q personal-information; then fail "the main app is allowed to ask for Location access"; fi
# With Apple's restrictions on (the "runtime" flag), macOS refuses Location access unless the helper is marked for it
if codesign -dv "$helper" 2>&1 | grep -q "flags=.*runtime"; then
  codesign -d --entitlements - "$helper" 2> /dev/null | grep -q personal-information.location || fail "the helper can't ask for Location access"
fi
"$helper/Contents/MacOS/Wi-Fi Detective Network Name" read | grep -q '"access"' || fail "the helper doesn't answer"
echo "ok: Wi-Fi name helper"

[ -s "$resources/licenses/THIRD-PARTY-NOTICES.txt" ] && [ -s "$resources/LICENSES.chromium.html" ] || fail "license notices are missing"
echo "ok: license notices"

# Scan data is a map of someone's network, and build paths contain a username
[ -z "$(find "$app" -name "*.db" -o -name "*.db-wal")" ] || fail "a database is in the package"
if grep -aq "wifi-detective.db-wal\|<nmaprun " "$resources/app.asar"; then fail "scan data is in the package"; fi
if grep -raqF "$HOME" "$app"; then fail "the package contains this computer's home folder path"; fi
echo "ok: no scan data or home folder path"

if curl -s -o /dev/null http://127.0.0.1:4546/; then fail "port 4546 is in use; quit Wi-Fi Detective first"; fi
"$app/Contents/MacOS/Wi-Fi Detective" --user-data-dir="$work/data" > "$work/log" 2>&1 &
pid=$!
for _ in $(seq 60); do
  curl -sf -o /dev/null http://127.0.0.1:4546/ && break
  kill -0 "$pid" 2> /dev/null || { cat "$work/log"; fail "the app closed while starting"; }
  sleep 0.5
done
[ -s "$work/data/data/wifi-detective.db" ] || { cat "$work/log"; fail "the app didn't make a database"; }
[ "$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:4546/api/state)" = 401 ] || fail "other programs can read scan data"
curl -sf http://127.0.0.1:4546/ | grep -q "<title>Wi-Fi Detective</title>" || fail "the dashboard didn't load"
echo "ok: the app opens and shows the dashboard"

kill "$pid"
wait "$pid" || true
pid=""
./electron/check-quit.sh "$app/Contents/MacOS/Wi-Fi Detective"
