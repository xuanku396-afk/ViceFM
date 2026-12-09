#!/usr/bin/env python3
"""Exercise the hosted edition with an isolated, read-only media origin."""
import argparse
from contextlib import contextmanager
from functools import partial
from hashlib import sha256
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
from threading import Event, Thread
from urllib.parse import quote, unquote, urlsplit

from build import build
from online_manifest import ROLES, station_catalog
from serve import RadioHandler

PREFIX = "/ViceFM"
BACKDROPS = {
    "night": ("vice-night.webp", "vice-night-soft.webp"),
    "coast": ("vice-coast.webp", "vice-coast-soft.webp"),
    "road": ("twilight.webp", "vice-road-soft.webp"),
}


class MediaHandler(RadioHandler):
    def __init__(self, *args, files, frontend, **kwargs):
        self.files = files
        self.frontend = frontend
        super().__init__(*args, **kwargs)

    def send_head(self):
        if self.headers.get("Origin") != self.frontend:
            self.send_error(403)
            return None
        self.asset = self.files.get(unquote(urlsplit(self.path).path))
        if self.asset is None:
            self.send_error(404)
            return None
        return self.send_radio_head()

    def translate_path(self, path):
        return str(self.asset)

    def do_OPTIONS(self):
        if self.headers.get("Origin") != self.frontend or unquote(urlsplit(self.path).path) not in self.files:
            self.send_error(403)
            return
        self.send_response(204)
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD")
        self.send_header("Access-Control-Allow-Headers", "Range, If-Range")
        self.end_headers()

    def end_headers(self):
        if self.headers.get("Origin") == self.frontend:
            self.send_header("Access-Control-Allow-Origin", self.frontend)
            self.send_header("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, ETag")
            self.send_header("Vary", "Origin")
            if getattr(self, "asset", None) and not self.guess_type(self.asset).startswith("audio/"):
                self.send_header("Cache-Control", "private, max-age=3600")
        super().end_headers()

    def log_message(self, *_):
        pass


def private_manifest(root, media, files):
    radio = root / "radio"
    original = root / "ViceFM-Source"
    rows = json.loads((radio / "manifest.json").read_text(encoding="utf-8"))["stations"]
    report = json.loads((original / "artwork/IMPORT-REPORT.json").read_text(encoding="utf-8"))
    installed = {asset["id"]: asset["file"] for asset in report["installed"]}
    logos = {asset["id"]: asset["file"] for asset in report.get("logos", [])}
    station_scenes = {station["id"]: station["scene"] for station in station_catalog()}

    def expose(parent, name, prefix=""):
        file = (parent / name).resolve(strict=True)
        if not file.is_relative_to(parent.resolve()) or not file.is_file():
            raise ValueError(f"Media path is outside the supplied library: {name}")
        key = "/media/" + prefix + name
        if key in files and files[key] != file:
            raise ValueError(f"Duplicated media key: {name}")
        files[key] = file
        return media + quote(key), file

    stations = []
    for row in rows:
        key = row["id"]
        version = row["source"]["sha256"]
        variants = []
        for source in row["audio"]:
            address, path = expose(radio, source["path"])
            if path.stat().st_size != source["bytes"]:
                raise ValueError(f"{key} audio file size differs from the original manifest")
            variants.append({field: source[field] for field in ("sha256", "bytes", "mime", "codec")} | {"url": address})

        def sidecar(name):
            address, file = expose(radio, name)
            return {"url": address, "sha256": sha256(file.read_bytes()).hexdigest(), "recordingId": version}

        art = {}
        if key in logos:
            art["logo"] = expose(original / "artwork", logos[key], "logos/")[0]
        elif row.get("logo"):
            art["logo"] = expose(radio, row["logo"]["path"])[0]
        if key in installed:
            art["poster"] = expose(original / "artwork", installed[key], "artwork/")[0]
        else:
            file, soft = BACKDROPS[station_scenes[key]]
            art["backdrop"] = {
                "file": expose(original, file, "scenes/")[0],
                "soft": expose(original, soft, "scenes/")[0],
            }
        stations.append({"id": key, "artwork": art, "recording": {
            "id": version, "duration": row["duration"], "variants": variants,
            "tracks": sidecar(row["tracks"]),
            "captions": {role: sidecar(row["captions"][role]) for role in ROLES if row["captions"].get(role)},
        }})
    return {"format": "vicefm.media/1", "stations": stations}


@contextmanager
def online_site(directory, create_manifest, site_port=0, media_port=0,
                frontend_handler=RadioHandler, media_handler=MediaHandler):
    files = {}
    front = partial(frontend_handler, directory=directory, base_path=PREFIX)
    with ThreadingHTTPServer(("127.0.0.1", site_port), front) as site:
        frontend = f"http://127.0.0.1:{site.server_port}"
        serve_media = partial(media_handler, files=files, frontend=frontend)
        with ThreadingHTTPServer(("127.0.0.1", media_port), serve_media) as media:
            media_origin = f"http://127.0.0.1:{media.server_port}"
            build(directory, manifest=create_manifest(media_origin, files), preview=True)
            servers = (site, media)
            threads = [Thread(target=server.serve_forever, daemon=True) for server in servers]
            for thread in threads:
                thread.start()
            try:
                yield frontend + PREFIX + "/", media_origin
            finally:
                for server in servers:
                    server.shutdown()
                for thread in threads:
                    thread.join()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--private-root", type=Path, required=True)
    parser.add_argument("--out", type=Path, help="Build into a separate directory for parallel verification")
    parser.add_argument("--port", type=int, default=3014)
    parser.add_argument("--media-port", type=int, default=3015)
    args = parser.parse_args()
    root = args.private_root.resolve()
    try:
        with online_site(args.out or root / ".build/online-preview", partial(private_manifest, root),
                         args.port, args.media_port) as (site, media):
            print(f"Online player: {site}\nLocal media origin: {media}", flush=True)
            Event().wait()
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
