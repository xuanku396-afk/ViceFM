#!/bin/zsh
set -eu
cd -- "${0:A:h}"
if [[ "${1:-}" == --preview ]]; then
  shift
  private_root=${1:?Usage: ./Start-ViceFM.command --preview /path/to/ViceFM}
  shift
  exec python3 tools/preview_online.py --private-root "$private_root" "$@"
fi
if [[ -f dist/media-manifest.json ]]; then
  exec python3 tools/serve.py --root dist "$@"
fi
if [[ -f index.html && -f media-manifest.json ]]; then
  exec python3 tools/serve.py --root . "$@"
fi
print -u2 "Build with an approved --media-manifest or use --preview with the local ViceFM directory."
exit 2
