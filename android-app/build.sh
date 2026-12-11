#!/bin/bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
if [ "$#" -ne 2 ]; then
    echo "Usage: $0 /path/to/media-manifest.json /path/to/ViceFM-private-workspace" >&2
    exit 2
fi
manifest="$1"
library="$2"
npm ci --ignore-scripts
python3 -B pack.py "$manifest" "$library"
"${GRADLE:-gradle}" --no-daemon :app:assembleDebug
echo "APK: $(pwd)/app/build/outputs/apk/debug/app-debug.apk"
