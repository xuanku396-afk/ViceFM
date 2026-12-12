#!/usr/bin/env python3
"""Exercise the shared player controls against generated audio on loopback only."""
from functools import partial
import os
from pathlib import Path
from tempfile import TemporaryDirectory

from playwright.sync_api import expect, sync_playwright

from check_public import (InterruptibleMedia, Quiet, fixture_manifest, online_site,
                          start_page)


def desktop(browser, site):
    context = browser.new_context(viewport={"width": 1280, "height": 720})
    page, errors = start_page(context, site)
    find = page.locator
    key = page.keyboard.press
    expect(find(".station")).to_have_count(29)
    page.wait_for_function("!!navigator.serviceWorker.controller")
    expect(find("#station-name")).to_have_text("Flash FM")
    find("#favorite").click()
    key("/")
    expect(find("#search")).to_be_focused()
    find('[data-filter=saved]').click()
    expect(find("#channels strong")).to_have_text("Flash FM")
    find('[data-filter=podcast]').click()
    expect(find("#channels .channel")).to_have_count(5)
    find("[data-filter=all]").click()
    find("#search").fill("secondcheck")
    expect(find("#matches .channel")).to_have_count(29)
    assert page.evaluate("testAudio.every(media => !media.src)")
    find("#matches .channel-select").nth(1).click()
    expect(find("#station-name")).to_have_text("Cocoteo FM")
    expect(find("#track-title")).to_have_text("Second check")
    expect(find("#caption-zh")).to_have_text("随机定位")
    assert 110 <= float(find("#seek").input_value()) < 114

    find("#favorite").click()
    key("Space")
    expect(find("#play")).to_have_attribute("aria-label", "播放")
    expect(find("#favorite")).to_have_attribute("aria-pressed", "true")
    key("Space")
    expect(find("#meter")).to_have_class("meter is-playing")
    key("c")
    expect(find("#cc")).to_have_attribute("aria-pressed", "false")
    expect(find("#captions")).to_be_hidden()
    key("c")
    find("#volume").press("Home")
    expect(find("#mute")).to_have_attribute("aria-pressed", "true")
    key("m")
    expect(find("#volume")).to_have_value("50")
    find("#preferences").click()
    find("[data-setting=mode]").press("ArrowRight")
    key("Escape")
    expect(find("#settings")).not_to_be_visible()

    seek = find("#seek")
    box = seek.bounding_box()
    point = box["x"] + .25 * box["width"], box["y"] + box["height"] / 2
    page.mouse.move(*point)
    expect(find("#cue-preview span")).to_have_text("Timing check")
    page.mouse.click(*point)
    expect(find("#track-title")).to_have_text("Timing check")
    assert 30 <= float(seek.input_value()) <= 33
    find("#play").click()
    paused = seek.input_value()
    page.wait_for_timeout(1100)
    expect(seek).to_have_value(paused)
    find("#next").click()
    expect(find("#station-name")).to_have_text("Dirty South Classics")
    find("#previous").click()
    expect(find("#station-name")).to_have_text("Cocoteo FM")
    assert abs(float(seek.input_value()) - float(paused)) <= 1

    page.emulate_media(reduced_motion="reduce")
    page.keyboard.down("q")
    key("ArrowLeft")
    expect(find("#tuner-index")).to_have_text("01")
    assert page.evaluate("!document.querySelector('.is-focused').getAnimations().length")
    key("Escape")
    page.keyboard.up("q")
    expect(find("#station-name")).to_have_text("Cocoteo FM")
    page.reload()
    expect(find("#favorite")).to_have_attribute("aria-pressed", "true")
    expect(find("#volume")).to_have_value("50")
    context.set_offline(True)
    page.reload()
    expect(find(".station")).to_have_count(29)
    expect(find("#play")).to_be_enabled()
    find("#library-open").click()
    find('[data-filter=saved]').click()
    expect(find("#channels .channel")).to_have_count(2)
    assert not errors, errors
    context.close()


def touch(browser, site):
    context = browser.new_context(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    page, errors = start_page(context, site)
    find = page.locator
    touch = context.new_cdp_session(page)

    def swipe(x, y, dx, dy):
        def send(name, points):
            touch.send("Input.dispatchTouchEvent", {"type": name, "touchPoints": points})
        send("touchStart", [{"x": x, "y": y}])
        for i in range(1, 9):
            send("touchMove", [{"x": x + dx * i / 8, "y": y + dy * i / 8}])
            page.wait_for_timeout(20)
        send("touchEnd", [])

    expect(find(".station")).to_have_count(29)
    find("#play").tap()
    expect(find("#meter")).to_have_class("meter is-playing")
    swipe(195, 290, 0, 150)
    expect(find(".is-focused")).to_have_attribute("aria-label", "Flash FM")
    swipe(195, 384, -90, 0)
    expect(find(".is-focused")).not_to_have_attribute("aria-label", "Flash FM")
    name = find(".is-focused").get_attribute("aria-label")
    swipe(195, 440, 0, -160)
    expect(find("#station-name")).to_have_text(name)
    expect(find("#meter")).to_have_class("meter is-playing")
    find("#cc").tap()
    expect(find("#cc")).to_have_attribute("aria-pressed", "false")
    find("#favorite").tap()
    find("#library-open").tap()
    find("[data-filter=saved]").tap()
    expect(find("#channels strong")).to_have_text(name)
    find("#library-close").tap()
    page.set_viewport_size({"width": 844, "height": 390})
    find("#play").tap()
    expect(find("#play")).to_have_attribute("aria-label", "播放")
    assert not errors, errors
    context.close()


def main():
    with TemporaryDirectory(prefix="vicefm-controls-") as tmp, sync_playwright() as p:
        launch = os.environ.get("VICEFM_CHROMIUM")
        browser = p.chromium.launch(**({"executable_path": launch} if launch else {}))
        fixture = partial(fixture_manifest, Path(tmp) / "media")
        with online_site(Path(tmp) / "site", fixture, frontend_handler=Quiet,
                         media_handler=InterruptibleMedia) as (site, _):
            desktop(browser, site)
            touch(browser, site)
        browser.close()
        print("Search, manual tune, pause, volume, captions, favorites, Q, gestures and offline shell passed.")


if __name__ == "__main__":
    main()
