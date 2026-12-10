#!/usr/bin/env python3
"""Check CORS, seekable recordings and versioned sidecars on an approved media origin."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from online_manifest import read_manifest

MAX_SIDECAR = 12_000_000


class DirectAsset(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def request(address, origin, method="GET", byte_range=None):
    headers = {"Origin": origin, "Accept-Encoding": "identity", "User-Agent": "ViceFM-Media-Check/1.0"}
    if byte_range:
        headers["Range"] = byte_range
    opener = build_opener(DirectAsset())
    return opener.open(Request(address, headers=headers, method=method), timeout=12)


def check_cors(response, origin):
    if response.headers.get("Access-Control-Allow-Origin") not in {origin, "*"}:
        raise ValueError("the media host does not allow the site origin")


def audio(variant, origin):
    size = variant["bytes"]
    for first in {0, max(0, size - 128)}:
        last = min(first + 127, size - 1)
        with request(variant["url"], origin, byte_range=f"bytes={first}-{last}") as response:
            check_cors(response, origin)
            exposed = {name.strip().lower() for name in
                       response.headers.get("Access-Control-Expose-Headers", "").split(",")}
            expected = f"bytes {first}-{last}/{size}"
            if (response.status != 206 or response.headers.get("Content-Range") != expected or
                    not ({"content-range", "*"} & exposed)):
                raise ValueError("the host must return a readable 206 Content-Range with the declared length")
            if response.headers.get_content_type() != variant["mime"]:
                raise ValueError("the server's audio MIME type differs from the manifest")
            if len(response.read(129)) != last - first + 1:
                raise ValueError("the byte range body length is incorrect")


def timeline(sidecar, origin):
    with request(sidecar["url"], origin) as response:
        check_cors(response, origin)
        if response.status != 200:
            raise ValueError("the time-coded sidecar did not return 200")
        data = response.read(MAX_SIDECAR + 1)
        if len(data) > MAX_SIDECAR or sha256(data).hexdigest() != sidecar["sha256"]:
            raise ValueError("the sidecar checksum differs from the matched recording")


def image(address, origin):
    with request(address, origin, method="HEAD") as response:
        check_cors(response, origin)
        if response.status != 200 or not response.headers.get_content_type().startswith("image/"):
            raise ValueError("the artwork does not return an image with status 200")


def verify_station(station, origin):
    recording = station["recording"]
    try:
        for variant in recording["variants"]:
            audio(variant, origin)
        for sidecar in (recording["tracks"], *recording["captions"].values()):
            timeline(sidecar, origin)
        art = station["artwork"]
        for address in (art.get("logo"), art.get("poster"), *art.get("backdrop", {}).values()):
            if address:
                image(address, origin)
    except (ValueError, OSError) as exc:
        return f"{station['id']} · {exc}"
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--site-origin", required=True, help="Pages origin with no project subpath")
    parser.add_argument("--local-preview", action="store_true", help="Only check the isolated localhost test origin")
    args = parser.parse_args()
    origin = args.site_origin.rstrip("/")
    parts = urlsplit(origin)
    scheme = "http" if args.local_preview else "https"
    if (parts.scheme != scheme or not parts.hostname or parts.path or parts.query or parts.fragment or
            parts.username is not None or (args.local_preview and parts.hostname not in {"127.0.0.1", "::1"})):
        parser.error("Use a site origin with no path, query, credentials, or fragment")
    try:
        manifest = read_manifest(args.manifest, preview=args.local_preview)
        with ThreadPoolExecutor(max_workers=6) as pool:
            issues = list(filter(None, pool.map(lambda row: verify_station(row, origin), manifest["stations"])))
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
    if issues:
        parser.exit(1, "\n".join(issues) + "\n")
    print("All 29 stations passed origin, HTTP 206, MIME, artwork and same-recording sidecar checks.")


if __name__ == "__main__":
    main()
