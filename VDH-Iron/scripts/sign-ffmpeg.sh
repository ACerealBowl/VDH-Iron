#!/bin/bash
# Copies ffmpeg into the app bundle and ad-hoc signs it.
set -euo pipefail

SRC="$SRCROOT/Helpers/ffmpeg"
DEST="$CODESIGNING_FOLDER_PATH/Contents/Resources/ffmpeg"

if [ ! -f "$SRC" ]; then
  echo "warning: ffmpeg not found at $SRC"
  exit 0
fi

mkdir -p "$(dirname "$DEST")"
cp -f "$SRC" "$DEST"
chmod +x "$DEST"
xattr -cr "$DEST" || true
codesign --force --sign - "$DEST"
echo "Bundled and signed ffmpeg"
