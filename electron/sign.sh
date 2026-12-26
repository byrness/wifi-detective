#!/bin/bash
# Signs the app inside an installer with an Apple certificate, has Apple check it (notarization), and replaces the
# installer with the result. Uses only Apple's tools, so no package from npm ever runs near the certificate.
#
#   electron/sign.sh release/Wi-Fi-Detective-1.2.3-arm64.dmg
#
#   SIGN_IDENTITY     The certificate's name or hash. Defaults to the "Developer ID Application" one in your Keychain.
#                     "-" is a rehearsal: the same steps and restrictions without a certificate or Apple's check.
#   NOTARY_KEY, NOTARY_KEY_ID, NOTARY_ISSUER   An App Store Connect API key: its .p8 file, its ID and the issuer ID
#   NOTARY_PROFILE    Or, instead of those three, a login saved with `xcrun notarytool store-credentials`
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)

fail() { echo "FAILED: $1" >&2; exit 1; }

[ $# = 1 ] && [ -f "$1" ] || fail "give the path of one installer"
dmg=$1
identity=${SIGN_IDENTITY:-Developer ID Application}

work=$(mktemp -d)
cleanup() {
  hdiutil detach "$work/dmg" > /dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

app_entitlements="$work/app.plist"
cp "$here/entitlements/app.plist" "$app_entitlements"
if [ "$identity" = "-" ]; then
  timestamp=--timestamp=none
  # Parts signed without a certificate have no team in common, so macOS would refuse to load one into another
  plutil -insert 'com\.apple\.security\.cs\.disable-library-validation' -bool true "$app_entitlements"
else
  timestamp=--timestamp
  # Checked first, so a missing login doesn't show up only after signing
  if [ -n "${NOTARY_PROFILE:-}" ]; then
    notary=(--keychain-profile "$NOTARY_PROFILE")
  elif [ -n "${NOTARY_KEY:-}" ] && [ -n "${NOTARY_KEY_ID:-}" ] && [ -n "${NOTARY_ISSUER:-}" ]; then
    notary=(--key "$NOTARY_KEY" --key-id "$NOTARY_KEY_ID" --issuer "$NOTARY_ISSUER")
  else
    fail "set NOTARY_PROFILE, or NOTARY_KEY, NOTARY_KEY_ID and NOTARY_ISSUER"
  fi
fi

sign() { codesign --force --sign "$identity" "$timestamp" --options runtime "$@"; }

# Changing the installer's own copy keeps its window layout. It needs some room for that
hdiutil convert -quiet "$dmg" -format UDRW -o "$work/edit.dmg"
hdiutil resize -size 1g "$work/edit.dmg"
hdiutil attach -quiet -nobrowse -mountpoint "$work/dmg" "$work/edit.dmg"
app="$work/dmg/Wi-Fi Detective.app"
frameworks="$app/Contents/Frameworks"

# Signing covers what's inside, so the innermost parts go first
echo "Signing"
for file in "$frameworks/Electron Framework.framework/Versions/A/Libraries/"*.dylib \
  "$frameworks/Electron Framework.framework/Versions/A/Helpers/"* \
  "$frameworks/Squirrel.framework/Versions/A/Resources/ShipIt"; do
  sign "$file"
done
for framework in "$frameworks/"*.framework; do sign "$framework"; done
for helper in "$frameworks/"*.app; do sign --entitlements "$app_entitlements" "$helper"; done
sign --entitlements "$here/entitlements/wifi-name.plist" "$app/Contents/Helpers/Wi-Fi Detective Network Name.app"
sign --entitlements "$app_entitlements" "$app"
codesign --verify --deep --strict "$app" || fail "the signature is invalid"

hdiutil detach -quiet "$work/dmg"
hdiutil convert -quiet "$work/edit.dmg" -format UDZO -imagekey zlib-level=9 -o "$work/signed.dmg"

if [ "$identity" = "-" ]; then
  echo "Rehearsal only: not sent to Apple"
else
  codesign --sign "$identity" --timestamp "$work/signed.dmg"
  echo "Waiting for Apple to check it"
  xcrun notarytool submit "$work/signed.dmg" "${notary[@]}" --wait --timeout 45m --output-format json > "$work/answer.json" || { cat "$work/answer.json"; fail "couldn't send it to Apple"; }
  if [ "$(plutil -extract status raw "$work/answer.json")" != "Accepted" ]; then
    cat "$work/answer.json"
    xcrun notarytool log "$(plutil -extract id raw "$work/answer.json")" "${notary[@]}" || true
    fail "Apple didn't accept it"
  fi
  # Attaches Apple's approval, so the app opens even when the Mac is offline
  xcrun stapler staple -q "$work/signed.dmg"
fi

mv "$work/signed.dmg" "$dmg"
echo "Done: $dmg"
