#!/usr/bin/env python3
"""Serve ViceFM and seekable, self-hosted recordings."""

import argparse
import os
import re
from email.utils import parsedate_to_datetime
from functools import partial
from hashlib import blake2s
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from urllib.parse import unquote, urlsplit


PREFIX = "/resources/radio/"
ROOT = Path(__file__).resolve().parents[1]
REVISION_PATH = "/__vicefm_revision"
DEV_WORKER = b"""
self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
"""


def development_revision(root, library):
    shell = {".html", ".js", ".mjs", ".css", ".webp", ".jpg", ".woff2"}
    files = [path for path in root.iterdir() if path.suffix in shell]
    files.extend((root / "artwork").glob("*"))
    files.append(root / "recordings/manifest.json")
    media = library or root / "resources/radio"
    files.append(media / "manifest.json")
    for folder in ("logos", "subtitles", "tracklists"):
        files.extend((media / folder).glob("*"))
    revision = blake2s()
    for path in sorted(files):
        try:
            stat = path.stat()
        except FileNotFoundError:
            # Editors can briefly remove a file while replacing it.
            continue
        revision.update(f"{path}\0{stat.st_mtime_ns}\0{stat.st_size}\n".encode())
    return revision.hexdigest().encode("ascii")


class RadioHandler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".opus": "audio/ogg",
                      ".ogg": "audio/ogg", ".m4a": "audio/mp4", ".aac": "audio/aac",
                      ".mjs": "text/javascript", ".webmanifest": "application/manifest+json"}

    def __init__(self, *args, radio_library=None, development=False, base_path="", cors=False, **kwargs):
        self.radio_library = radio_library
        self.development = development
        self.base_path = base_path
        self.cors = cors
        super().__init__(*args, **kwargs)

    def send_head(self):
        self.remaining = None
        if self.base_path:
            path = urlsplit(self.path).path
            if not path.startswith(self.base_path + "/"):
                self.send_error(404)
                return None
            self.path = self.path[len(self.base_path):]
        requested = unquote(urlsplit(self.path).path)
        if self.development:
            if requested == REVISION_PATH:
                return self.development_response(self.revision(), "text/plain")
            if requested == "/sw.js":
                return self.development_response(DEV_WORKER, "text/javascript")
            if requested in {"/", "/index.html"}:
                page = (Path(self.directory) / "index.html").read_bytes()
                script = b'<script src="./dev-reload.js" defer data-revision="' + self.revision() + b'"></script>'
                return self.development_response(page.replace(b"</head>", script + b"\n</head>", 1), "text/html")
        if self.radio_library and requested.startswith(PREFIX):
            relative = requested.removeprefix(PREFIX)
            if "\x00" in relative or "\\" in relative:
                self.send_error(404, "Resource not found")
                return None
            path = (self.radio_library / relative).resolve()
            pieces = relative.split("/")
            published = relative == "manifest.json" or (len(pieces) > 1 and pieces[0] in
                                                          {"audio", "logos", "subtitles", "tracklists"})
            if (not published or any(piece in {"", ".", ".."} for piece in pieces)
                    or not path.is_relative_to(self.radio_library) or not path.is_file()):
                self.send_error(404, "Resource not found")
                return None
        return self.send_radio_head()

    def revision(self):
        return development_revision(Path(self.directory), self.radio_library)

    def development_response(self, content, mime):
        self.send_response(200)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        return BytesIO(content)

    def list_directory(self, path):
        self.send_error(404)
        return None

    def end_headers(self):
        if self.cors:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Expose-Headers", "Content-Range, Accept-Ranges, ETag")
        if self.development and not self.guess_type(urlsplit(self.path).path).startswith("audio/"):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_request(self, *args):
        if self.path != REVISION_PATH:
            super().log_request(*args)

    def translate_path(self, path):
        requested = unquote(urlsplit(path).path)
        if self.radio_library and requested.startswith(PREFIX):
            return str(self.radio_library / requested.removeprefix(PREFIX))
        return super().translate_path(path)

    def send_radio_head(self):
        self.remaining = None
        path = self.translate_path(self.path)
        content_type = self.guess_type(path)
        if not content_type.startswith("audio/") or not os.path.isfile(path):
            if self.development:
                # Last-Modified has only second precision, unlike the reloader.
                del self.headers["If-Modified-Since"]
                del self.headers["If-None-Match"]
            return super().send_head()

        try:
            file = open(path, "rb")
        except OSError:
            return super().send_head()

        stat = os.fstat(file.fileno())
        etag = f'"{stat.st_size:x}-{stat.st_mtime_ns:x}"'
        size = stat.st_size
        range_value = self.headers.get("Range", "")
        if_range = self.headers.get("If-Range")
        if if_range and if_range != etag:
            try:
                still_current = int(stat.st_mtime) <= parsedate_to_datetime(if_range).timestamp()
            except (TypeError, ValueError, OverflowError):
                still_current = False
            if not still_current:
                range_value = ""
        if not range_value and self.headers.get("If-None-Match") == etag:
            file.close()
            self.send_response(304)
            self.send_header("ETag", etag)
            self.end_headers()
            return None

        match = re.fullmatch(r"bytes=(\d*)-(\d*)", range_value)
        if match and any(match.groups()):
            left, right = match.groups()
            start = int(left) if left else max(0, size - int(right))
            end = min(size - 1, int(right)) if left and right else size - 1
            if start > end:
                file.close()
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return None
            file.seek(start)
            self.remaining = end - start + 1
            self.send_response(206)
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.send_header("Content-Length", str(self.remaining))
        else:
            self.send_response(200)
            self.send_header("Content-Length", str(size))

        self.send_header("Content-Type", content_type)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "private, max-age=3600")
        self.send_header("ETag", etag)
        self.send_header("Last-Modified", self.date_time_string(stat.st_mtime))
        self.end_headers()
        return file

    def copyfile(self, source, outputfile):
        try:
            if self.remaining is None:
                super().copyfile(source, outputfile)
                return
            while self.remaining > 0:
                data = source.read(min(self.remaining, 65536))
                if not data:
                    break
                outputfile.write(data)
                self.remaining -= len(data)
        except (BrokenPipeError, ConnectionResetError):
            # The browser can abandon a byte range when it retunes.
            pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("port", type=int, nargs="?", default=3000)
    parser.add_argument("--bind", default="127.0.0.1")
    parser.add_argument("--root", type=Path, default=ROOT / "dist", help="Static directory built by build.py")
    parser.add_argument("--workspace", type=Path, help="Mount radio/ from a private workspace")
    parser.add_argument("--base-path", default="", help="Simulate a Pages prefix such as /ViceFM")
    parser.add_argument("--cors", action="store_true", help="Enable CORS on public assets for local testing")
    parser.add_argument("--dev", action="store_true", help="Reload open pages after frontend changes")
    media = parser.add_mutually_exclusive_group()
    media.add_argument("--library", type=Path, help="Override the sibling radio directory")
    media.add_argument("--no-library", action="store_true", help="Serve only the bundled catalog and icons")
    args = parser.parse_args()
    library = args.library.expanduser().resolve() if args.library else None
    if not library and args.workspace and not args.no_library:
        library = (args.workspace / "radio").resolve()
    if library and not (library / "manifest.json").is_file():
        parser.error(f"Media library requires manifest.json: {library}")
    if library and (args.cors or args.bind not in {"127.0.0.1", "localhost"}):
        parser.error("The private library may only be mounted on loopback with CORS disabled.")
    if not (args.root / "index.html").is_file():
        parser.error("--root must contain a built index.html")
    prefix = args.base_path.rstrip("/")
    if prefix and not re.fullmatch(r"/[A-Za-z0-9_-]+", prefix):
        parser.error("Invalid --base-path")
    handler = partial(RadioHandler, directory=args.root.resolve(), radio_library=library,
                      development=args.dev, base_path=prefix, cors=args.cors)
    with ThreadingHTTPServer((args.bind, args.port), handler) as server:
        print(f"ViceFM available at http://{args.bind}:{server.server_port}{prefix}/", flush=True)
        print(f"Media: {library or 'bundled catalog and icons'}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
