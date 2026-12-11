"""Make a local app shell using the reviewed catalog and existing artwork."""
import copy
import hashlib
import json
from pathlib import Path
import shutil
import sys
import tempfile
from urllib.parse import urlsplit
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from build import inventory, public_files
from online_manifest import read_manifest

HOST = "media.vicefm.dpdns.org"
MAX_ASSET = 12 * 1024 * 1024
OUT = Path(__file__).parent / "app/src/main/assets/public"

def identity(url, digest=None):
    parts = urlsplit(url)
    segments = parts.path.strip("/").split("/")
    if (parts.scheme != "https" or parts.netloc != HOST or len(segments) != 4 or
            segments[0] != "media" or parts.query or parts.fragment or
            not all(p and p not in (".", "..") and p.isascii() and
                    all(c.isalnum() or c in "._-" for c in p) for p in segments)):
        raise ValueError("Invalid versioned media address")
    sha = segments[2]
    if not len(sha) == 64 or any(c not in "0123456789abcdef" for c in sha) or (digest and sha != digest):
        raise ValueError("Invalid asset identity")
    return sha, parts.path.lstrip("/"), segments[-1]

def references(row):
    recording = row["recording"]
    for field in ("poster", "logo"):
        yield row["artwork"], field, None
    for item in [recording["tracks"], *recording["captions"].values()]:
        yield item, "url", item["sha256"]

def pack(manifest, workspace):
    shipped = copy.deepcopy(manifest)
    assets = {}
    for dirname in ("radio/logos", "radio/subtitles", "radio/tracklists", "ViceFM-Source/artwork"):
        for path in (workspace / dirname).rglob("*"):
            if path.is_file():
                assets.setdefault(path.name, []).append(path)
    with tempfile.TemporaryDirectory(dir=OUT.parent) as work:
        stage = Path(work) / "public"
        stage.mkdir()
        for row in shipped["stations"]:
            variants = row["recording"]["variants"]
            if len(variants) != 1 or variants[0]["codec"] != "opus" or variants[0]["mime"] != "audio/ogg":
                raise ValueError("The Android catalog requires the existing original Opus recording for every station")
            variant = variants[0]
            _, recording, _ = identity(variant["url"], variant["sha256"])
            if not recording.startswith("media/audio/") or not recording.endswith(".opus"):
                raise ValueError("Invalid recording path")
            for descriptor, field, digest in references(row):
                url = descriptor[field]
                sha, relative, name = identity(url, digest)
                file = stage / relative
                if not file.exists():
                    data = None
                    for candidate in assets.get(name, []):
                        if candidate.stat().st_size > MAX_ASSET:
                            continue
                        contents = candidate.read_bytes()
                        if hashlib.sha256(contents).hexdigest() == sha:
                            data = contents
                            break
                    if data is None:
                        with urlopen(url, timeout=35) as response:
                            if response.geturl() != url:
                                raise ValueError("Unexpected asset redirect")
                            data = response.read(MAX_ASSET + 1)
                    if len(data) > MAX_ASSET or hashlib.sha256(data).hexdigest() != sha:
                        raise ValueError(f"Asset verification failed for {name}")
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.write_bytes(data)
                descriptor[field] = "./" + relative
        public_files(stage, inventory(), shipped)
        (stage / "profile.mjs").write_text(
            (stage / "profile.mjs").read_text() + '\nexport { androidPlatform } from "./android-platform.mjs";\n')
        for module in ("android-platform.mjs", "android-resources.css"):
            shutil.copyfile(Path(__file__).parent / module, stage / module)
        (stage / "online-manifest.json").write_text(json.dumps(manifest, ensure_ascii=False))
        android = Path(__file__).parent
        shutil.copyfile(android / "node_modules/@capacitor/android/LICENSE", stage / "licenses/Capacitor-MIT.txt")
        shutil.copyfile(android / "licenses/Apache-2.0.txt", stage / "licenses/AndroidX-Apache-2.0.txt")
        index = stage / "index.html"
        index.write_text(index.read_text().replace('  <link rel="manifest" href="./manifest.webmanifest">\n', ""))
        for browser_only in ("manifest.webmanifest", "sw.js"):
            (stage / browser_only).unlink(missing_ok=True)
        if (stage / "media/audio").exists():
            raise ValueError("Audio must stay outside the APK")
        print(sum(p.stat().st_size for p in stage.rglob("*") if p.is_file()), "bytes in the Android web shell")
        if OUT.exists():
            shutil.rmtree(OUT)
        stage.rename(OUT)
    icons = Path(__file__).parent / "app/src/main/res/mipmap"
    icons.mkdir(exist_ok=True)
    shutil.copyfile(ROOT / "assets/icons/vicefm-192.png", icons / "ic_launcher.png")

if __name__ == "__main__":
    pack(read_manifest(Path(sys.argv[1])), Path(sys.argv[2]))
