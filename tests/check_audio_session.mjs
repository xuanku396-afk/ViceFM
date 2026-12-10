import assert from "node:assert/strict";
import { createRadio } from "../src/radio-engine.mjs";

function setup({ mobile = true, available = true, restricted = false, initial = "auto" } = {}) {
  const events = [];
  let type = initial;
  const session = {
    get type() { return type; },
    set type(value) {
      if (restricted) throw new TypeError("Unavailable audio session");
      events.push(value);
      type = value;
    },
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { userAgent: mobile ? "iPhone EdgiOS" : "Desktop Chrome", audioSession: available ? session : undefined },
  });
  const doc = new EventTarget();
  doc.hidden = false;
  doc.createElement = () => Object.assign(new EventTarget(), {
    readyState: 4, duration: 60, paused: true,
    load() {},
    removeAttribute() { delete this.src; },
    pause() { this.paused = true; },
    async play() {
      events.push("play");
      if (this.src === "missing") throw new Error("Missing audio");
      this.paused = false;
    },
  });
  globalThis.document = doc;
  globalThis.window = new EventTarget();
  window.AudioContext = class {
    constructor() {
      events.push("context");
      throw new Error("Use native volume for this test");
    }
  };
  globalThis.cancelAnimationFrame = () => {};
  globalThis.requestAnimationFrame = () => {};
  const failures = [];
  const radio = createRadio({ position: () => 10, onChange() {}, onFailure: (...args) => failures.push(args) });
  return { radio, doc, events, failures, session, systemType: value => { type = value; } };
}

const station = id => ({ id, url: id, expectedDuration: 60 });

{
  const { radio, doc, events, failures, session, systemType } = setup();
  radio.warm([station("one")]);
  assert.equal(session.type, "auto");
  radio.tune(station("one"), 10);
  assert.deepEqual(events.slice(0, 3), ["playback", "context", "play"]);
  radio.tune(station("two"), 20);
  assert.deepEqual(events.filter(x => x === "playback"), ["playback"]);
  radio.tune(station("missing"), 10);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(failures.length, 1);
  assert.equal(radio.snapshot().audible, "two");
  assert.equal(session.type, "playback");

  doc.hidden = true;
  systemType("auto");
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(session.type, "auto");
  doc.hidden = false;
  doc.dispatchEvent(new Event("visibilitychange"));
  assert.equal(session.type, "playback");
  systemType("auto");
  window.dispatchEvent(new Event("pageshow"));
  assert.equal(session.type, "playback");
  radio.stop();
  assert.equal(session.type, "auto");
  window.dispatchEvent(new Event("pageshow"));
  assert.equal(session.type, "auto");
}

{
  const { radio, session } = setup({ initial: "ambient" });
  radio.tune(station("missing"), 10);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(session.type, "ambient");
}

for (const options of [{ mobile: false }, { available: false }, { restricted: true }]) {
  const { radio, session } = setup(options);
  assert.equal(radio.tune(station("one"), 10), true);
  assert.equal(radio.snapshot().playing, true);
  assert.equal(session.type, "auto");
  radio.stop();
}

console.log("iOS audio session start, tune, stop, foreground restoration and compatibility passed.");
