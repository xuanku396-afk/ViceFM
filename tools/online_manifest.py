"""Validate and normalize the maintainer's default online catalog."""
import ipaddress
import json
from pathlib import Path
import re
from urllib.parse import parse_qsl, urlsplit

CATALOG = Path(__file__).resolve().parents[1] / "src/channel-catalog.mjs"
MANIFEST_NAME = "media-manifest.json"
MAX_MANIFEST_BYTES = 1_000_000
ROLES = ("lyrics", "dj", "ads", "program")
MIMES = {"opus": {"audio/ogg", "audio/webm"}, "aac": {"audio/mp4"}, "mp3": {"audio/mpeg"}}
SECRET_PARAMS = {"access_token", "authorization", "signature", "sig", "token", "key", "x-api-key"}


def station_catalog():
    rows = [json.loads(line.strip().rstrip(",")) for line in CATALOG.read_text().splitlines()
            if line.lstrip().startswith("{")]
    if len(rows) != 29 or len({row["id"] for row in rows}) != 29:
        raise ValueError("The station catalog must define the 29 canonical channels")
    return rows


def object_value(value, label):
    if not isinstance(value, dict):
        raise ValueError(f"{label} must be an object")
    return value


def url(value, preview, label):
    if not isinstance(value, str) or any(character.isspace() for character in value):
        raise ValueError(f"{label} requires a direct absolute media URL")
    parts = urlsplit(value)
    try:
        address = ipaddress.ip_address(parts.hostname or "")
    except ValueError:
        address = None
    local = bool(address and address.is_loopback)
    allowed = (parts.scheme == "http" and local if preview else
               parts.scheme == "https" and not local and (address is None or address.is_global))
    if (not allowed or not parts.hostname or parts.hostname == "localhost" or
            parts.hostname.endswith(".local") or parts.username is not None or
            not parts.path.startswith("/") or parts.fragment or
            any(key.lower().startswith("x-amz-") or key.lower() in SECRET_PARAMS
                for key, _ in parse_qsl(parts.query))):
        scheme = "HTTP loopback" if preview else "anonymous public HTTPS"
        raise ValueError(f"{label} requires a stable {scheme} asset URL")
    return value


def digest(value, label):
    if not isinstance(value, str) or not re.fullmatch(r"[a-fA-F0-9]{64}", value):
        raise ValueError(f"{label} requires a SHA-256 checksum")
    return value.lower()


def validate_manifest(spec, preview=False):
    root = object_value(spec, "Media Manifest")
    rows = root.get("stations")
    catalog = station_catalog()
    expected_ids = {row["id"] for row in catalog}
    if root.get("format") != "vicefm.media/1" or not isinstance(rows, list) or len(rows) != len(catalog):
        raise ValueError("The online Media Manifest must contain all 29 stations in vicefm.media/1 format")

    by_id = {}
    for raw in rows:
        row = object_value(raw, "Station")
        key = row.get("id")
        key = key.removeprefix("gta-vi:") if isinstance(key, str) else None
        if key not in expected_ids or key in by_id:
            raise ValueError("Online manifest station IDs must match the canonical catalog without duplicates")
        by_id[key] = row

    output = []
    for channel in catalog:
        key = channel["id"]
        row = by_id[key]
        art = object_value(row.get("artwork"), f"{key} artwork")
        art_urls = {field: url(art[field], preview, f"{key} {field}") for field in ("logo", "poster") if field in art}
        if "backdrop" in art:
            backdrop = object_value(art["backdrop"], f"{key} backdrop")
            art_urls["backdrop"] = {"file": url(backdrop.get("file"), preview, f"{key} backdrop")}
            if "soft" in backdrop:
                art_urls["backdrop"]["soft"] = url(backdrop["soft"], preview, f"{key} softened backdrop")
        if not (art_urls.get("poster") or art_urls.get("backdrop")):
            raise ValueError(f"{key} requires a poster or an existing backdrop")
        if not preview:
            if key != "the-vault-radio" and not art_urls.get("logo"):
                raise ValueError(f"{key} requires its own logo for release")
            if channel["kind"] != "podcast" and not art_urls.get("poster"):
                raise ValueError(f"{key} requires its own poster for release")

        recording = object_value(row.get("recording"), f"{key} recording")
        version = recording.get("id")
        duration = recording.get("duration")
        if not isinstance(version, str) or not re.fullmatch(r"[a-zA-Z0-9._-]{1,128}", version):
            raise ValueError(f"{key} requires a stable recording ID")
        if type(duration) not in (int, float) or not 0 < duration <= 7 * 86400:
            raise ValueError(f"{key} requires a measured recording duration")
        variants = recording.get("variants")
        if not isinstance(variants, list) or not 1 <= len(variants) <= 4:
            raise ValueError(f"{key} requires at least one audio variant")
        audio = []
        for raw in variants:
            variant = object_value(raw, f"{key} audio variant")
            codec, mime, size = (variant.get(field) for field in ("codec", "mime", "bytes"))
            if not isinstance(codec, str) or not isinstance(mime, str) or mime not in MIMES.get(codec, set()):
                raise ValueError(f"{key} has a codec and MIME mismatch")
            if type(size) is not int or not 0 < size <= 9_007_199_254_740_991:
                raise ValueError(f"{key} requires the audio length in bytes")
            audio.append({"url": url(variant.get("url"), preview, f"{key} audio"), "codec": codec,
                          "mime": mime, "bytes": size, "sha256": digest(variant.get("sha256"), f"{key} audio")})

        def sidecar(value, role):
            descriptor = object_value(value, f"{key} {role}")
            if descriptor.get("recordingId") != version:
                raise ValueError(f"{key} {role} targets a different recording")
            return {"url": url(descriptor.get("url"), preview, f"{key} {role}"), "recordingId": version,
                    "sha256": digest(descriptor.get("sha256"), f"{key} {role}")}

        captions = object_value(recording.get("captions"), f"{key} captions")
        if not captions or captions.keys() - set(ROLES):
            raise ValueError(f"{key} requires version-matched captions with a recognized role")
        output.append({**channel, "artwork": art_urls, "recording": {
            "id": version, "duration": duration, "variants": audio,
            "tracks": sidecar(recording.get("tracks"), "tracks"),
            "captions": {role: sidecar(captions[role], role) for role in ROLES if role in captions},
        }})

    if not preview:
        for field in ("logo", "poster"):
            urls = [row["artwork"][field] for row in output if field in row["artwork"]]
            if len(set(urls)) != len(urls):
                raise ValueError(f"Every dedicated {field} must have its own URL for release")
    return {"format": "vicefm.media/1", "stations": output}


def read_manifest(path, preview=False):
    if path.stat().st_size > MAX_MANIFEST_BYTES:
        raise ValueError("Online Media Manifest exceeds 1 MB")
    return validate_manifest(json.loads(path.read_text(encoding="utf-8")), preview)


def encode_manifest(spec):
    return json.dumps(spec, ensure_ascii=False, separators=(",", ":")) + "\n"
