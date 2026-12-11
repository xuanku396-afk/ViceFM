#!/usr/bin/env python3
"""On-device smoke test for a dedicated Android emulator using the real R2 endpoints."""
import argparse
from contextlib import contextmanager
import json
from pathlib import Path
import re
import subprocess
import time
from urllib.request import urlopen

from playwright.sync_api import expect, sync_playwright

APP = "app.vicefm.player"
ASSETS = Path(__file__).parent / "app/src/main/assets/public"
PORT = 9223

def adb(*args, timeout=45):
    return subprocess.check_output(("adb", *args), text=True, timeout=timeout).strip()

def shell(*args, timeout=30):
    return adb("shell", *args, timeout=timeout)

def wait_for(action, timeout=25):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = action()
        if result:
            return result
        time.sleep(.2)
    raise AssertionError("Timed out waiting for " + action.__name__)

def network(online):
    shell("cmd", "connectivity", "airplane-mode", "disable" if online else "enable")
    shell("svc", "wifi", "enable" if online else "disable")
    shell("svc", "data", "enable" if online else "disable")

def start():
    shell("am", "start", "-n", APP + "/.MainActivity")

def stop():
    shell("am", "force-stop", APP)

def websocket():
    try:
        pid = shell("pidof", APP)
    except subprocess.CalledProcessError:
        return None
    sockets = shell("cat", "/proc/net/unix")
    socket = next((line.split()[-1][1:] for line in sockets.splitlines()
        if line.endswith("@webview_devtools_remote_" + pid)), None)
    if not pid or not socket:
        return None
    adb("forward", f"tcp:{PORT}", "localabstract:" + socket)
    try:
        return json.load(urlopen(f"http://127.0.0.1:{PORT}/json/version",timeout=2))["webSocketDebuggerUrl"]
    except OSError:
        return None

@contextmanager
def page_for(playwright):
    browser = playwright.chromium.connect_over_cdp(wait_for(websocket,50), no_defaults=True)
    page = wait_for(lambda: next(iter(browser.contexts[0].pages),None))
    try:
        page.wait_for_function("Boolean(window.Capacitor?.Plugins?.ViceNative)", timeout=20000)
        yield page
    finally:
        browser.close()

def native(page, name, data=None):
    return page.evaluate("([name, data]) => Capacitor.Plugins.ViceNative[name](data)", [name, data or {}])

def state(page, station, target=None):
    result = native(page,"snapshot")
    if result.get("error"):
        raise AssertionError(result)
    if result.get("audible") == station and result.get("playing"):
        if target is None or target <= result["time"] < target + 8:
            return result
    return None

def download_row(page, station):
    resources = native(page,"resources")
    return next(row for row in resources["stations"] if row["id"] == station)

def resources_action(page, action, station):
    native(page,"downloads",{"action":action,"ids":[station]})

def check(options):
    if not adb("get-serialno").startswith("emulator-"):
        raise RuntimeError("Use a dedicated Android emulator. This test toggles airplane mode.")
    rows = json.loads((ASSETS/"online-manifest.json").read_bytes())["stations"]
    smallest = min(rows, key=lambda r: r["recording"]["variants"][0]["bytes"])
    short, music = smallest["id"], rows[0]["id"]
    device = shell("getprop","ro.build.version.sdk"), shell("getprop","ro.product.cpu.abi")
    print(f"Android API {device[0]} {device[1]}", flush=True)
    adb("install","-r","-d",str(options.apk),timeout=90)
    try:
        stop()
        network(False)
        cold = time.monotonic()
        start()
        with sync_playwright() as playwright:
            with page_for(playwright) as page:
                expect(page.locator("#station-name")).to_have_text(rows[0]["name"])
                expect(page.locator("#stations img")).to_have_count(29)
                assert not native(page,"snapshot").get("playing")
                assert not native(page,"resources")["online"]
                if options.capture:
                    options.capture.write_bytes(subprocess.check_output(("adb","exec-out","screencap","-p"),timeout=10))
                print(f"Offline start and 29 built-in channel icons ({time.monotonic()-cold:.2f}s including CDP attach).",flush=True)
                network(True)
                wait_for(lambda: native(page,"resources")["online"],45)
                tuned = time.monotonic()
                page.locator("#radio-status-button").evaluate("(button) => button.click()")
                wait_for(lambda: state(page,music),65)
                print(f"R2 Opus first sound ready in {time.monotonic()-tuned:.2f}s ({music}).",flush=True)
                seek = time.monotonic()
                native(page,"seek",{"id":music,"time":180})
                actual = wait_for(lambda: state(page,music,180),55)
                print(f"R2 seek to {actual['time']:.2f}s in {time.monotonic()-seek:.2f}s.",flush=True)
                page.wait_for_function("Array.from(document.querySelectorAll('#meter i')).some(x => x.style.transform)",timeout=12000)
                native(page,"tune",{"id":short,"time":30,"live":False})
                wait_for(lambda: state(page,short,30),55)
                native(page,"seek",{"id":short,"time":45})
                wait_for(lambda: state(page,short,45),45)
                print(f"R2 playback and random seek confirmed for {short} and {music}.",flush=True)
                shell("input","keyevent","3")
                running = wait_for(lambda: state(page,short,45))
                time.sleep(2)
                assert native(page,"snapshot")["time"] > running["time"] + 1
                assert APP in shell("dumpsys","media_session")
                shell("input","keyevent","87")
                next_id = rows[(rows.index(smallest)+1) % len(rows)]["id"]
                wait_for(lambda: state(page,next_id),55)
                start()
                print("MediaSession published; audio advanced while the app was in the background.",flush=True)
                resources_action(page,"download",music)
                wait_for(lambda: download_row(page,music)["received"] > 0,65)
                resources_action(page,"pause",music)
                partial = wait_for(lambda: (row if (row := download_row(page,music))["state"] == "paused" else None))
                assert 0 < partial["received"] < partial["bytes"]
                resources_action(page,"download",music)
                wait_for(lambda: download_row(page,music)["received"] > partial["received"],65)
                resources_action(page,"cancel",music)
                wait_for(lambda: download_row(page,music)["received"] == 0)
                print(f"Paused and resumed a real R2 download at {partial['received']} bytes, then canceled and removed the partial file.",flush=True)
                resources_action(page,"download",short)
                ready = wait_for(lambda: (row if (row := download_row(page,short))["state"] == "downloaded" else None),90)
                print(f"Verified download: {short}, {ready['received']} bytes.",flush=True)
            stop()
            network(False)
            if options.upgrade:
                before = shell("dumpsys","package",APP)
                adb("install","-r",str(options.upgrade),timeout=90)
                after = shell("dumpsys","package",APP)
                before_code = int(re.search(r"versionCode=(\d+)",before)[1])
                after_code = int(re.search(r"versionCode=(\d+)",after)[1])
                assert after_code > before_code
                print(f"Same-signature package upgrade {before_code} to {after_code} while offline.",flush=True)
            start()
            with page_for(playwright) as page:
                assert download_row(page,short)["state"] == "downloaded"
                native(page,"tune",{"id":short,"time":75,"live":False})
                wait_for(lambda: state(page,short,75),35)
                native(page,"stop")
                resources_action(page,"delete",short)
                assert download_row(page,short)["state"] == "none"
                try:
                    native(page,"tune",{"id":short,"time":0,"live":False})
                except Exception as error:
                    assert "离线时无法收听" in str(error)
                else:
                    raise AssertionError("Unexpected playback after offline file deletion")
                assert native(page,"resources")["downloaded"] == 0
                print("Verified offline restart, native playback and seek, file deletion, and offline feedback.",flush=True)
                memory = shell("dumpsys","meminfo",APP)
                pss = re.search(r"TOTAL PSS:\s*(\d+)", memory)
                if pss: print(f"Activity process PSS: {int(pss[1])/1024:.1f} MiB (excludes WebView renderer).",flush=True)
    finally:
        adb("forward","--remove",f"tcp:{PORT}")
        network(True)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk",type=Path)
    parser.add_argument("--upgrade",type=Path)
    parser.add_argument("--capture",type=Path)
    check(parser.parse_args())
