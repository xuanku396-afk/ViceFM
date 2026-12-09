#!/usr/bin/env python3
"""Verify approved recordings from private R2 in a disposable browser."""
import argparse
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import hmac
import os
from pathlib import Path
import re
import sys
from time import sleep
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import Request, urlopen

from playwright.sync_api import TimeoutError as BrowserTimeout, sync_playwright

from check_public import start_page, verify_listener
from online_manifest import station_catalog
from r2_client import BUCKET, CloudflareError, account, cf, require_private
from r2_media import asset_links, load_plan

READ_PERMISSION = "6a018a9f2fc74eb6b293b0c548f38b39"


def signed_get(host, path, key_id, secret, now):
    stamp = now.strftime("%Y%m%dT%H%M%SZ")
    date = stamp[:8]
    scope = f"{date}/auto/s3/aws4_request"
    parameters = {
        "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
        "X-Amz-Content-Sha256": "UNSIGNED-PAYLOAD",
        "X-Amz-Credential": f"{key_id}/{scope}",
        "X-Amz-Date": stamp,
        "X-Amz-Expires": "1200",
        "X-Amz-SignedHeaders": "host",
    }
    query = urlencode(sorted(parameters.items()), safe="-_.~", quote_via=quote)
    request = "\n".join(("GET", path, query, f"host:{host}\n", "host", "UNSIGNED-PAYLOAD"))
    string = "\n".join(("AWS4-HMAC-SHA256", stamp, scope, sha256(request.encode()).hexdigest()))
    signing_key = ("AWS4" + secret).encode()
    for part in (date, "auto", "s3", "aws4_request"):
        signing_key = hmac.new(signing_key, part.encode(), sha256).digest()
    signature = hmac.new(signing_key, string.encode(), sha256).hexdigest()
    signed_parameter = urlencode({"X-Amz-Signature": signature})
    return f"https://{host}{path}?{query}&{signed_parameter}"


def wait_for_reader(url, site, size):
    origin = urlsplit(site)
    request = Request(url, headers={"Origin": f"{origin.scheme}://{origin.netloc}",
                                    "Range": "bytes=0-127"})
    for delay in (0, 3, 7, 15, 30):
        if delay:
            sleep(delay)
        try:
            with urlopen(request, timeout=12) as response:
                if (response.status != 206 or response.headers.get("Content-Range") != f"bytes 0-127/{size}" or
                        response.headers.get("Access-Control-Allow-Origin") != request.get_header("Origin") or
                        len(response.read(129)) != 128):
                    raise CloudflareError("The private endpoint did not return a readable cross-origin byte range")
                return
        except HTTPError as error:
            status = error.code
            error.close()
            if status not in {401, 403, 429, 500, 502, 503, 504}:
                raise CloudflareError(f"Private R2 range check returned HTTP {status}") from None
        except URLError:
            status = "network error"
    raise CloudflareError(f"Private R2 reader did not become ready after retries ({status})")


def open_preview(browser, site, manifest, media_origin):
    context = browser.new_context(service_workers="block")
    context.route(site + "media-manifest.json", lambda route: route.fulfill(
        json=manifest, headers={"Cache-Control": "no-store"}))
    try:
        page, errors = start_page(context, site, media_origin)
        page.wait_for_function("() => document.querySelectorAll('.station').length === 29")
        if errors:
            raise CloudflareError("The private preview could not initialize")
        print("Private R2 preview is open in Chrome for up to 15 minutes. Close the window to end it.", flush=True)
        if not page.is_closed():
            try:
                page.wait_for_event("close", timeout=15 * 60 * 1000)
            except BrowserTimeout:
                pass
    finally:
        context.close()


def run_test(plan, root, site, capture, interactive=False):
    require_private()
    tag = account()
    now = datetime.now(timezone.utc)
    expiry = (now + timedelta(minutes=25)).strftime("%Y-%m-%dT%H:%M:%SZ")
    bucket_scope = f"com.cloudflare.edge.r2.bucket.{tag}_default_{BUCKET}"
    body = {"name": "ViceFM short-lived private playback check", "expires_on": expiry,
            "policies": [{"effect": "allow", "resources": {bucket_scope: "*"},
                          "permission_groups": [{"id": READ_PERMISSION}]}]}
    preview = cf("accounts", "tokens", "create", "--dry-run", body=body)
    if preview["body"].get("policies") != body["policies"]:
        raise CloudflareError("The token dry run changed its approved R2 scope")
    token = cf("accounts", "tokens", "create", body=body)
    try:
        # Keep the read credential and signed URLs in process memory.
        access_key = token["id"]
        secret = sha256(token["value"].encode()).hexdigest()
        manifest = plan["manifest"]
        names = {row["id"]: row for row in station_catalog()}
        manifest["stations"] = [{**names[row["id"]], **row} for row in manifest["stations"]]
        hostname = tag + ".r2.cloudflarestorage.com"
        allowed = {"/" + item["key"] for item in plan["objects"]}
        for station in manifest["stations"]:
            for node, field in asset_links(station):
                relative = node[field]
                if relative not in allowed:
                    raise ValueError(f"{station['id']} refers to an object outside the approved upload plan")
                path = quote("/" + BUCKET + relative, safe="/~-_.")
                node[field] = signed_get(hostname, path, access_key, secret, now)

        first_variant = manifest["stations"][0]["recording"]["variants"][0]
        wait_for_reader(first_variant["url"], site, first_variant["bytes"])
        print("Private R2 HTTPS endpoint passed the CORS and Range probe.", flush=True)
        with sync_playwright() as p:
            executable = os.environ.get("VICEFM_CHROMIUM")
            browser = p.chromium.launch(headless=not interactive, **({"executable_path": executable} if executable else {}))
            try:
                print(f"Chrome {browser.version} using private R2 HTTPS media.", flush=True)
                media_origin = "https://" + hostname
                if interactive:
                    open_preview(browser, site, manifest, media_origin)
                else:
                    verify_listener(browser, site, root, "chromium", capture,
                                    hosted_catalog=manifest, media_origin=media_origin)
            finally:
                browser.close()
    finally:
        cf("accounts", "tokens", "delete", token["id"], "--force")
        require_private()
        print("Temporary read token revoked. The media bucket remains private.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--private-root", type=Path, required=True)
    parser.add_argument("--plan", type=Path, required=True)
    parser.add_argument("--site", default="http://127.0.0.1:3014/ViceFM/")
    parser.add_argument("--capture", type=Path)
    parser.add_argument("--interactive", action="store_true", help="Open a disposable Chrome preview for 15 minutes")
    parser.add_argument("--temporary-reader", action="store_true", required=True,
                        help="Create and revoke a short-lived, bucket-scoped read token")
    args = parser.parse_args()
    if urlsplit(args.site).hostname != "127.0.0.1":
        parser.error("Use a local frontend so the signed catalog stays in the test browser")
    try:
        plan, _ = load_plan(args.plan)
        run_test(plan, args.private_root.resolve(), args.site, args.capture, args.interactive)
    except Exception as error:
        # Browser diagnostics can contain signed query parameters.
        message = re.sub(r"https://[^\s'\"]*r2\.cloudflarestorage\.com/[^\s'\"]+",
                         "[private R2 URL]", str(error))
        parser.exit(1, message + "\n")


if __name__ == "__main__":
    main()
