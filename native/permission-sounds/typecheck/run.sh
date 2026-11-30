#!/usr/bin/env bash
# Type-check PermissionSoundsPlugin.swift WITHOUT a full Xcode build.
#
# Why this exists: 1.3.3 shipped a Swift file that had only been SYNTAX-checked
# (`swiftc -parse`). It failed to compile on Codemagic with
#   "overriding declaration requires an 'override' keyword"
# because CAPPlugin already declares checkPermissions:/requestPermissions:.
# A syntax check cannot catch that. This can.
#
# How: compile against the macOS SDK, which really does ship AVFAudio — so
# AVAudioPlayer (numberOfLoops, setVolume(_:fadeDuration:)), Timer, FileManager
# and NotificationCenter are TYPE-CHECKED FOR REAL. The two iOS-only surfaces
# are stubbed (Capacitor and AVAudioSession); UIKit is left out by the plugin's
# own `#if canImport(UIKit)`. xcodebuild against the iOS SDK is the full proof.
#
# Usage: native/permission-sounds/typecheck/run.sh
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
SRC="$HERE/../ios/Sources/PermissionSoundsPlugin/PermissionSoundsPlugin.swift"
SDK="$(xcrun --sdk macosx --show-sdk-path)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# the stubs supply Capacitor's types, so drop the real import
grep -v '^import Capacitor$' "$SRC" > "$TMP/Plugin.swift"
cp "$HERE/CapacitorStubs.swift" "$TMP/Stubs.swift"

if xcrun swiftc -typecheck -target arm64-apple-macos14.0 -sdk "$SDK" \
     "$TMP/Stubs.swift" "$TMP/Plugin.swift"; then
  echo "OK — PermissionSoundsPlugin.swift type-checks."
else
  echo "FAILED — fix the errors above before pushing; Codemagic will fail too."
  exit 1
fi
