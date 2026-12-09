#!/usr/bin/env python3
"""Plan and verify incremental uploads of the original ViceFM library."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
from pathlib import Path, PurePosixPath
import random
import re
import tempfile
import time
from urllib.parse import unquote, urlsplit

from online_manifest import encode_manifest, validate_manifest
from preview_online import private_manifest
from r2_client import BUCKET, CloudflareError, account, cf, cf_read, require_private

MIME = {".opus": "audio/ogg", ".ogg": "audio/ogg", ".webm": "audio/webm", ".m4a": "audio/mp4",
        ".mp3": "audio/mpeg", ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg", ".avif": "image/avif", ".json": "application/json",
        ".lrc": "text/plain", ".srt": "text/plain", ".vtt": "text/vtt"}
GROUPS = ("audio", "logos", "artwork", "scenes", "subtitles", "tracklists")
BLOCK = 1024 * 1024
MAX_OBJECT_BYTES = 300_000_000


def hashes(path):
    sha = hashlib.sha256()
    md5 = hashlib.md5(usedforsecurity=False)
    count = 0
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(BLOCK), b""):
            sha.update(chunk)
            md5.update(chunk)
            count += len(chunk)
    return sha.hexdigest(), md5.hexdigest(), count


def asset_links(station):
    art = station["artwork"]
    for field in ("logo", "poster"):
        if art.get(field):
            yield art, field
    for field in art.get("backdrop", {}):
        yield art["backdrop"], field
    recording = station["recording"]
    for spec in (*recording["variants"], recording["tracks"], *recording["captions"].values()):
        yield spec, "url"


def write_atomic(path, body):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        temp = Path(handle.name)
        handle.write(body.encode("utf-8"))
    try:
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def prepare(root, output, kinds):
    files = {}
    manifest = private_manifest(root, "", files)
    catalog = {}
    for logical, path in sorted(files.items()):
        group = PurePosixPath(logical).parts[2]
        mime = MIME.get(path.suffix.lower())
        if group not in GROUPS or not mime or not re.fullmatch(r"[a-zA-Z0-9._-]+", path.name):
            raise ValueError(f"Unrecognized library object: {logical}")
        sha, md5, size = hashes(path)
        if not 0 < size <= MAX_OBJECT_BYTES:
            raise ValueError(f"{logical} exceeds the cf single-object upload limit")
        key = f"media/{group}/{sha}/{path.name}"
        catalog[logical] = {
            "key": key, "group": group, "path": path.relative_to(root).as_posix(), "bytes": size,
            "mime": mime, "sha256": sha, "md5": md5, "stations": [],
        }

    for station in manifest["stations"]:
        for node, field in asset_links(station):
            entry = catalog[unquote(node[field])]
            if field == "url" and node["sha256"].lower() != entry["sha256"]:
                raise ValueError(f"{station['id']} asset differs from the original recording manifest")
            if station["id"] not in entry["stations"]:
                entry["stations"].append(station["id"])
            node[field] = "/" + entry["key"]

    selected = [entry for entry in catalog.values() if entry["group"] in kinds]
    if not selected:
        raise ValueError("The selected scope contains no media")
    plan = {"format": "vicefm.r2/1", "bucket": BUCKET, "manifest": manifest, "objects": selected}
    write_atomic(output, json.dumps(plan, ensure_ascii=False, indent=2) + "\n")
    print_plan(plan, hashlib.sha256(output.read_bytes()).hexdigest())


def print_plan(plan, digest):
    entries = plan["objects"]
    print(f"{len(entries)} objects, {sum(item['bytes'] for item in entries):,} bytes")
    for group, count in sorted(Counter(item["group"] for item in entries).items()):
        print(f"  {group}: {count}")
    print(f"Upload plan SHA-256: {digest}")


def load_plan(path):
    data = path.read_bytes()
    plan = json.loads(data)
    if plan.get("format") != "vicefm.r2/1" or plan.get("bucket") != BUCKET or not plan.get("objects"):
        raise ValueError("Unrecognized ViceFM R2 plan")
    return plan, hashlib.sha256(data).hexdigest()


def render_manifest(plan, origin, output):
    site = origin.rstrip("/")
    parts = urlsplit(site)
    if parts.scheme != "https" or not parts.hostname or parts.path or parts.query or parts.fragment or parts.username:
        raise ValueError("Use the configured media origin as an HTTPS origin without a path")
    manifest = plan["manifest"]
    covered = {"/" + item["key"] for item in plan["objects"]}
    for station in manifest["stations"]:
        for node, field in asset_links(station):
            relative = node[field]
            if relative not in covered or not relative.startswith("/media/"):
                raise ValueError(f"{station['id']} requires an object outside this complete catalog plan")
            node[field] = site + relative
    write_atomic(output, encode_manifest(validate_manifest(manifest)))
    print("Wrote the hosted Media Manifest. Verify the origin before building a release.")


def asset_path(root, record):
    path = (root / record["path"]).resolve(strict=True)
    if not path.is_file() or not path.is_relative_to(root):
        raise ValueError("The plan references a file outside the private workspace")
    if record["key"] != f"media/{record['group']}/{record['sha256']}/{path.name}":
        raise ValueError("Unexpected content-addressed object key")
    if record["group"] not in GROUPS or MIME.get(path.suffix.lower()) != record["mime"]:
        raise ValueError(f"Unexpected media group or MIME: {path.name}")
    return path


def inventory(profile=None, prefix="media/"):
    objects = {}
    per_page = 250
    options = []
    previous_key = ""
    while True:
        command = ["r2", "objects", "list", "--bucket-name", BUCKET, "--prefix", prefix,
                   "--per-page", str(per_page), *options]
        result = cf_read(*command, profile=profile)
        if isinstance(result, list):
            rows, cursor = result, None
        elif isinstance(result, dict):
            rows, cursor = result.get("objects"), result.get("cursor")
            if result.get("truncated") and not cursor:
                raise CloudflareError("The object list was truncated without a continuation cursor")
        else:
            raise CloudflareError("Unexpected R2 object inventory")
        if not isinstance(rows, list) or len(rows) > per_page:
            raise CloudflareError("Unexpected page size in the R2 object inventory")
        for entry in rows:
            key = entry["key"]
            if key in objects:
                raise CloudflareError("R2 returned a repeated inventory entry")
            objects[key] = entry
        if cursor:
            if options == ["--cursor", cursor]:
                raise CloudflareError("R2 did not advance object pagination")
            options = ["--cursor", cursor]
        elif len(rows) == per_page:
            # cf can return only the result array, leaving the API cursor outside it.
            key = rows[-1]["key"]
            if key <= previous_key or any(item["key"] > key for item in rows):
                raise CloudflareError("R2 did not return a lexicographic pagination boundary")
            previous_key = key
            options = ["--start-after", key]
        else:
            return objects


def present(record, remote):
    if remote is None:
        return False
    etag = str(remote.get("etag", "")).strip('"').lower()
    metadata = remote.get("httpMetadata") or remote.get("http_metadata") or {}
    content_type = metadata.get("contentType") or metadata.get("content_type")
    if (remote.get("size") != record["bytes"] or etag != record["md5"] or
            content_type != record["mime"]):
        raise CloudflareError(f"Existing R2 object differs from the plan: {record['key']}")
    return True


def upload(record, path, profile):
    for attempt in range(3):
        if attempt and present(record, inventory(profile, prefix=record["key"]).get(record["key"])):
            return
        try:
            cf("r2", "objects", "put", record["key"], "--bucket-name", BUCKET,
               "--cf-r2-storage-class", "Standard", "--content-type", record["mime"],
               "--content-length", str(record["bytes"]), "--file", str(path),
               profile=profile, timeout=1800)
            return
        except CloudflareError as error:
            if not error.transient or attempt == 2:
                raise
            time.sleep(2**attempt + random.uniform(0, .4))


def sync(root, plan, digest, profile, expected_account, confirmed_digest, jobs=3):
    if account(profile) != expected_account:
        raise CloudflareError("The selected cf profile differs from the approved account")
    require_private(profile)
    if confirmed_digest and confirmed_digest != digest:
        raise ValueError("Upload approval does not match the SHA-256 of this plan")
    existing = inventory(profile)
    entries = plan["objects"]
    pending = []
    for record in entries:
        path = asset_path(root, record)
        if hashes(path) != (record["sha256"], record["md5"], record["bytes"]):
            raise ValueError(f"Local file changed after planning: {record['path']}")
        if not present(record, existing.get(record["key"])):
            pending.append((record, path))
    print(f"Verified {len(entries) - len(pending)} existing, {len(pending)} pending", flush=True)
    if not confirmed_digest:
        return
    pending.sort(key=lambda item: item[0]["bytes"])

    def transfer(record, path):
        if hashes(path) != (record["sha256"], record["md5"], record["bytes"]):
            raise ValueError(f"Local file changed before upload: {record['path']}")
        upload(record, path, profile)

    with ThreadPoolExecutor(max_workers=jobs) as pool:
        uploads = {pool.submit(transfer, record, path): record for record, path in pending}
        try:
            for index, result in enumerate(as_completed(uploads), 1):
                record = uploads[result]
                label = f"{index}/{len(pending)} · {record['group']} · {PurePosixPath(record['key']).name}"
                try:
                    result.result()
                except CloudflareError as error:
                    if not error.transient:
                        raise
                    print(f"Deferred {label}: {error}", flush=True)
                    continue
                print(f"Uploaded {label}", flush=True)
        finally:
            for pending_upload in uploads:
                pending_upload.cancel()
    actual = inventory(profile)
    missing = [record["key"] for record in entries if not present(record, actual.get(record["key"]))]
    require_private(profile)
    if missing:
        print(f"Verified {len(entries) - len(missing)} of {len(entries)} private objects.", flush=True)
        raise CloudflareError(f"{len(missing)} objects remain pending; rerun the same approved plan.")
    print(f"Verified all {len(entries)} objects in the selected private upload scope.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="action", required=True)
    plan = modes.add_parser("plan", help="Hash originals and describe the selected upload scope")
    plan.add_argument("--private-root", type=Path, required=True)
    plan.add_argument("--output", type=Path, required=True)
    plan.add_argument("--kind", choices=GROUPS, action="append", help="Repeat to limit the approved scope")
    manifest = modes.add_parser("manifest", help="Convert audited object paths to a configured HTTPS origin")
    manifest.add_argument("--plan", type=Path, required=True)
    manifest.add_argument("--origin", required=True)
    manifest.add_argument("--output", type=Path, required=True)
    send = modes.add_parser("sync", help="Compare private storage, and upload only with a confirmed plan digest")
    send.add_argument("--plan", type=Path, required=True)
    send.add_argument("--private-root", type=Path, required=True)
    send.add_argument("--account-id", required=True, help="Account selected in cf auth whoami")
    send.add_argument("--profile", help="Optional authorized cf profile")
    send.add_argument("--jobs", type=int, choices=range(1, 5), default=3, help="Max concurrent transfers")
    send.add_argument("--apply-sha256", help="Use only after the owner confirms this exact upload scope")
    args = parser.parse_args()
    try:
        if args.action == "plan":
            prepare(args.private_root.resolve(), args.output, args.kind or GROUPS)
        elif args.action == "manifest":
            plan, _ = load_plan(args.plan)
            render_manifest(plan, args.origin, args.output)
        else:
            plan, digest = load_plan(args.plan)
            sync(args.private_root.resolve(), plan, digest, args.profile, args.account_id, args.apply_sha256, args.jobs)
    except (OSError, ValueError, CloudflareError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
