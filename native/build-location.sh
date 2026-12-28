#!/bin/sh
set -eu

[ "$(uname -s)" = Darwin ] || exit 0

bundle='dist/native/Stream Deck Location.app'
contents="$bundle/Contents"
executable="$contents/MacOS/StreamDeckLocation"
if [ -x "$executable" ] && [ "$executable" -nt native/location.swift ] && \
   [ "$executable" -nt native/location.plist ] && codesign --verify --strict "$bundle" 2>/dev/null; then
  exit 0
fi

mkdir -p "$contents/MacOS"
cp native/location.plist "$contents/Info.plist"
xcrun swiftc -module-cache-path dist/native/module-cache native/location.swift -o "$executable"
codesign --force --sign - "$bundle"
