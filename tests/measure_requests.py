#!/usr/bin/env python3
"""Measure per-origin request bursts while tuning the local ViceFM media preview."""
import argparse
from collections import Counter
import json
import os
import re
from time import monotonic
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

from check_public import HOOK, inspect_catalog, manifest, playing


def peak(events, seconds):
    end = 0
    count = 0
    for start, moment in enumerate(events):
        while end < len(events) and events[end] < moment + seconds:
            end += 1
        count = max(count, end - start)
    return count


def measure(browser, site):
    context = browser.new_context(viewport={"width": 1280, "height": 720})
    context.add_init_script(HOOK)
    context.route(re.compile(r"^https?://(?!127\.0\.0\.1(?::|/))"), lambda route: route.abort())
    page = context.new_page()
    session = context.new_cdp_session(page)
    session.send("Network.enable")
    requests, bytes_read = {}, Counter()
    stage = "cold"
    errors = []

    def sent(event):
        address = urlsplit(event["request"]["url"])
        if address.path.startswith("/media/"):
            requests[event["requestId"]] = (event["timestamp"], address.path, stage)

    def chunk(event):
        if event["requestId"] in requests:
            bytes_read[event["requestId"]] += event["dataLength"]

    session.on("Network.requestWillBeSent", sent)
    session.on("Network.dataReceived", chunk)
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(site)
    inspect_catalog(page)
    rows = manifest(page)
    first, second = rows[:2]
    page.wait_for_timeout(500)

    stage = "first play"
    start = monotonic()
    page.locator("#radio-status-button").click()
    playing(page, first["recording"]["variants"][0]["url"])
    first_ms = round((monotonic() - start) * 1000)
    page.wait_for_timeout(1700)

    stage = "focused tune"
    page.keyboard.down("q")
    page.keyboard.press("ArrowRight")
    page.wait_for_timeout(650)
    start = monotonic()
    page.keyboard.up("q")
    playing(page, second["recording"]["variants"][0]["url"])
    focused_ms = round((monotonic() - start) * 1000)

    stage = "rapid tuning"
    page.keyboard.down("q")
    for _ in range(10):
        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(125)
    page.keyboard.up("q")
    for row in rows[7:23]:
        page.locator(f'.station[data-station="gta-vi:{row["id"]}"]').evaluate("button => button.click()")
        page.wait_for_timeout(170)
    playing(page, rows[22]["recording"]["variants"][0]["url"])
    page.wait_for_timeout(1600)

    assert not errors, errors
    events = sorted(timestamp for timestamp, _, _ in requests.values())
    media = [(token, path) for token, (_, path, _) in requests.items()]
    stats = {
        "first_play_ms": first_ms, "focused_tune_ms": focused_ms,
        "requests_by_stage": dict(Counter(item[2] for item in requests.values())),
        "peak_requests_1s": peak(events, 1),
        "peak_requests_10s": peak(events, 10),
        "audio_requests": sum(path.startswith("/media/audio/") for _, path in media),
        "audio_bytes": sum(bytes_read[token] for token, path in media if path.startswith("/media/audio/")),
    }
    context.close()
    return stats


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", default="http://127.0.0.1:3014/ViceFM/")
    parser.add_argument("--runs", type=int, default=3, choices=range(1, 6))
    args = parser.parse_args()
    if urlsplit(args.site).hostname != "127.0.0.1":
        parser.error("Use a local rehearsal site")
    with sync_playwright() as p:
        executable = os.environ.get("VICEFM_CHROMIUM")
        browser = p.chromium.launch(**({"executable_path": executable} if executable else {}))
        for _ in range(args.runs):
            print(json.dumps(measure(browser, args.site)), flush=True)
        browser.close()


if __name__ == "__main__":
    main()
