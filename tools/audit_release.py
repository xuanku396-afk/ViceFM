#!/usr/bin/env python3
"""Check the staged tree, release assets and all reachable public Git history."""
import argparse
from hashlib import sha256
import json
from pathlib import Path, PurePosixPath
import re
import subprocess

from build import PUBLIC_ASSETS, ROOT, check_site, inventory

TEXT = {".md", ".py", ".mjs", ".js", ".css", ".html", ".json", ".webmanifest", ".txt",
        ".yaml", ".yml", ".lock", ".command", ""}
ROOT_FILES = {
    ".gitignore", "AGENTS.md", "README.md", "README.zh-CN.md", "LICENSE", "CHANGELOG.md",
    "MEDIA-LICENSE.md", "THIRD-PARTY-NOTICES.md", "Start-ViceFM.command", "requirements.lock",
}
SOURCE_DIRS = {"src", "schema", "licenses", "tools", "docs", "tests"}
SECRET_MARKER = re.compile(
    rb"-----BEGIN (?:OPENSSH |RSA |EC |DSA |ENCRYPTED )?PRIVATE KEY-----"
    rb"|github_pat_[A-Za-z0-9_]{35,}|gh[pousr]_[A-Za-z0-9_]{25,}"
    rb"|(?:AKIA|ASIA)[A-Z0-9]{16}|sk-(?:proj-)?[A-Za-z0-9_-]{30,}"
    rb"|xox[bp]-[A-Za-z0-9-]{15,}|cfat_[A-Za-z0-9_-]{20,}|X-Amz-(?:Signature|Credential)="
)
PERSONAL_PATH = re.compile(rb"(?:/Users/|/home/|[A-Za-z]:[\\/]Users[\\/])[A-Za-z0-9_.-]+[\\/]")


def git(*args):
    return subprocess.check_output(["git", "-C", str(ROOT), *args])


def screenshot_inventory():
    folder = ROOT / "docs/images"
    if not folder.exists():
        return {}
    metadata = json.loads((folder / "inventory.json").read_text())
    actual = {p.name for p in folder.iterdir() if p.name != "inventory.json"}
    if actual != metadata.keys():
        raise ValueError(f"Unregistered or missing documentation image: {sorted(actual ^ metadata.keys())}")
    result = {}
    for name, entry in metadata.items():
        path = folder / name
        if path.is_symlink() or entry["license"] != "CC0-1.0" or sha256(path.read_bytes()).hexdigest() != entry["sha256"]:
            raise ValueError(f"Documentation image failed integrity check: {name}")
        # A plain JPEG from Playwright carries no EXIF application block.
        if b"Exif\0\0" in path.read_bytes():
            raise ValueError(f"Unexpected EXIF in documentation image: {name}")
        result[f"docs/images/{name}"] = entry
    return result


def screen_file(name, contents, registered, *, android_history=False):
    path = PurePosixPath(name)
    if path.is_absolute() or ".." in path.parts:
        raise ValueError(f"Unsafe public path: {name}")
    permit = registered.get(name)
    if permit:
        if sha256(contents).hexdigest() != permit["sha256"]:
            raise ValueError(f"Public asset hash mismatch: {name}")
        return
    android_code = android_history and path.parts[0] == "android-app" and (
        name == "android-app/.gitignore" or
        path.suffix in {".md", ".txt", ".sh", ".py", ".mjs", ".css", ".java", ".xml", ".json", ".gradle", ".properties"}
        and not any(part.startswith(".") or part in {"public", "mipmap", "radio", "media", "build", "node_modules"}
                    for part in path.parts)
        and path.name not in {"key.properties", "local.properties", "gradle-wrapper.properties", "google-services.json"}
    )
    permitted_code = (
        android_code or
        name in ROOT_FILES or name in {"assets/inventory.json", "docs/images/inventory.json"} or
        path.parts[0] in SOURCE_DIRS and path.suffix in TEXT and
        not any(part.startswith(".") or part in {"radio", "media", "masters", "originals", "vendor", "__pycache__"}
                for part in path.parts) or
        name in {".github/workflows/ci.yml", ".github/workflows/pages.yml"}
    )
    if not permitted_code:
        raise ValueError(f"File outside the public source allowlist: {name}")
    if b"\x00" in contents or len(contents) > 250_000:
        raise ValueError(f"Non-text or oversized source file: {name}")
    if SECRET_MARKER.search(contents) or PERSONAL_PATH.search(contents):
        raise ValueError(f"Potential personal path or credential in {name}")


def verify_index():
    approved = {f"assets/{name}": meta for name, meta in inventory().items()} | screenshot_inventory()
    files = [p for p in git("ls-files", "-z", "--cached", "--others", "--exclude-standard").decode().split("\0") if p]
    for name in set(files):
        path = ROOT / name
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"Invalid source tree entry: {name}")
        screen_file(name, path.read_bytes(), approved)
    print(f"Source tree: {len(set(files))} approved paths")


def verify_history():
    # Checkout fetches all branches, including the separate Android project.
    # Keep the web tree and its ancestors on the web-only allowlist.
    web_history = set(git("rev-list", "HEAD").decode().splitlines())
    commits = git("rev-list", "--all").decode().splitlines()
    for commit in commits:
        if any(not email.endswith(("@localhost", "@users.noreply.github.com"))
               for email in git("show", "-s", "--format=%ae %ce", commit).decode().split()):
            raise ValueError(f"Review public author identity in commit {commit[:12]} before releasing")
        assets = json.loads(git("show", commit + ":assets/inventory.json"))["assets"]
        capture_path = "docs/images/inventory.json"
        captures = (json.loads(git("show", commit + ":" + capture_path))
                    if git("ls-tree", commit, "--", capture_path) else {})
        if assets.keys() != PUBLIC_ASSETS:
            raise ValueError(f"History contains assets outside the public allowlist at {commit[:12]}")
        approved = {f"assets/{name}": meta for name, meta in assets.items()} | {
            f"docs/images/{name}": entry for name, entry in captures.items()
        }
        for item in git("ls-tree", "-r", "-z", commit).split(b"\0"):
            if not item:
                continue
            fields, name = item.decode().split("\t", 1)
            mode, kind, oid = fields.split()
            if mode not in {"100644", "100755"} or kind != "blob":
                raise ValueError(f"Non-regular file in Git history: {name}")
            screen_file(name, git("cat-file", "blob", oid), approved, android_history=commit not in web_history)
    print(f"Git history: {len(commits)} reviewed commits")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--history", action="store_true")
    parser.add_argument("--site", type=Path, default=ROOT / "dist")
    parser.add_argument("--source-only", action="store_true", help="Check code without a production Media Manifest")
    args = parser.parse_args()
    if not args.source_only:
        check_site(args.site)
    verify_index()
    if args.history:
        verify_history()
    print("Public resource, privacy and size checks passed.")


if __name__ == "__main__":
    main()
