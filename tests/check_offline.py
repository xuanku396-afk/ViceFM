#!/usr/bin/env python3
"""Targeted offline, storage-update and fullscreen checks in desktop Chromium."""
import argparse
from hashlib import file_digest
import json
import os
import re
from pathlib import Path
import tempfile
from time import sleep

from playwright.sync_api import expect, sync_playwright
from check_public import HOOK, InterruptibleMedia, Quiet, fixture_manifest, online_site
from urllib.parse import urlsplit
from build import service_worker


class DownloadMedia(InterruptibleMedia):
    audio_requests = []
    slow = False

    def send_head(self):
        path = urlsplit(self.path).path
        if path.endswith((".m4a", ".opus")) and not self.headers.get("Range"):
            self.audio_requests.append(path)
        return super().send_head()

    def copyfile(self, source, output):
        if self.slow and self.path == "/alternate.m4a":
            try:
                while chunk := source.read(32768):
                    output.write(chunk)
                    sleep(.025)
            except ConnectionError:
                pass
        else:
            super().copyfile(source, output)


def panel(page):
    page.locator("#settings-open").click()
    page.get_by_role("button", name="离线资源").click()
    expect(page.locator(".download-row")).to_have_count(29)
    return page.locator(".download-row")


def play(page):
    page.locator("#radio-status-button").click()
    page.wait_for_function("testAudio.some(a => !a.paused && a.currentTime > 0.05)")


def check(context, folder, site, media, large=None):
    context.add_init_script(HOOK)
    page = context.new_page()
    page.goto(site + "?station=flash-fm")
    page.wait_for_function("Boolean(navigator.serviceWorker.controller)")
    expect(page.locator("#station-name")).to_have_text("Flash FM")
    assert not DownloadMedia.audio_requests
    # Exercise the worker fallback even on a current desktop browser.
    page.evaluate("Object.defineProperty(FileSystemFileHandle.prototype, 'createWritable', {value: undefined})")
    rows = panel(page)
    rows.nth(0).get_by_role("button", name="下载").click()
    expect(rows.nth(0)).to_contain_text("可离线", timeout=45000)
    assert DownloadMedia.audio_requests.count("/fixture.m4a") == 1

    DownloadMedia.slow = True
    rows.nth(1).get_by_role("button", name="下载").click()
    expect(rows.nth(1).locator("progress")).to_have_attribute("value", re.compile(r"\d+"), timeout=10000)
    rows.nth(1).get_by_role("button", name="取消", exact=True).click()
    expect(rows.nth(1)).to_contain_text("未下载")
    DownloadMedia.slow = False
    DownloadMedia.unavailable.add("/alternate.m4a")
    rows.nth(1).get_by_role("button", name="下载").click()
    expect(rows.nth(1)).to_contain_text("下载失败")
    DownloadMedia.unavailable.clear()
    rows.nth(1).get_by_role("button", name="重试").click()
    expect(rows.nth(1)).to_contain_text("可离线", timeout=45000)
    rows.nth(1).get_by_role("button", name="删除").click()
    expect(rows.nth(1)).to_contain_text("未下载")

    if large:
        rows.nth(2).get_by_role("button", name="下载").click()
        expect(rows.nth(2)).to_contain_text("可离线", timeout=180000)
        print("Large recording streamed to OPFS and passed SHA-256:", large[1], "bytes", flush=True)
    page.locator("#settings-close").click()

    context.set_offline(True)
    page.close()
    page = context.new_page()
    response = page.goto(site + "?station=flash-fm")
    assert response.from_service_worker
    expect(page.locator("#now-mark img")).to_have_js_property("complete", True)
    page.wait_for_function("Boolean(document.querySelector('.scene-image')?.naturalWidth)")
    play(page)
    assert page.evaluate("testAudio.some(a => !a.paused && a.currentSrc.startsWith('blob:'))")
    start = page.evaluate("testAudio.find(a => !a.paused).currentTime")
    page.locator("#fullscreen-toggle").click()
    expect(page.locator("#fullscreen-toggle")).to_have_attribute("aria-pressed", "true")
    page.locator("#fullscreen-toggle").click()
    expect(page.locator("#fullscreen-toggle")).to_have_attribute("aria-pressed", "false")
    assert page.evaluate("testAudio.find(a => !a.paused).currentTime") >= start
    page.locator("#settings-open").click()
    page.get_by_role("button", name="当前电台曲目").click()
    page.locator(".track-entry").filter(has_text="Timing check").click()
    expect(page.locator("#caption-zh")).to_contain_text("测试字幕", timeout=12000)
    expect(page.locator("#caption-en")).to_contain_text("Test caption")

    page.locator("#settings-open").click()
    page.get_by_role("button", name="当前电台曲目").click()
    page.locator(".track-entry").filter(has_text="Second check").click()
    expect(page.locator("#caption-zh")).to_contain_text("随机定位", timeout=10000)
    print("Offline cold navigation, local artwork, both subtitle languages, random seek and fullscreen playback passed.", flush=True)

    if large:
        page.locator(".station").nth(2).evaluate("(button) => button.click()")
        page.wait_for_function("testAudio.some(a => !a.paused && a.duration > 10000 && a.currentSrc.startsWith('blob:'))")
        print("Large original Opus recording also played from its local file with the network off.", flush=True)

    context.set_offline(False)
    # Refresh only sidecars and the shell. The old sidecars remain synced with the same recording.
    manifest_file = folder / "media-manifest.json"
    manifest = json.loads(manifest_file.read_text())
    manifest["stations"][0]["recording"]["captions"]["program"]["url"] = media + "/captions-v2.json"
    manifest_file.write_text(json.dumps(manifest))
    service_worker(folder, private=False)
    page.evaluate("""async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      const activated = new Promise(resolve =>
        navigator.serviceWorker.addEventListener('controllerchange', resolve, { once:true }));
      await registration.update();
      await activated;
    }""")
    assert page.evaluate("""async () => {
      const response = await fetch('./media-manifest.json', { cache: 'reload' });
      const manifest = await response.json();
      return manifest.stations[0].recording.captions.program.url.endsWith('/captions-v2.json');
    }""")
    page.close()
    page = context.new_page()
    page.goto(site + "?station=flash-fm")
    expect(page.locator("#station-name")).to_have_text("Flash FM")
    diagnostics = page.evaluate("""async () => {
      const pack = await import('./library-pack.mjs');
      const offline = await import('./offline-library.mjs');
      const channels = await import('./channel-catalog.mjs');
      const library = offline.createOfflineLibrary();
      await library.restore();
      const { records } = await pack.openHostedPack(new URL('./media-manifest.json', location.href).href, channels.channelCatalog);
      const first = records[0];
      const { saved, current, complete } = library.entry(first);
      return { current, complete, live: first.sidecars.program?.url, saved: saved.sidecars.program?.url };
    }""")
    assert not diagnostics["current"] and diagnostics["complete"], diagnostics
    rows = panel(page)
    expect(rows.nth(0)).to_contain_text("有附件更新")
    before = DownloadMedia.audio_requests.count("/fixture.m4a")
    rows.nth(0).get_by_role("button", name="更新").click()
    expect(rows.nth(0)).not_to_contain_text("有附件更新", timeout=45000)
    expect(rows.nth(0)).to_contain_text("可离线")
    assert DownloadMedia.audio_requests.count("/fixture.m4a") == before
    if large:
        expect(rows.nth(2)).to_contain_text("可离线")
    print("Service Worker update preserved downloads and caption refresh reused the original audio.", flush=True)

    page.get_by_role("button", name="清空资源").click()
    page.get_by_role("button", name="确认清空").click()
    expect(page.locator(".download-summary")).to_contain_text("已保存 0 MB")
    assert page.evaluate("caches.keys().then(async keys => (await caches.open(keys.find(k => k.endsWith(':offline')))).keys()).then(keys => keys.length)") == 0

    if not large:
        page.get_by_role("button", name="下载全部").click()
        expect(page.locator(".download-summary")).to_contain_text("29 / 29 台可离线", timeout=90000)
        print("One-click batch downloaded all 29 fixture stations.", flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--large-opus", type=Path)
    parser.add_argument("--duration", type=float)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="vicefm-offline-") as work, sync_playwright() as pw:
        work = Path(work)
        folder = work / "site"
        large = None

        def catalog(media, files):
            nonlocal large
            data = fixture_manifest(work / "media", media, files)
            files["/captions-v2.json"] = files["/captions.json"]
            if args.large_opus:
                path = args.large_opus
                with path.open("rb") as audio:
                    checksum = file_digest(audio, "sha256").hexdigest()
                recording = data["stations"][2]["recording"]
                recording["duration"] = args.duration
                recording["variants"][0].update(url=media + "/large.opus", codec="opus", mime="audio/ogg",
                                                 bytes=path.stat().st_size, sha256=checksum)
                files["/large.opus"] = path
                large = path, path.stat().st_size
            return data

        with online_site(folder, catalog, frontend_handler=Quiet, media_handler=DownloadMedia) as (site, origin):
            chrome = os.environ.get("VICEFM_CHROMIUM")
            browser = pw.chromium.launch(**({"executable_path": chrome} if chrome else {}))
            try:
                check(browser.new_context(viewport={"width": 1280, "height": 720}, has_touch=True), folder, site, origin, large)
            finally:
                browser.close()


if __name__ == "__main__":
    main()
