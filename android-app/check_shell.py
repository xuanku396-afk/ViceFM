#!/usr/bin/env python3
"""Exercise the packaged Android UI with a test double for the native bridge."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from threading import Thread

from playwright.sync_api import expect, sync_playwright

ASSETS = Path(__file__).parent / "app/src/main/assets/public"

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass

def check():
    manifest = json.loads((ASSETS / "media-manifest.json").read_bytes())
    rows = [{"id": row["id"], "name": row["name"], "received": 0, "state": "none",
             "bytes": row["recording"]["variants"][0]["bytes"]} for row in manifest["stations"]]
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=ASSETS))
    Thread(target=server.serve_forever, daemon=True).start()
    origin = "http://127.0.0.1:%s" % server.server_port
    blocked, errors = [], []
    with sync_playwright() as playwright:
        options = {"channel": "chrome"}
        if os.environ.get("VICEFM_TEST_CHROME"):
            options = {"executable_path": os.environ["VICEFM_TEST_CHROME"]}
        browser = playwright.chromium.launch(**options)
        page = browser.new_page(viewport={"width": 412, "height": 850}, has_touch=True, is_mobile=True)
        page.on("pageerror", lambda error: errors.append(str(error)))

        def only_local(route):
            if not route.request.url.startswith(origin + "/"):
                blocked.append(route.request.url)
                route.abort()
            else:
                route.continue_()

        page.route("**/*", only_local)
        page.add_init_script("""
        const stations = """ + json.dumps(rows) + """;
        let state = {}, notify, wifi = false;
        window.vicefmProbe = { calls: [] };
        HTMLMediaElement.prototype.play = () => { throw new Error("Android must use the native audio renderer"); };
        window.Capacitor = { isNativePlatform: () => true, Plugins: { ViceNative: {
          manifest: async () => ({}),
          addListener: async (_, callback) => (notify = callback, { remove() {} }),
          snapshot: async () => state,
          meter: async () => {},
          spectrum: async () => ({ levels: [.012,.006,0,.003,0,0,0,.001,0,0,0] }),
          mode: async () => {},
          tune: async ({ id, time }) => {
            vicefmProbe.calls.push(["tune", id]);
            if (id === stations[1].id) throw new Error("离线时无法收听");
            state = { selected: id, audible: id, ready: true, playing: true, intent: true, time, duration: 20000 };
            notify(state);
            return state;
          },
          seek: async ({ id, time }) => {
            vicefmProbe.calls.push(["seek", id, time]);
            return state = { ...state, time };
          },
          stop: async () => { vicefmProbe.calls.push(["stop"]); state = {}; },
          resources: async () => ({ stations, downloaded: 0, temporary: 0, free: 1e10, online: false, wifi }),
          downloads: async ({ action, ids, wifi: onlyWifi }) => {
            vicefmProbe.calls.push([action, ids]);
            if (action === "wifi") { wifi = onlyWifi; return; }
            for (const station of stations.filter(row => ids.includes(row.id))) {
              station.state = action === "pause" ? "paused" : action === "download" ? "queued" : "none";
            }
          },
          updateCatalog: async () => ({ updated: false }),
        } }};
        """)
        page.goto(origin + "/?station=flash-fm")
        expect(page.locator("#station-name")).to_have_text(rows[0]["name"])
        expect(page.locator("#stations img")).to_have_count(29)
        assert page.evaluate("vicefmProbe.calls") == []
        assert page.evaluate("navigator.serviceWorker.getRegistrations().then(list => list.length)") == 0
        page.locator("#radio-status-button").click()
        page.wait_for_function("vicefmProbe.calls.some(([name]) => name === 'tune')")
        expect(page.locator("#meter")).to_have_class("meter is-playing")
        page.locator("#settings-open").click()
        page.get_by_role("button", name="资源管理").click()
        expect(page.locator(".resource-row")).to_have_count(29)
        expect(page.locator(".resource-row").first).to_contain_text("离线不可播放")
        page.get_by_label("仅 Wi-Fi 下载").check()
        page.locator(".resource-row").first.get_by_role("button", name="下载").click()
        expect(page.locator(".resource-row").first).to_contain_text("等待下载")
        page.locator(".resource-row").first.get_by_role("button", name="暂停").click()
        expect(page.locator(".resource-row").first).to_contain_text("已暂停")
        page.locator(".resource-row").first.get_by_role("button", name="继续").click()
        expect(page.locator(".resource-row").first).to_contain_text("等待下载")
        page.locator(".resource-row").first.get_by_role("button", name="取消").click()
        expect(page.locator(".resource-row").first).to_contain_text("离线不可播放")
        page.get_by_role("button", name="检查节目与字幕更新").click()
        expect(page.get_by_role("status").filter(has_text="已经是最新版本")).to_have_count(1)
        page.get_by_role("button", name="返回").click()
        page.get_by_role("button", name="当前电台曲目").click()
        expect(page.locator("#gta-details")).to_be_visible()
        tracks = page.locator("#gta-details button.track-entry")
        expect(tracks.first).to_be_visible()
        tracks.first.click()
        page.wait_for_function("vicefmProbe.calls.some(([name]) => name === 'seek')")
        page.keyboard.press("Escape")
        expect(page.locator("#settings")).not_to_be_visible()
        page.locator("[data-station='gta-vi:" + rows[1]["id"] + "']").evaluate("(button) => button.click()")
        expect(page.locator("#status")).to_contain_text("离线时无法收听")
        expect(page.locator("#station-name")).to_have_text(rows[0]["name"])
        browser.close()
    server.shutdown()
    assert not blocked, blocked
    assert not errors, errors
    print("Android UI bridge smoke passed (29 local icons, offline shell, no browser audio or Service Worker, resources and tracks).")

if __name__ == "__main__":
    check()
