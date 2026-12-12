import { installFullscreen } from "./fullscreen.mjs";
import { cueAt } from "./timeline.mjs";

const $ = id => document.getElementById(id);

function describe(button, label, shortcut) {
  if (button.getAttribute("aria-label") === label) return;
  button.setAttribute("aria-label", label);
  button.title = label + " (" + shortcut + ")";
}

export function formatTime(seconds) {
  const value = Math.max(0, Math.floor(seconds || 0));
  const minutes = Math.floor(value / 60);
  const rest = String(value % 60).padStart(2, "0");
  if (minutes < 60) return minutes + ":" + rest;
  return Math.floor(minutes / 60) + ":" + String(minutes % 60).padStart(2, "0") + ":" + rest;
}

function createScale({ position, seekTo, prepareTracks }) {
  const input = $("seek");
  const scale = $("scale");
  const preview = $("cue-preview");
  const elapsed = $("elapsed");
  let station;
  let duration;
  let dragging = false;
  let cursor;
  let tick;

  function paint(seconds) {
    const text = formatTime(seconds);
    if (elapsed.textContent !== text || !input.hasAttribute("aria-valuetext")) {
      elapsed.textContent = text;
      input.setAttribute("aria-valuetext", text + " / " + formatTime(duration));
    }
    scale.style.setProperty("--position", (100 * seconds / duration).toFixed(4) + "%");
  }

  function showCue(seconds) {
    cursor = seconds;
    preview.hidden = false;
    preview.style.setProperty("--hover-pos", (seconds / duration * 100) + "%");
    const song = cueAt(station.segmentIndex, seconds);
    preview.firstElementChild.textContent = formatTime(seconds);
    preview.lastElementChild.textContent = song ? [song.title, song.artist].filter(Boolean).join(" · ") : "";
  }

  function cancel() {
    dragging = false;
    cursor = undefined;
    preview.hidden = true;
  }

  function update(next, playback, live, switching) {
    clearTimeout(tick);
    const length = playback.audible === next.id && playback.duration || next.duration;
    if (next !== station || length !== duration) {
      cancel();
      station = next;
      duration = length;
      $("airtime").hidden = !(Number.isFinite(duration) && duration > 0);
      if ($("airtime").hidden) return;
      $("duration").textContent = formatTime(duration);
      elapsed.style.width = formatTime(duration).length + "ch";
      input.removeAttribute("aria-valuetext");
      input.max = Math.max(0, Math.floor(duration - .02));
      input.setAttribute("aria-label", station.name + " 广播进度");
    }
    if ($("airtime").hidden) return;
    input.disabled = switching;
    if (switching) cancel();
    if (!dragging) {
      const seconds = playback.audible === next.id ? playback.time : position(next, Date.now());
      input.value = Math.floor(seconds);
      paint(seconds);
    }
    // Live clocks continue to advance with the receiver off. No audio is loaded for this.
    if (!playback.audible && live && !document.hidden) {
      tick = setTimeout(() => update(next, playback, live, switching), 1000);
    }
  }

  input.addEventListener("pointerenter", async () => {
    const target = station;
    await prepareTracks(target);
    if (station === target && cursor !== undefined) showCue(cursor);
  });
  input.addEventListener("pointermove", event => {
    if (input.disabled || dragging || event.pointerType === "touch") return;
    const bounds = input.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    showCue(Math.round(ratio * Number(input.max)));
  });
  input.addEventListener("pointerleave", () => { if (!dragging) cancel(); });
  input.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    input.setPointerCapture(event.pointerId);
    dragging = true;
  });
  input.addEventListener("input", () => {
    paint(input.valueAsNumber);
    showCue(input.valueAsNumber);
  });
  input.addEventListener("change", () => {
    const seconds = input.valueAsNumber;
    cancel();
    if (!input.disabled) seekTo(seconds);
  });
  input.addEventListener("pointerup", cancel);
  input.addEventListener("pointercancel", cancel);
  input.addEventListener("blur", cancel);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { clearTimeout(tick); cancel(); }
  });
  return update;
}

export function createPlayerControls({ radio, settings, save, toggle, step, tracks, captions, library, error, ...clock }) {
  const play = $("play");
  const volume = $("volume");
  const mute = $("mute");
  const fullscreen = $("fullscreen-toggle");
  const updateScale = createScale(clock);
  play.addEventListener("click", toggle);
  $("previous").addEventListener("click", () => step(-1));
  $("next").addEventListener("click", () => step(1));
  $("tracks").addEventListener("click", tracks);
  $("cc").addEventListener("click", captions);

  function applyVolume() {
    const level = settings.muted ? 0 : settings.volume;
    radio.setVolume(level / 100);
    volume.value = level;
    volume.style.setProperty("--level", level + "%");
    volume.setAttribute("aria-valuetext", level + "%");
    mute.setAttribute("aria-pressed", String(!level));
    describe(mute, level ? "静音" : "取消静音", "M");
  }
  volume.addEventListener("input", () => {
    settings.volume = volume.valueAsNumber;
    settings.muted = false;
    applyVolume();
  });
  volume.addEventListener("change", save);
  mute.addEventListener("click", () => {
    settings.muted = Boolean(settings.volume) && !settings.muted;
    if (!settings.volume) settings.volume = 50;
    applyVolume();
    save();
  });
  applyVolume();

  let full = false;
  let idleTimer;
  let playing = false;
  let keyboardFocus = false;
  function reveal() {
    clearTimeout(idleTimer);
    document.body.classList.remove("is-immersed");
    if (!full || !playing) return;
    idleTimer = setTimeout(() => {
      if (document.querySelector("dialog[open], body.is-tuning, body.is-touch-dragging, input:active") ||
          (keyboardFocus && document.querySelector(":focus-visible"))) return;
      document.body.classList.add("is-immersed");
    }, 3500);
  }
  installFullscreen(fullscreen, error, active => {
    full = active;
    reveal();
  });
  for (const event of ["pointerdown", "pointermove", "pointerup", "keydown", "keyup", "focusin"]) {
    document.addEventListener(event, () => { if (full) reveal(); }, { passive: true });
  }

  // Space activates a tab-focused button. After a pointer click it controls
  // playback, even if that browser left focus on the clicked button.
  document.addEventListener("pointerdown", () => { keyboardFocus = false; }, { passive: true });
  document.addEventListener("keydown", event => {
    if (event.key === "Tab") keyboardFocus = true;
    if (event.defaultPrevented || event.isComposing || event.altKey || event.metaKey || event.ctrlKey ||
        document.body.classList.contains("is-tuning") || document.querySelector("dialog[open]") ||
        event.target.closest("input:not([type=range]), select, textarea, [contenteditable=true]")) return;
    const key = event.key.toLowerCase();
    if (key === " " && keyboardFocus && event.target.closest("button")) return;
    if (key.startsWith("arrow") && event.target.matches("input[type=range]")) return;
    const actions = {
      " ": toggle, arrowleft: () => step(-1), arrowright: () => step(1),
      c: captions, f: () => { if (!fullscreen.hidden) fullscreen.click(); },
      m: () => mute.click(), "/": library,
    };
    if (!Object.hasOwn(actions, key)) return;
    event.preventDefault();
    if (!event.repeat) actions[key]();
  });

  function update(station, playback, requested, switching, number) {
    if (playing !== playback.playing) {
      playing = playback.playing;
      reveal();
    }
    play.classList.toggle("is-started", requested);
    play.classList.toggle("is-loading", requested && !playback.ready);
    describe(play, requested ? "暂停" : "播放", "空格");
    const channel = playback.audible ? "" : "CH " + String(number).padStart(2, "0");
    if ($("channel-no").textContent !== channel) $("channel-no").textContent = channel;
    updateScale(station, playback, settings.mode === "live", switching);
  }
  return { update };
}
