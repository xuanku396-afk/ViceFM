#!/usr/bin/env python3
"""Install and open the ViceFM PWA in a disposable Chrome profile."""
import argparse
from functools import partial
import os
from pathlib import Path
import tempfile
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright, expect
from check_public import Quiet, fixture_manifest, inspect_catalog, online_site


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site", help="Test the published Pages URL, including its trailing slash")
    parser.add_argument("--headed", action="store_true")
    args = parser.parse_args()
    if args.site:
        url = urlsplit(args.site)
        if url.scheme != "https" or not url.hostname or url.username is not None or not url.path.endswith("/") or url.query or url.fragment:
            parser.error("Use a public HTTPS site URL ending in a slash, without credentials, a query or a fragment")
    executable = os.environ.get("VICEFM_CHROMIUM")
    with tempfile.TemporaryDirectory(prefix="vicefm-install-") as work, sync_playwright() as p:
        if args.site:
            verify(p, work, args.site, executable, args.headed)
        else:
            fixtures = partial(fixture_manifest, Path(work) / "media")
            with online_site(Path(work) / "site", fixtures, frontend_handler=Quiet) as (url, _):
                verify(p, work, url, executable, args.headed)


def verify(p, work, url, executable, headed):
    options = {"executable_path": executable} if executable else {}
    context = p.chromium.launch_persistent_context(str(Path(work) / "profile"), headless=not headed,
                                                   args=["--no-first-run"], **options)
    try:
        page = context.pages[0]
        page.goto(url)
        inspect_catalog(page)
        page.wait_for_function("() => !!navigator.serviceWorker.controller")
        tab = context.new_cdp_session(page)
        assert tab.send("Page.getInstallabilityErrors")["installabilityErrors"] == []
        session = context.browser.new_browser_cdp_session()
        actual = tab.send("Page.getAppId")["appId"]
        assert actual == url, actual
        tab.send("PWA.install", {"manifestId": actual})
        try:
            session.send("PWA.changeAppUserSettings", {"manifestId": url, "displayMode": "standalone"})
            with context.expect_page(timeout=8000) as opened:
                session.send("PWA.launch", {"manifestId": url})
            app = opened.value
            app.wait_for_load_state("domcontentloaded")
            app.wait_for_function("matchMedia('(display-mode: standalone)').matches")
            context.set_offline(True)
            app.reload()
            expect(app.locator(".station")).to_have_count(29)
            assert app.evaluate("matchMedia('(display-mode: standalone)').matches")
            print("Chrome installed and opened ViceFM in standalone mode; offline reload preserved the app shell.", flush=True)
            app.close()
        finally:
            context.set_offline(False)
            session.send("PWA.uninstall", {"manifestId": url})
    finally:
        context.close()


if __name__ == "__main__":
    main()
