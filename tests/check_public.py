#!/usr/bin/env python3
"""Verify the hosted listener in a fresh Chrome or WebKit profile."""
import argparse
from functools import partial
from hashlib import sha256
import json
import os
from pathlib import Path
import re
from shutil import copyfile
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit

from PIL import Image
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))

from online_manifest import station_catalog
from preview_online import MediaHandler, online_site, private_manifest
from serve import RadioHandler

HOOK = """(() => {
    const original = document.createElement.bind(document);
    const prototype = (window.AudioContext || window.webkitAudioContext).prototype;
    const analyser = prototype.createAnalyser;
    window.testAudio = [];
    document.createElement = (tag, ...args) => {
        const node = original(tag, ...args);
        if (tag === 'audio') testAudio.push(node);
        return node;
    };
    prototype.createAnalyser = function () {
        return window.testAnalyser = analyser.call(this);
    };
})();"""


class Quiet(RadioHandler):
    def log_message(self, *_):
        pass


class InterruptibleMedia(MediaHandler):
    unavailable = set()

    def send_head(self):
        if urlsplit(self.path).path in self.unavailable:
            self.send_error(503)
            return None
        return super().send_head()


def fixture_manifest(directory, media, files):
    directory.mkdir()
    audio = directory / "fixture.m4a"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
                    "aevalsrc=0.07*(sin(2*PI*160*t)+sin(2*PI*520*t)+sin(2*PI*920*t)):s=48000",
                    "-t", "126", "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", str(audio)],
                   check=True)
    for name in ("alternate.m4a", "fail-once.m4a"):
        copyfile(audio, directory / name)
    for name, size, color in (("one.webp", (800, 450), "#52263d"), ("two.webp", (805, 450), "#1a595f"),
                              ("mark.png", (256, 256), "#ac9d63")):
        Image.new("RGB", size, color).save(directory / name)

    def json_file(name, content):
        path = directory / name
        path.write_text(json.dumps(content, ensure_ascii=False), encoding="utf-8")
        return sha256(path.read_bytes()).hexdigest()

    captions_hash = json_file("captions.json", [
        {"start": 2, "end": 18, "zh": "测试字幕", "en": "Test caption"},
        {"start": 110, "end": 116, "zh": "随机定位", "en": "Random seek"},
    ])
    tracks_hash = json_file("tracks.json", [
        {"start": 0, "title": "Timing check"}, {"start": 110, "title": "Second check"},
    ])
    audio_hash = sha256(audio.read_bytes()).hexdigest()
    for file in directory.iterdir():
        files["/" + file.name] = file
    stations = []
    for index, station in enumerate(station_catalog()):
        id = station["id"]
        version = "fixture-v1-" + id
        address = {1: "alternate.m4a", 21: "fail-once.m4a"}.get(index, "fixture.m4a")
        stations.append({"id": id, "artwork": {
            "logo": media + "/mark.png", "poster": media + ("/two.webp" if index == 1 else "/one.webp"),
        }, "recording": {
            "id": version, "duration": 126,
            "variants": [{"url": media + "/" + address, "codec": "aac", "mime": "audio/mp4",
                          "bytes": audio.stat().st_size, "sha256": audio_hash}],
            "tracks": {"url": media + "/tracks.json", "sha256": tracks_hash, "recordingId": version},
            "captions": {"program": {"url": media + "/captions.json", "sha256": captions_hash,
                                      "recordingId": version}},
        }})
    return {"format": "vicefm.media/1", "stations": stations}


def start_page(context, site, media_origin=None):
    context.add_init_script(HOOK)
    frontend = urlsplit(site)
    authorities = [re.escape(frontend.netloc + "/")]
    if frontend.hostname == "127.0.0.1":
        authorities.append(r"127\.0\.0\.1(?::|/)")
    if media_origin:
        authorities.append(re.escape(urlsplit(media_origin).netloc + "/"))
    context.route(re.compile(r"^https?://(?!(?:" + "|".join(authorities) + r"))"), lambda route: route.abort())
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(site)
    return page, errors


def manifest(page):
    return page.evaluate("fetch('./media-manifest.json').then(response => response.json())")["stations"]


def inspect_catalog(page):
    catalog = station_catalog()
    expect(page.locator(".station")).to_have_count(len(catalog))
    assert page.locator(".station").evaluate_all(
        'buttons => buttons.map(button => [button.dataset.station, button.ariaLabel])'
    ) == [["gta-vi:" + station["id"], station["name"]] for station in catalog]
    expect(page.locator("input[type=file], #import, #import-open, #gta-browse, #add-manifest, #find-lyrics")).to_have_count(0)
    brand = page.locator("#settings-open")
    brand.focus()
    page.keyboard.press("Enter")
    expect(page.locator("#settings-menu > .settings-row")).to_have_count(7)
    expect(page.get_by_role("button", name="离线资源")).to_have_count(1)
    expect(page.locator("#settings select, #settings input")).to_have_count(0)
    expect(page.locator("#station-details-open")).to_be_visible()
    expect(page.locator('[data-setting="language"]')).to_be_focused()
    page.keyboard.press("ArrowRight")
    expect(page.locator("#language-value")).to_have_text("中文优先")
    page.keyboard.press("ArrowLeft")
    page.keyboard.press("ArrowDown")
    for label in ("仅歌词", "仅节目", "关闭", "全部"):
        page.keyboard.press("ArrowRight")
        expect(page.locator("#content-value")).to_have_text(label)
    page.keyboard.press("Escape")
    expect(page.locator("#settings")).not_to_be_visible()
    expect(brand).to_be_focused()


def verify_range(page, variant):
    result = page.evaluate("""async url => {
        const response = await fetch(url, {headers:{Range:'bytes=32768-32895'}});
        const type = response.headers.get('Content-Type')?.split(';')[0];
        return [response.status, response.headers.get('Content-Range'), type, (await response.arrayBuffer()).byteLength];
    }""", variant["url"])
    assert result == [206, f"bytes 32768-32895/{variant['bytes']}", variant["mime"], 128], result


def playing(page, url):
    page.wait_for_function("""url => testAudio.some(a => a.currentSrc === url &&
        !a.paused && !a.seeking && a.readyState >= 2)""", arg=url, timeout=16000)


def seek(page, url, seconds):
    page.evaluate("""([url, t]) => {
        testAudio.find(a => !a.paused && a.currentSrc === url).currentTime = t;
    }""", [url, seconds])
    page.wait_for_function("""([url, t]) => testAudio.some(a => a.currentSrc === url && !a.paused &&
        !a.seeking && Math.abs(a.currentTime - t) < .85)""", arg=[url, seconds])


def tune(page, row):
    tile = page.locator(f'.station[data-station="gta-vi:{row["id"]}"]')
    tile.evaluate("button => button.click()")
    playing(page, row["recording"]["variants"][0]["url"])
    expect(page.locator("#station-name")).to_have_text(row["name"], timeout=16000)


def spectrum(page):
    page.wait_for_function("""() => {
        const analyser = window.testAnalyser;
        if (!analyser) return false;
        const values = new Uint8Array(analyser.frequencyBinCount);
        analyser.getByteFrequencyData(values);
        return values.filter(value => value > 65).length > 2;
    }""")


def artwork(page, row):
    art = row["artwork"]
    address = art.get("poster") or art["backdrop"]["file"]
    page.wait_for_function("""url => [...document.querySelectorAll('.scene')].some(scene => {
        const image = scene.querySelector('img');
        return image?.src === url && image.naturalWidth > 0 && getComputedStyle(scene).opacity === '1';
    })""", arg=address, timeout=12000)
    selected = page.locator(f'.station[data-station="gta-vi:{row["id"]}"]')
    if art.get("logo"):
        expect(selected.locator("img")).to_have_attribute("src", art["logo"])
        page.wait_for_function("""id => {
          const image = document.querySelector('.station[data-station="gta-vi:' + id + '"] img');
          return image?.naturalWidth > 0;
        }""", arg=row["id"])
    else:
        expect(selected.locator("img")).to_have_count(0)


def live_clock(page, url, duration):
    deviation = page.evaluate("""([url, duration]) => {
        const a = testAudio.find(item => !item.paused && item.currentSrc === url);
        const delta = Math.abs(a.currentTime - Date.now() / 1000 % duration);
        return Math.min(delta, duration - delta);
    }""", [url, duration])
    assert 0 <= deviation < 4, deviation


def private_caption(page, row, library):
    reference = next(station for station in library["stations"] if station["id"] == row["id"])
    priority = ("program", "dj", "ads", "lyrics")
    by_role = {
        role: json.loads((library["root"] / filename).read_text(encoding="utf-8"))["cues"]
        for role, filename in reference["captions"].items() if filename
    }
    for role in priority:
        lines = by_role.get(role, [])
        higher = [cue for name in priority[:priority.index(role)] for cue in by_role.get(name, [])]
        for cue in lines:
            start = cue["start"]
            if (not cue["en"] or not cue["zh"] or cue["end"] - start < 1.9 or start < 20 or
                    any(other["start"] < start + 1 and other["end"] > start + .25 for other in higher) or
                    any(other is not cue and start <= other["start"] < start + 1 for other in lines)):
                continue
            en, zh = page.evaluate("lines => lines.map(window.testCaptionFormat)", [cue["en"], cue["zh"]])
            if not (en and zh):
                continue
            seek(page, row["recording"]["variants"][0]["url"], start + .28)
            expect(page.locator("#caption-en")).to_have_text(en, timeout=6000)
            expect(page.locator("#caption-zh")).to_have_text(zh, timeout=6000)
            return
    raise AssertionError(f"No suitable bilingual caption for {row['id']}")


def verify_listener(browser, site, private_root, engine, capture, interruptible=False,
                    hosted_catalog=None, media_origin=None):
    context = browser.new_context(viewport={"width": 1280, "height": 720},
                                  service_workers="block" if hosted_catalog else "allow")
    if hosted_catalog:
        context.route(site + "media-manifest.json", lambda route: route.fulfill(
            json=hosted_catalog, headers={"Cache-Control": "no-store"}))
    page, errors = start_page(context, site, media_origin)
    inspect_catalog(page)
    rows = manifest(page)
    first, second = rows[:2]
    first_audio = first["recording"]["variants"][0]
    second_audio = second["recording"]["variants"][0]
    assert page.evaluate("testAudio.every(a => !a.getAttribute('src'))")
    if hosted_catalog:
        assert rows == hosted_catalog["stations"]
    else:
        assert page.evaluate("navigator.serviceWorker.ready.then(worker => worker.scope)") == site
        page.wait_for_function("() => !!navigator.serviceWorker.controller")
    artwork(page, first)
    page.locator("#radio-status-button").click()
    playing(page, first_audio["url"])
    live_clock(page, first_audio["url"], first["recording"]["duration"])
    spectrum(page)
    verify_range(page, first_audio)
    if engine == "chromium":
        page.wait_for_function("""url => testAudio.some(a => a.paused && a.currentSrc === url &&
            !a.seeking && a.readyState >= 2)""", arg=second_audio["url"])
    page.keyboard.down("q")
    page.keyboard.press("ArrowRight")
    expect(page.locator(".station.is-focused")).to_have_attribute("aria-label", second["name"])
    artwork(page, second)
    page.keyboard.up("q")
    playing(page, second_audio["url"])
    live_clock(page, second_audio["url"], second["recording"]["duration"])
    expect(page.locator(".station.is-selected.has-ready-picture .station-ring")).to_be_visible()

    failed = next(row for row in rows if row["id"] == "wktt")
    failed_audio = failed["recording"]["variants"][0]["url"]
    failed_path = urlsplit(failed_audio).path
    if interruptible:
        InterruptibleMedia.unavailable.add(failed_path)
    else:
        page.route(failed_audio, lambda route: route.abort())
    try:
        page.locator('.station[data-station="gta-vi:wktt"]').evaluate("button => button.click()")
        expect(page.locator("#status.is-visible")).to_be_visible(timeout=16000)
        expect(page.locator("#station-name")).to_have_text(second["name"])
        playing(page, second_audio["url"])
    finally:
        if interruptible:
            InterruptibleMedia.unavailable.discard(failed_path)
        else:
            page.unroute(failed_audio)
    tune(page, failed)

    if private_root:
        library_path = private_root / "radio"
        library = json.loads((library_path / "manifest.json").read_text(encoding="utf-8"))
        library["root"] = library_path
        page.evaluate("""async () =>
            window.testCaptionFormat = (await import('./vice-view.mjs')).formatCaption""")
        for row in rows:
            tune(page, row)
            variant = row["recording"]["variants"][0]
            verify_range(page, variant)
            seek(page, variant["url"], row["recording"]["duration"] * .73)
            artwork(page, row)
            private_caption(page, row, library)
            print(f"{row['id']}: streamed, positioned, matched captions and artwork", flush=True)
        if hosted_catalog or media_origin:
            for row in rows[5:13]:
                page.locator(f'.station[data-station="gta-vi:{row["id"]}"]').evaluate("button => button.click()")
                page.wait_for_timeout(125)
            final = rows[12]
            playing(page, final["recording"]["variants"][0]["url"])
            expect(page.locator("#station-name")).to_have_text(final["name"])
            artwork(page, final)
            spectrum(page)
            print("Remote audio: rapid tune sequence reached the selected station.", flush=True)
        if capture:
            capture.mkdir(parents=True, exist_ok=True)
            tune(page, first)
            private_caption(page, first, library)
            artwork(page, first)
            page.screenshot(path=capture / "online-player.jpg", animations="disabled")
            page.keyboard.down("q")
            page.keyboard.press("ArrowRight")
            artwork(page, second)
            page.screenshot(path=capture / "online-tuner.jpg", animations="disabled")
            page.keyboard.up("q")
    else:
        tune(page, first)
        seek(page, first_audio["url"], 4)
        expect(page.locator("#caption-zh")).to_have_text("测试字幕")
        expect(page.locator("#caption-en")).to_have_text("Test caption")
        seek(page, first_audio["url"], 111.5)
        expect(page.locator("#caption-en")).to_have_text("Random seek")
        seek(page, first_audio["url"], 25)
        expect(page.locator("#captions")).to_be_hidden()
        page.locator("#settings-open").click()
        page.locator("#station-details-open").click()
        expect(page.locator("#gta-track-list li")).to_have_count(2)
        expect(page.locator("dialog[open]")).to_have_count(1)
        expect(page.locator("#settings")).to_have_attribute("aria-labelledby", "gta-detail-title")
        page.locator("#tracks-back").click()
        expect(page.locator("#gta-details")).not_to_be_visible()
        expect(page.locator("#station-details-open")).to_be_focused()
        playing(page, first_audio["url"])
        page.locator("#station-details-open").click()
        page.locator("#tracks-close").click()
        expect(page.locator("#settings")).not_to_be_visible()
        if engine == "chromium":
            for row in (second, failed, second, first):
                page.locator(f'.station[data-station="gta-vi:{row["id"]}"]').evaluate("button => button.click()")
            playing(page, first_audio["url"])
            expect(page.locator("#station-name")).to_have_text(first["name"])
            mobile = browser.new_context(is_mobile=True, has_touch=True, viewport={"width": 420, "height": 840})
            handset, mobile_errors = start_page(mobile, site)
            inspect_catalog(handset)
            handset.locator("#radio-status-button").tap()
            playing(handset, first_audio["url"])
            assert not mobile_errors, mobile_errors
            mobile.close()
    assert not errors, errors
    context.close()
    print(f"{engine}: 29 configured channels, first-click playback, live clock, Range/CORS, Q and artwork, subtitles, signal, and recovery", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", choices=("chromium", "webkit"), default="chromium")
    parser.add_argument("--private-root", type=Path, help="Use the local master library as a caption and recording reference")
    parser.add_argument("--site", help="Use a running preview or the published Pages URL, including its trailing slash")
    parser.add_argument("--media-origin", help="HTTPS media origin allowed in a published site check")
    parser.add_argument("--capture", type=Path, help="Write private screenshots to the supplied directory")
    args = parser.parse_args()
    if args.site:
        site = urlsplit(args.site)
        if not site.path.endswith("/") or site.query or site.fragment or site.username is not None or not site.hostname:
            parser.error("Use a site URL ending in a slash, without a query or fragment")
        if site.hostname != "127.0.0.1" and (site.scheme != "https" or not args.media_origin or not args.private_root):
            parser.error("A published site check requires HTTPS, --media-origin and --private-root")
    if args.media_origin:
        media = urlsplit(args.media_origin)
        if not args.site or media.scheme != "https" or not media.hostname or media.path not in {"", "/"} or media.query or media.fragment or media.username is not None:
            parser.error("Use --media-origin with --site and provide an HTTPS origin")
    if args.capture and not args.private_root:
        parser.error("Use --capture only for a private comparison")
    with tempfile.TemporaryDirectory(prefix="vicefm-online-test-") as work, sync_playwright() as p:
        executable = os.environ.get("VICEFM_CHROMIUM") if args.engine == "chromium" else None
        browser = getattr(p, args.engine).launch(**({"executable_path": executable} if executable else {}))
        print(f"{args.engine} {browser.version}", flush=True)
        if args.site:
            verify_listener(browser, args.site, args.private_root, args.engine, args.capture, media_origin=args.media_origin)
        else:
            local = partial(private_manifest, args.private_root) if args.private_root else partial(fixture_manifest, Path(work) / "media")
            with online_site(Path(work) / "site", local, frontend_handler=Quiet,
                             media_handler=InterruptibleMedia) as (site, _):
                verify_listener(browser, site, args.private_root, args.engine, args.capture, interruptible=True)
        browser.close()


if __name__ == "__main__":
    main()
