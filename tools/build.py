#!/usr/bin/env python3
"""Build a static public site, or link a private local site to the same source."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
import shutil
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from online_manifest import MANIFEST_NAME, encode_manifest, read_manifest, validate_manifest

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
LIMIT = 30_000_000
MODULES = (
    "app.js", "audio-diagnostics.mjs", "broadcast-clock.mjs", "channel-catalog.mjs", "digest.mjs", "library-pack.mjs",
    "recording-store.mjs", "recording-writer.js", "settings-store.mjs", "timeline.mjs", "radio-engine.mjs", "indexed-opus.mjs",
    "opus-seek-index.mjs", "vice-view.mjs", "vice-deck.mjs", "offline-library.mjs", "download-panel.mjs", "fullscreen.mjs",
    "player-controls.mjs", "station-library.mjs",
)
COMMON = ("index.html", "style.css", "manifest.webmanifest", *MODULES)
BACKDROPS = ("vice-night.webp", "vice-coast.webp", "twilight.webp",
             "vice-night-soft.webp", "vice-coast-soft.webp", "vice-road-soft.webp")
FONT_FILES = ("manrope.woff2", "ibm-plex-mono.woff2")
NOTICES = ("gta-radio-player.txt", "gta6radio.txt", "manrope.txt", "ibm-plex-mono.txt")
PUBLIC_ASSETS = {
    *(f"fonts/{name}" for name in FONT_FILES),
    "icons/vicefm-192.png", "icons/vicefm-512.png", "icons/vicefm-maskable-512.png",
}


def inventory():
    expected = json.loads((ASSETS / "inventory.json").read_text(encoding="utf-8"))["assets"]
    actual = {p.relative_to(ASSETS).as_posix() for p in ASSETS.rglob("*")
              if (p.is_file() or p.is_symlink()) and p.name != "inventory.json"}
    if expected.keys() != PUBLIC_ASSETS:
        raise ValueError(f"Unreviewed inventory path: {sorted(expected.keys() ^ PUBLIC_ASSETS)}")
    if actual != expected.keys():
        raise ValueError(f"Unregistered or missing public asset: {sorted(actual ^ expected.keys())}")
    for name, metadata in expected.items():
        path = ASSETS / name
        if path.is_symlink() or not path.resolve().is_relative_to(ASSETS) or not path.is_file():
            raise ValueError(f"Invalid asset path: {name}")
        if sha256(path.read_bytes()).hexdigest() != metadata["sha256"] or metadata["license"] not in {"OFL-1.1", "CC0-1.0"}:
            raise ValueError(f"Public asset did not pass the inventory check: {name}")
    return expected


def into(src, target, link):
    target.parent.mkdir(exist_ok=True, parents=True)
    if link:
        target.symlink_to(src.resolve())
    else:
        shutil.copyfile(src, target)


def online_html(manifest):
    document = (ROOT / "src/index.html").read_text(encoding="utf-8")
    stations = [[f"gta-vi:{row['id']}", row["name"],
                 row["artwork"].get("poster") or row["artwork"]["backdrop"]["file"]]
                for row in manifest["stations"]]
    artwork = json.dumps(stations, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    document = document.replace('id="startup-stations">[]', 'id="startup-stations">' + artwork)
    return re.sub(r"(?m)^[ \t]*<!-- private:start -->[\s\S]*?<!-- private:end -->\n", "", document)


def public_files(directory, registered, manifest):
    for name in COMMON + ("profile.mjs",):
        if name != "index.html":
            into(ROOT / "src" / name, directory / name, False)
    (directory / "index.html").write_text(online_html(manifest), encoding="utf-8")
    (directory / MANIFEST_NAME).write_text(encode_manifest(manifest), encoding="utf-8")
    for name in sorted(registered):
        # Match the project-relative font URLs in the shared stylesheet.
        relative = name.split("/", 1)[-1] if name.startswith("fonts/") else name
        into(ASSETS / name, directory / relative, False)
    (directory / "artwork").mkdir()
    (directory / "artwork/catalog.mjs").write_text("export const stationArtwork = {};\n")
    for name in ("LICENSE", "MEDIA-LICENSE.md", "THIRD-PARTY-NOTICES.md"):
        into(ROOT / name, directory / name, False)
    for name in NOTICES:
        into(ROOT / "licenses" / name, directory / "licenses" / name, False)
    into(ASSETS / "inventory.json", directory / "asset-inventory.json", False)


def private_files(directory, private):
    original = private / "ViceFM-Source"
    if not (private / "radio/manifest.json").is_file() or not (original / "gta-catalog.mjs").is_file():
        raise ValueError("Private workspace must contain ViceFM-Source/ and radio/manifest.json")
    for name in COMMON + ("dev-reload.js",):
        into(ROOT / "src" / name, directory / name, True)
    for name in BACKDROPS + FONT_FILES + ("gta-catalog.mjs", "recordings/manifest.json"):
        into(original / name, directory / name, True)
    (directory / "artwork").symlink_to(original / "artwork", target_is_directory=True)
    (directory / "resources").mkdir()
    (directory / "resources/radio").symlink_to(original / "resources/radio", target_is_directory=True)
    (directory / "icons").symlink_to(ASSETS / "icons", target_is_directory=True)
    (directory / "profile.mjs").write_text(
        'import { channelCatalog } from "./channel-catalog.mjs";\n'
        'import { gtaStations } from "./gta-catalog.mjs";\n'
        'import * as artwork from "./artwork/catalog.mjs";\n'
        'const references = new Map(gtaStations.map(station => [station.id, station]));\n'
        'export const referenceStations = channelCatalog.map(station => ({...references.get(station.id), ...station, logo: artwork.stationLogos?.[station.id]}));\n'
        'export const privateEdition = true;\n'
        'export const defaultManifest = "./resources/radio/manifest.json";\n',
        encoding="utf-8",
    )


def worker_source(directory, private):
    shell = list(COMMON + ("profile.mjs", "artwork/catalog.mjs", *FONT_FILES))
    shell.extend(f"icons/{p.name}" for p in sorted((ASSETS / "icons").iterdir()) if p.suffix == ".png")
    if private:
        shell.extend((*BACKDROPS, "gta-catalog.mjs", "recordings/manifest.json", "resources/radio/manifest.json"))
    else:
        shell.append(MANIFEST_NAME)
    template = (ROOT / "src/sw.js").read_text()
    material = sha256(template.encode())
    for name in shell:
        path = directory / name
        if path.exists():
            material.update(path.read_bytes())
    version = ("private-" if private else "public-") + material.hexdigest()[:16]
    return template.replace("__VICEFM_VERSION__", version).replace(
        "__VICEFM_SHELL__", json.dumps(["./" + path for path in shell])).replace(
        "__VICEFM_PUBLIC__", json.dumps(not private))


def service_worker(directory, private):
    (directory / "sw.js").write_text(worker_source(directory, private), encoding="utf-8")


def build(destination, private=None, manifest=None, preview=False):
    if private is None:
        manifest = validate_manifest(manifest, preview)
    if destination.is_symlink():
        raise ValueError("The build destination may not be a symlink")
    destination = destination.resolve()
    marker = destination.with_name("." + destination.name + ".vicefm-build")
    identity = "private\n" if private else "online-preview\n" if preview else "public\n"
    if destination.exists() and (not marker.is_file() or marker.read_text() != identity):
        raise ValueError(f"Refusing to overwrite an unmanaged build directory: {destination}")
    if private and (not destination.is_relative_to(private / ".build") or destination == private / ".build"):
        raise ValueError("Private output must be a dedicated subdirectory under the workspace's .build/")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".vicefm-stage-", dir=destination.parent) as temp:
        stage = Path(temp) / "site"
        stage.mkdir()
        if private:
            private_files(stage, private)
        else:
            public_files(stage, inventory(), manifest)
            (stage / ".nojekyll").touch()
        service_worker(stage, private)
        if not private:
            check_site(stage, preview)
        old = Path(temp) / "previous"
        if destination.exists():
            destination.rename(old)
        try:
            stage.rename(destination)
        except OSError:
            if old.exists():
                old.rename(destination)
            raise
        marker.write_text(identity)
    edition = "Private" if private else "Local online preview" if preview else "Public"
    print(f"{edition} site: {destination}")


def check_site(directory, preview=False):
    relative = {
        name.split("/", 1)[-1] if name.startswith("fonts/") else name
        for name in inventory()
    }
    allowed = relative | set(COMMON) | {
        ".nojekyll", "profile.mjs", "artwork/catalog.mjs", "sw.js", "asset-inventory.json", MANIFEST_NAME,
        "LICENSE", "MEDIA-LICENSE.md", "THIRD-PARTY-NOTICES.md", *(f"licenses/{name}" for name in NOTICES),
    }
    files = []
    for path in directory.rglob("*"):
        if path.is_symlink():
            raise ValueError(f"Public site includes a symlink: {path.name}")
        if path.is_file():
            files.append(path)
    names = {path.relative_to(directory).as_posix() for path in files}
    if names != allowed:
        raise ValueError(f"Public output differs from allowlist: {sorted(names ^ allowed)}")
    for name, metadata in inventory().items():
        target = name.split("/", 1)[-1] if name.startswith("fonts/") else name
        if sha256((directory / target).read_bytes()).hexdigest() != metadata["sha256"]:
            raise ValueError(f"Output asset differs from the audited input: {target}")
    manifest_file = directory / MANIFEST_NAME
    manifest = read_manifest(manifest_file, preview)
    for name in COMMON + ("profile.mjs",):
        source = online_html(manifest).encode() if name == "index.html" else (ROOT / "src" / name).read_bytes()
        if (directory / name).read_bytes() != source:
            raise ValueError(f"Public source differs from the build input: {name}")
    if manifest_file.read_text(encoding="utf-8") != encode_manifest(manifest):
        raise ValueError("The included Media Manifest differs from the normalized catalog")
    if (directory / "artwork/catalog.mjs").read_text() != "export const stationArtwork = {};\n":
        raise ValueError("Unexpected private artwork catalogue")
    if (directory / "sw.js").read_text(encoding="utf-8") != worker_source(directory, private=False):
        raise ValueError("Unexpected Service Worker contents")
    size = sum(path.stat().st_size for path in files)
    if size > LIMIT:
        raise ValueError(f"Static build exceeds {LIMIT:,} bytes")
    print(f"Static site: {len(files)} files, {size:,} bytes")
    return files


def release(directory, archive):
    files = [(path, path.relative_to(directory).as_posix()) for path in check_site(directory)]
    for name in ("README.md", "README.zh-CN.md", "CHANGELOG.md", "Start-ViceFM.command",
                 "tools/serve.py", "docs/USAGE.md", "docs/PUBLISH.md", "docs/HOSTING.md", "docs/CONTENT-AUDIT.md",
                 "schema/media-manifest.schema.json"):
        files.append((ROOT / name, name))
    archive.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=archive.parent, suffix=".zip", delete=False) as staged:
        temp = Path(staged.name)
    try:
        with ZipFile(temp, "w", compression=ZIP_DEFLATED, compresslevel=6) as out:
            for path, name in sorted(files, key=lambda row: row[1]):
                info = ZipInfo(name, (2026, 12, 9, 0, 0, 0))
                info.create_system = 3
                info.compress_type = ZIP_DEFLATED
                info.external_attr = (0o100755 if name.endswith(".command") else 0o100644) << 16
                out.writestr(info, path.read_bytes())
        with ZipFile(temp) as checked:
            if checked.testzip() is not None or len(checked.namelist()) != len({name for _, name in files}):
                raise ValueError("Release ZIP did not pass integrity checks")
        if temp.stat().st_size > LIMIT or sum(path.stat().st_size for path, _ in files) > LIMIT:
            raise ValueError("Release exceeds 30 MB")
        temp.replace(archive)
        print(f"Release ZIP: {archive.stat().st_size:,} bytes, SHA-256 {sha256(archive.read_bytes()).hexdigest()}")
    finally:
        temp.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--private-root", type=Path)
    mode.add_argument("--media-manifest", type=Path, help="Build with the maintainer's full HTTPS Media Manifest")
    mode.add_argument("--check", action="store_true", help="Check the existing public build without rebuilding")
    parser.add_argument("--zip", type=Path, help="Create a verified public release ZIP")
    args = parser.parse_args()
    private = args.private_root.resolve() if args.private_root else None
    if private and args.zip:
        parser.error("Public release commands only accept a public build")
    if not (private or args.check or args.media_manifest):
        parser.error("Provide the complete --media-manifest for release, or run tools/preview_online.py locally")
    destination = args.out or (private / ".build/private" if private else ROOT / "dist")
    try:
        if args.check:
            check_site(destination)
        else:
            manifest = read_manifest(args.media_manifest) if args.media_manifest else None
            build(destination, private, manifest)
        if args.zip:
            release(destination, args.zip)
    except (ValueError, OSError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
