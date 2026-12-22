#!/bin/bash
# Builds the helper app that reads the Wi-Fi network's name. It's its own small app so that macOS can ask for
# Location access on its behalf, and so the main app never has that access itself.
set -euo pipefail
cd "$(dirname "$0")/../.."

name="Wi-Fi Detective Network Name"
app="dist-electron/helpers/$name.app"
rm -rf "dist-electron/helpers"
mkdir -p "$app/Contents/MacOS"
swiftc -O -target arm64-apple-macos12 electron/wifi-name/main.swift -o "$app/Contents/MacOS/$name"

cat > "$app/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>io.github.byrness.wifi-detective.network-name</string>
  <key>CFBundleName</key><string>$name</string>
  <key>CFBundleDisplayName</key><string>Wi-Fi Detective</string>
  <key>CFBundleExecutable</key><string>$name</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><true/>
  <key>NSLocationUsageDescription</key><string>Wi-Fi Detective uses this only to read your Wi-Fi network's name, so it can keep each network's scans apart. It never reads where you are.</string>
  <key>NSLocationWhenInUseUsageDescription</key><string>Wi-Fi Detective uses this only to read your Wi-Fi network's name, so it can keep each network's scans apart. It never reads where you are.</string>
</dict>
</plist>
PLIST
codesign --force --sign - --identifier io.github.byrness.wifi-detective.network-name "$app"
echo "Built $app"
