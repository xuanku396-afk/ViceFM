import { createStationDeck } from "./vice-deck.mjs";
import { createArtView, createMeter, formatCaption, stationFace, stationGenre } from "./vice-view.mjs";
import * as profile from "./profile.mjs";
import { createSettingsStore } from "./settings-store.mjs";
import { clockKey, stationPosition as broadcastPosition } from "./broadcast-clock.mjs";
import { openDirectoryPack, openFolderPack, openHostedPack, openManifestFile, readTimeline,
  verifyRange, mergeSources } from "./library-pack.mjs";
import { createRadio } from "./radio-engine.mjs";
import { createOfflineLibrary, supportsOffline } from "./offline-library.mjs";
import { installDownloads } from "./download-panel.mjs";
import { installFullscreen } from "./fullscreen.mjs";
import { cacheRecording, cachedRecording, removeRecording } from "./recording-store.mjs";
import { alignLanguages, cueAt, indexCues, parseCaptions, recordingSegments } from "./timeline.mjs";

const { privateEdition, referenceStations: gtaStations, defaultManifest } = profile;
const android = profile.androidPlatform?.available ? profile.androidPlatform : undefined;
const $ = id => document.getElementById(id);
const gtaByName = new Map(gtaStations.flatMap(station =>
  [station.id, station.name].map(name => [catalogKey(name), station])));
document.documentElement.dataset.vicefmEdition = privateEdition ? "private" : "public";
const storage = createSettingsStore(privateEdition);
const settings = readSettings();
const catalog = gtaStations.map(reference => prepare({
  id: gtaStationId(reference), catalogId: reference.id, name: reference.name,
  duration: reference.duration, genre: reference.genre, kind: reference.kind, scene: reference.scene,
  logo: reference.logo, packLogo: Boolean(reference.logo),
  referenceSegments: reference.tracks && recordingSegments(reference.tracks, reference.duration, reference.kind),
}));
const packaged = new Map();
const webDownloads = !privateEdition && !android;
const offline = webDownloads && createOfflineLibrary();
const bundledPackURL = defaultManifest && new URL(defaultManifest, location.href).href;
const hostPack = android ? android.manifestURL().catch(() => undefined) : undefined;
const pendingTimelines = new Map();
const checkedTimelines = new WeakSet();
const captionText = new WeakMap();
let savedDirectory;
let retryId;
let folderPack;
let presentation;
let stations = [...catalog];
let active;
let wantsPlayback = false;
let serviceUnavailable = false;
let mediaError = "";
let feedbackTimer;
let lastSaved = 0;
let db;
let importing = false;
let touchPressed;
let captionMotion;
let captionHiding = false;
let captionFrame = 0;
let captionStamp = 0;
let warmer;
let focusedStation;
let cacheAbort;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const artwork = createArtView($("artwork"));
const radio = (android?.createRadio ?? createRadio)({
  position: stationPosition, onChange: playbackChanged, onFailure: tuneFailed, onSelection: nativeSelection,
  preload: privateEdition ? "auto" : "metadata",
});
const meter = createMeter(radio, $("meter"));
const deck = createStationDeck($("stations"), {
  select: (id, preservePlayback) => choose(id, preservePlayback ? wantsPlayback : true), face: stationFace, describe: stationGenre, preview: previewStation,
});

document.addEventListener("pointerdown", event => {
  if (!event.isPrimary || event.pointerType !== "touch") return;
  touchPressed = event.target.closest("button:enabled, select:enabled, summary, .brand");
  touchPressed?.classList.add("touch-pressed");
}, { passive: true });

for (const name of ["pointerup", "pointercancel"]) {
  document.addEventListener(name, event => {
    if (!event.isPrimary || event.pointerType !== "touch") return;
    touchPressed?.classList.remove("touch-pressed");
    touchPressed = null;
  }, { passive: true });
}

function readSettings() {
  const saved = storage.read();
  return {
    activeId: saved?.activeId,
    mode: saved?.mode === "resume" ? "resume" : "live",
    language: ["both", "zh", "en", "off"].includes(saved?.language) ? saved.language : "both",
    lyrics: saved?.lyrics ?? true,
    dj: saved?.dj ?? true,
    offsets: saved?.offsets ?? {},
    clocks: saved?.clocks ?? {},
    epoch: saved?.epoch ?? null,
  };
}

function saveSettings() {
  storage.save(settings);
}

function libraryRequest(mode, operation, store) {
  return storage.transaction(db, mode, operation, store);
}

function prepare(station) {
  return {
    ...station,
    lyricIndex: indexCues(station.lyrics ?? []),
    djIndex: indexCues(station.dj ?? []),
    adIndex: indexCues(station.ads ?? []),
    programIndex: indexCues(station.program ?? []),
    segmentIndex: indexCues(station.segments ?? []),
  };
}

function storedStation(station) {
  const { lyricIndex, djIndex, adIndex, programIndex, segmentIndex, referenceSegments, ...record } = station;
  if (record.cachedKey) {
    delete record.blob;
    if (record.variants) record.variants = record.variants.filter(variant => !variant.cacheCopy);
  }
  return record;
}

function playable(station) {
  return Boolean(station?.blob || station?.url);
}

function time() {
  const playback = radio.snapshot();
  return playback.audible === active.id ? playback.time : stationPosition(active, Date.now());
}

function stationPosition(station, now) {
  return broadcastPosition(station, settings, now, privateEdition);
}

const clockFor = station => clockKey(station, privateEdition);

function remember(now = Date.now(), playback = radio.snapshot()) {
  const audible = stations.find(station => station.id === playback.audible);
  if (audible) settings.clocks[clockFor(audible)] = { offset: playback.time, at: now };
}

function loadTimeline(station) {
  if (!station?.sidecars || station.downloadedTimeline || checkedTimelines.has(station)) return;
  if (pendingTimelines.has(station)) return pendingTimelines.get(station).promise;
  const controller = new AbortController();
  const job = { controller };
  job.promise = readTimeline(station, controller.signal).then(({ data, errors }) => {
    if (pendingTimelines.get(station) !== job || controller.signal.aborted) return;
    Object.assign(station, prepare({ ...station, ...data }));
    checkedTimelines.add(station);
    render();
    if (detailStation === station && viewingTracks()) renderTrackList(station);
    if (errors.length && station === active) status("部分时间轴暂不可用 · " + errors[0].message);
  }).catch(error => {
    if (!controller.signal.aborted && active === station) status(error.message);
  }).finally(() => {
    if (pendingTimelines.get(station) === job) pendingTimelines.delete(station);
  });
  pendingTimelines.set(station, job);
  return job.promise;
}

function refreshTimelines(extra = []) {
  const playback = radio.snapshot();
  const listening = wantsPlayback || playback.playing;
  const desired = new Set([listening ? active : null, listening ? onAirStation(playback) : null,
    viewingTracks() ? detailStation : null, ...extra]);
  for (const [station, job] of pendingTimelines) {
    if (desired.has(station)) continue;
    pendingTimelines.delete(station);
    job.controller.abort();
  }
  for (const station of desired) loadTimeline(station);
}

function renderStations(selected = active?.id) {
  deck.setStations(stations, selected);
  if (privateEdition) renderGtaCatalog();
}

function catalogKey(name) {
  return String(name ?? "").normalize("NFKC").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function gtaStationId(reference) {
  return "gta-vi:" + reference.id;
}

function onAirStation(playback) {
  return stations.find(station => station.id === playback.audible) ?? active;
}

function canEditCaptions(station) {
  return playable(station) && !station.folderMounted && !station.packRecording;
}

function renderGtaCatalog() {
  const listing = gtaStations.length ? gtaStations : stations.map(station => ({ id: station.id, name: station.name }));
  let available = 0;
  const rows = listing.map(reference => {
    const row = document.createElement("li");
    const text = document.createElement("button");
    text.type = "button";
    text.className = "quiet";
    text.dataset.reference = reference.id;
    const id = document.createElement("code");
    id.textContent = reference.id;
    text.append(reference.name, id);
    const state = document.createElement("small");
    const station = stations.find(item => item.id === reference.id || item.catalogId === reference.id);
    const hasRecording = playable(station);
    if (hasRecording) available += 1;
    state.textContent = hasRecording
      ? [station.lyrics?.length && "歌词", station.dj?.length && "串场", station.ads?.length && "广告", station.program?.length && "节目"].filter(Boolean).join(" · ") || "已备录音"
      : "缺少录音";
    row.append(text, state);
    return row;
  });
  $("gta-catalog").replaceChildren(...rows);
  $("gta-count").textContent = available + "/" + listing.length + " 项已备录音";
}

function syncSelection() {
  if (!active) return;
  deck.sync(active.id);
  queueMicrotask(updateArtwork);
  if (privateEdition) {
    const editable = canEditCaptions(active);
    for (const id of ["add-captions", "find-lyrics"]) {
      for (const element of $(id).elements) element.disabled = !editable;
    }
    $("delete-station").disabled = !active.imported;
    $("save-recording").hidden = !active.url || Boolean(active.blob);
    $("remove-download").hidden = !active.cachedKey;
  }
  renderSettings();
}

function clearCaption() {
  captionMotion?.cancel();
  captionMotion = undefined;
  captionHiding = false;
  $("captions").hidden = true;
  $("artwork").classList.remove("has-lyrics");
  for (const id of ["caption-zh", "caption-en"]) setText($(id), "");
}

function hideCaption() {
  const panel = $("captions");
  if (panel.hidden || captionHiding) return;
  if (reducedMotion.matches) {
    clearCaption();
    return;
  }
  const content = panel.querySelector(".caption-content");
  const opacity = Number(getComputedStyle(content).opacity);
  captionMotion?.cancel();
  captionHiding = true;
  $("artwork").classList.remove("has-lyrics");
  const animation = content.animate([{ opacity }, { opacity: 0 }],
    { duration: 145, easing: "ease-out", fill: "forwards" });
  animation.startTime = document.timeline.currentTime;
  captionMotion = animation;
  animation.onfinish = () => {
    if (captionMotion === animation) clearCaption();
  };
}

function showFailure(message) {
  mediaError = message;
  clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(() => {
    mediaError = "";
    render();
  }, 6000);
}

function choose(id, play, restore = false) {
  const station = stations.find(item => item.id === id);
  if (!station) return;
  const now = Date.now();
  const unavailableOffline = webDownloads && !navigator.onLine && !station.blob;
  if (play && (!playable(station) || unavailableOffline)) {
    if (!wantsPlayback) {
      active = station;
      settings.activeId = station.id;
      syncSelection();
      clearCaption();
      saveSettings();
    } else deck.sync(active.id);
    showFailure(unavailableOffline ? station.name + " 尚未下载，联网后可收听" :
      privateEdition ? station.name + " 缺少录音" : station.name + " 暂时无法收听");
    render();
    return;
  }
  if (active?.id === id && !restore && (!play || wantsPlayback)) return;
  remember(now);
  active = station;
  settings.activeId = id;
  retryId = undefined;
  if (play && settings.epoch === null) settings.epoch = now;
  mediaError = "";
  wantsPlayback = play;
  syncSelection();
  if (play) {
    if (!radio.tune(station, stationPosition(station, now))) {
      tuneFailed(id, radio.snapshot().audible, "无法切换录音");
    }
  } else radio.stop();
  refreshTimelines();
  scheduleWarm();
  saveSettings();
  render();
}

function tuneFailed(id, audibleId, reason) {
  if (active?.id !== id) return;
  const failed = active.name;
  if (!navigator.onLine) retryId = id;
  const previous = stations.find(station => station.id === audibleId);
  wantsPlayback = Boolean(previous);
  if (previous) {
    active = previous;
    settings.activeId = previous.id;
    syncSelection();
    saveSettings();
  }
  showFailure(failed + " · " + reason);
  scheduleWarm();
}

function start() {
  if (active) choose(active.id, true, true);
  else if (serviceUnavailable) location.reload();
}

function pause() {
  remember();
  retryId = undefined;
  wantsPlayback = false;
  radio.stop();
  hideCaption();
  saveSettings();
  render();
}

function step(direction) {
  const available = stations.filter(playable);
  if (!available.length) return;
  const index = available.findIndex(item => item.id === active.id);
  const next = index < 0 ? (direction > 0 ? 0 : available.length - 1)
    : (index + direction + available.length) % available.length;
  choose(available[next].id, true);
}

function adjustPosition(value) {
  if (!playable(active)) return;
  const playback = radio.snapshot();
  const total = playback.audible === active.id ? playback.duration : active.duration;
  const end = total > 0 ? Math.max(0, total - .02) : Infinity;
  const next = Math.min(end, Math.max(0, value));
  settings.clocks[clockFor(active)] = { offset: next, at: Date.now() };
  if (wantsPlayback) radio.seekTo(next);
  saveSettings();
  render();
}

function setMode(mode) {
  if (mode === settings.mode) return;
  const now = Date.now();
  const positions = stations.filter(playable).map(station => [clockFor(station),
    station === active ? time() : stationPosition(station, now)]);
  settings.mode = mode;
  radio.setMode?.(mode);
  for (const [id, offset] of positions) settings.clocks[id] = { offset, at: now };
  scheduleWarm();
  saveSettings();
  render();
}

function updateArtwork() {
  const station = stations.find(item => item.id === focusedStation) ?? active;
  if (!station) return;
  const index = stations.indexOf(station);
  const neighbors = [-1, 1].map(offset => stations[(index + offset + stations.length) % stations.length]);
  artwork.select(station, Boolean(focusedStation), neighbors);
}

function previewStation(id) {
  focusedStation = id;
  refreshTimelines();
  updateArtwork();
  scheduleWarm();
}

function scheduleWarm() {
  if (android) return;
  clearTimeout(warmer);
  const focused = stations.find(item => item.id === focusedStation);
  if (!wantsPlayback && !focused) {
    radio.warm([]);
    return;
  }
  // Keep the focused station responsive while ignoring stations passed during fast tuning.
  const delay = privateEdition ? (focused ? 70 : 0) : (focused ? 160 : 350);
  warmer = setTimeout(() => {
    const available = stations.filter(playable);
    const index = available.findIndex(item => item.id === active.id);
    const left = index < 0 ? undefined : available[(index - 1 + available.length) % available.length];
    const right = index < 0 ? undefined : available[(index + 1) % available.length];
    const nearby = wantsPlayback ? [focused, left, right] : [focused];
    const candidates = nearby.filter(station => playable(station) && (!wantsPlayback || station.id !== active.id));
    const warm = [...new Set(candidates)];
    const limited = navigator.connection?.saveData || /(^|-)2g$/.test(navigator.connection?.effectiveType ?? "");
    const playback = radio.snapshot();
    const permitted = warm.filter(station => station.blob || station.url?.startsWith(location.origin + "/") ||
      (!limited && navigator.onLine && (privateEdition || playback.playing || station === focused)));
    const preload = privateEdition ? permitted : permitted.slice(0, 2);
    refreshTimelines(focused ? [focused, ...preload] : preload);
    radio.warm(preload);
  }, delay);
}

function nativeSelection(id, intent) {
  const station = stations.find(item => item.id === id);
  if (!active || !station) return;
  wantsPlayback = intent;
  if (station !== active) {
    active = station;
    settings.activeId = id;
    retryId = undefined;
    mediaError = "";
    syncSelection();
    refreshTimelines();
    saveSettings();
  }
}

function playbackChanged() {
  if (!active) return;
  const now = Date.now();
  const playback = radio.snapshot();
  render(playback);
  if (playback.ready && now - lastSaved >= 5000) {
    remember(now, playback);
    lastSaved = now;
    saveSettings();
    scheduleWarm();
  }
}

function updateCaptionFrame(timestamp) {
  captionFrame = 0;
  if (document.hidden) return;
  if (timestamp - captionStamp >= 45) {
    const playback = radio.snapshot();
    if (!playback.playing) return;
    captionStamp = timestamp;
    renderCaption(playback);
  }
  captionFrame = requestAnimationFrame(updateCaptionFrame);
}

function formatTime(seconds) {
  const value = Math.max(0, Math.floor(seconds || 0));
  const minutes = Math.floor(value / 60);
  const rest = String(value % 60).padStart(2, "0");
  if (minutes < 60) return minutes + ":" + rest;
  return Math.floor(minutes / 60) + ":" + String(minutes % 60).padStart(2, "0") + ":" + rest;
}

function setText(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

function renderCaption(playback = radio.snapshot(), station = onAirStation(playback)) {
  if (document.hidden) return;
  if (!station || !playback.playing || playback.audible !== station.id || settings.language === "off") {
    hideCaption();
    return;
  }
  const position = playback.time + (Number(settings.offsets[station.id]) || 0);
  const programCue = settings.dj && cueAt(station.programIndex, position);
  const djCue = !programCue && settings.dj && cueAt(station.djIndex, position);
  const adCue = !programCue && !djCue && settings.dj && cueAt(station.adIndex, position);
  const cue = programCue || djCue || adCue || (settings.lyrics && cueAt(station.lyricIndex, position));
  if (!cue) {
    hideCaption();
    return;
  }
  let text = captionText.get(cue);
  if (!text) {
    text = { translation: formatCaption(cue.zh), original: formatCaption(cue.en) };
    captionText.set(cue, text);
  }
  const { translation, original } = text;
  const zh = settings.language === "en" && original ? "" : translation;
  const en = settings.language === "zh" && translation ? "" : original;
  if (!zh && !en) {
    hideCaption();
    return;
  }

  const panel = $("captions");
  const chinese = $("caption-zh");
  const source = $("caption-en");
  const kind = programCue ? "program" : djCue ? "dj" : adCue ? "ad" : "lyrics";
  if (panel.dataset.kind !== kind) panel.dataset.kind = kind;
  if (!panel.hidden && !captionHiding && chinese.textContent === zh && source.textContent === en) return;

  const content = panel.querySelector(".caption-content");
  const opacity = captionHiding ? Number(getComputedStyle(content).opacity) : panel.hidden ? 0 : .42;
  captionMotion?.cancel();
  captionMotion = undefined;
  captionHiding = false;
  setText(chinese, zh);
  setText(source, en);
  chinese.hidden = !zh;
  source.hidden = !en;
  panel.hidden = false;
  $("artwork").classList.add("has-lyrics");
  if (!reducedMotion.matches) {
    captionMotion = content.animate([{ opacity }, { opacity: 1 }],
      { duration: 170, easing: "ease-out" });
    captionMotion.startTime = document.timeline.currentTime;
  }
}

let detailStation;
let currentTrackButton;
let positionTrackOnOpen = false;
let trackScrollTimer;
let returnToCatalog;
const trackButtons = new Map();
const trackScroll = $("gta-track-scroll");

function openStationDetails(station = active, catalogButton) {
  if (!station) return;
  returnToCatalog = catalogButton;
  detailStation = station;
  positionTrackOnOpen = true;
  renderTrackList(station);
  showSettingsView(settingsTracks, $("tracks-back"));
  trackScroll.scrollTop = 0;
  updateCurrentTrack(radio.snapshot());
  loadTimeline(station);
}

function renderTrackList(station) {
  setText($("gta-detail-title"), station.name);
  $("gta-detail-mark").replaceChildren(stationFace(station));
  $("gta-detail-mark").hidden = !station.logo;
  const timeCodes = station.segments ?? station.referenceSegments ?? [];
  const verified = Boolean(station.segments?.length);
  setText($("gta-detail-info"), [stationGenre(station),
    station.duration ? formatTime(station.duration) : ""].filter(Boolean).join(" · "));
  setText($("gta-track-hint"), timeCodes.length
    ? (verified ? "" : "参考曲目单 · 时间码对应目录中的录音版本")
    : "此版本暂无曲目时间轴。");
  const previousScroll = trackScroll.scrollTop;
  trackButtons.clear();
  currentTrackButton = undefined;
  const rows = timeCodes.map(segment => {
    const row = document.createElement("li");
    const button = document.createElement(verified ? "button" : "div");
    button.className = "track-entry";
    if (verified) {
      button.type = "button";
      button.dataset.start = segment.start;
      trackButtons.set(segment.start, button);
    }
    const timestamp = document.createElement("time");
    timestamp.textContent = formatTime(segment.start);
    const copy = document.createElement("span");
    copy.className = "track-copy";
    const title = document.createElement("span");
    title.className = "track-title";
    title.textContent = segment.title;
    copy.append(title);
    if (segment.artist) {
      const artist = document.createElement("span");
      artist.className = "track-artist";
      artist.textContent = " · " + segment.artist;
      copy.append(artist);
    }
    button.append(timestamp, copy);
    row.append(button);
    return row;
  });
  $("gta-track-list").replaceChildren(...rows);
  trackScroll.scrollTop = previousScroll;
  updateCurrentTrack(radio.snapshot());
}

function updateCurrentTrack(playback) {
  if (!viewingTracks()) return;
  const segment = playback.playing && playback.audible === detailStation?.id
    ? cueAt(detailStation.segmentIndex, playback.time) : undefined;
  const button = trackButtons.get(segment?.start);
  if (currentTrackButton !== button) {
    currentTrackButton?.removeAttribute("aria-current");
    button?.setAttribute("aria-current", "true");
    currentTrackButton = button;
  }
  if (!positionTrackOnOpen || !button || !trackScroll.clientHeight) return;
  positionTrackOnOpen = false;
  const item = button.getBoundingClientRect();
  const viewport = trackScroll.getBoundingClientRect();
  if (item.top < viewport.top || item.bottom > viewport.bottom) {
    trackScroll.scrollTop += item.top - viewport.top - (trackScroll.clientHeight - item.height) / 2;
  }
}

function updateMediaSession(station, title, artist, playing) {
  if (!("mediaSession" in navigator)) return;
  const current = navigator.mediaSession.metadata;
  if (current?.title !== title || current?.artist !== artist || current?.album !== station.name) {
    navigator.mediaSession.metadata = new MediaMetadata({ title, artist, album: station.name });
  }
  const state = playing ? "playing" : "paused";
  if (navigator.mediaSession.playbackState !== state) navigator.mediaSession.playbackState = state;
}

function render(playback = radio.snapshot()) {
  if (!active) return;
  const station = onAirStation(playback);
  const segment = playback.audible === station.id ? cueAt(station.segmentIndex, playback.time) : undefined;
  const track = segment?.title || station.title || "";
  const artist = segment?.artist || station.artist || "";
  if (!android) updateMediaSession(station, track || station.name, artist, playback.playing);
  if (document.hidden) return;
  if (presentation !== station) {
    clearCaption();
    presentation = station;
    setText($("station-name"), station.name);
    $("now-mark").replaceChildren(stationFace(station));
    $("now-mark").hidden = !station.logo;
  }
  setText($("status").lastElementChild, mediaError);
  $("status").classList.toggle("is-visible", Boolean(mediaError));
  const button = $("radio-status-button");
  const label = (wantsPlayback ? "正在收听 " : "收听 ") + station.name;
  if (button.getAttribute("aria-label") !== label) button.setAttribute("aria-label", label);
  const disabled = String(wantsPlayback);
  if (button.getAttribute("aria-disabled") !== disabled) button.setAttribute("aria-disabled", disabled);
  meter.update(playback.playing);
  if (playback.playing && !captionFrame) captionFrame = requestAnimationFrame(updateCaptionFrame);
  setText($("track-title"), track && track !== station.name ? track : stationGenre(station));
  setText($("track-artist"), artist ? "· " + artist : "");
  updateCurrentTrack(playback);
  renderCaption(playback, station);
}

const settingsDialog = $("settings");
const settingsHome = $("settings-home");
const settingsMenu = $("settings-menu");
const settingsTracks = $("gta-details");
if (offline) installDownloads({
  menu: settingsMenu, dialog: settingsDialog, library: offline, stations: () => [...packaged.values()],
  changed: () => syncDownloads(true),
});
installFullscreen($("fullscreen-toggle"), message => { showFailure(message); render(); });
android?.installResources(settingsMenu, settingsDialog);
let finishSettingsSwitch;
const settingsLabels = {
  language: { both: "双语", zh: "中文优先", en: "原文", off: "关闭" },
  mode: { live: "连续电台", resume: "断点续播" },
};
const captionModes = [
  { lyrics: true, dj: true, label: "全部" },
  { lyrics: true, dj: false, label: "仅歌词" },
  { lyrics: false, dj: true, label: "仅节目" },
  { lyrics: false, dj: false, label: "关闭" },
];

function captionModeIndex() {
  return captionModes.findIndex(mode => mode.lyrics === Boolean(settings.lyrics) && mode.dj === Boolean(settings.dj));
}

function captionOffset() {
  return Number(settings.offsets[active?.id]) || 0;
}

function renderSettings() {
  setText($("language-value"), settingsLabels.language[settings.language]);
  setText($("content-value"), captionModes[captionModeIndex()].label);
  setText($("mode-value"), settingsLabels.mode[settings.mode]);
  const offset = captionOffset();
  setText($("offset-value"), (offset > 0 ? "+" : "") + offset.toFixed(1) + " 秒");
}

function changeSetting(field, direction, coarse = false) {
  if (field === "offset") {
    if (!active) return;
    const offset = Math.round((captionOffset() + direction * (coarse ? 1 : .1)) * 10) / 10;
    settings.offsets[active.id] = Math.min(60, Math.max(-60, offset));
  } else if (field === "content") {
    const mode = captionModes[(captionModeIndex() + direction + captionModes.length) % captionModes.length];
    settings.lyrics = mode.lyrics;
    settings.dj = mode.dj;
  } else {
    const options = Object.keys(settingsLabels[field]);
    const next = options[(options.indexOf(settings[field]) + direction + options.length) % options.length];
    if (field === "mode") {
      setMode(next);
      renderSettings();
      return;
    }
    settings.language = next;
  }
  saveSettings();
  renderSettings();
  renderCaption();
}

function setSettingsTools(open) {
  if (!privateEdition) return;
  settingsMenu.hidden = open;
  $("settings-tools").hidden = !open;
  setText($("settings-title"), open ? "本机工具" : "设置");
  setText($("settings-tools-open"), open ? "返回" : "本机工具");
}

function viewingTracks() {
  return settingsDialog.open && settingsDialog.classList.contains("is-track-view");
}

function showSettingsView(view, focus) {
  const previous = viewingTracks() ? settingsTracks : settingsHome;
  const animate = settingsDialog.open && view !== previous && !reducedMotion.matches;
  const start = animate ? settingsDialog.getBoundingClientRect() : undefined;
  const outgoingWidth = animate ? previous.getBoundingClientRect().width : 0;
  const outgoingOpacity = animate ? Number(getComputedStyle(previous).opacity) : 1;
  const incomingOpacity = animate && !view.hidden ? Number(getComputedStyle(view).opacity) : 0;
  finishSettingsSwitch?.();
  const tracks = view === settingsTracks;
  settingsHome.hidden = tracks;
  settingsTracks.hidden = !tracks;
  settingsDialog.classList.toggle("is-track-view", tracks);
  settingsDialog.setAttribute("aria-labelledby", tracks ? "gta-detail-title" : "settings-title");

  if (!settingsDialog.open) {
    settingsDialog.showModal();
    settingsDialog.getBoundingClientRect();
    settingsDialog.classList.add("is-entered");
  } else if (animate) {
    const end = settingsDialog.getBoundingClientRect();
    view.style.width = view.getBoundingClientRect().width + "px";
    view.classList.add("settings-incoming");
    previous.style.width = outgoingWidth + "px";
    previous.classList.add("settings-outgoing");
    previous.inert = true;
    previous.hidden = false;
    settingsDialog.classList.add("is-switching-view");
    const duration = 250;
    const size = settingsDialog.animate(
      [start, end].map(({ width, height }) => ({ width: width + "px", height: height + "px" })),
      { duration, easing: "cubic-bezier(.22,.7,.25,1)" });
    const outgoing = previous.animate([{ opacity: outgoingOpacity }, { opacity: 0 }], { duration: 140, fill: "forwards" });
    const incoming = view.animate(
      [{ opacity: incomingOpacity }, { opacity: incomingOpacity, offset: .24 }, { opacity: 1 }], { duration });
    const finish = () => {
      if (finishSettingsSwitch !== finish) return;
      finishSettingsSwitch = undefined;
      previous.hidden = true;
      previous.inert = false;
      previous.style.removeProperty("width");
      previous.classList.remove("settings-outgoing");
      view.style.removeProperty("width");
      view.classList.remove("settings-incoming");
      settingsDialog.classList.remove("is-switching-view");
      outgoing.cancel();
      incoming.cancel();
      size.cancel();
    };
    finishSettingsSwitch = finish;
    size.finished.then(finish, finish);
  }
  focus?.focus({ preventScroll: true });
}

async function closeSettings() {
  if (!settingsDialog.classList.contains("is-entered")) return false;
  settingsDialog.classList.remove("is-entered");
  await Promise.allSettled(settingsDialog.getAnimations().map(animation => animation.finished));
  settingsDialog.close();
  return true;
}

function outsideSettings(event) {
  const { left, right, top, bottom } = settingsDialog.getBoundingClientRect();
  return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
}

let pressedBackdrop = false;
$("settings-open").addEventListener("click", event => {
  if (settingsDialog.open) return;
  pressedBackdrop = false;
  setSettingsTools(false);
  renderSettings();
  showSettingsView(settingsHome, event.detail === 0 ? settingsMenu.firstElementChild : undefined);
});
$("settings-close").addEventListener("click", closeSettings);
settingsDialog.addEventListener("cancel", event => {
  event.preventDefault();
  closeSettings();
});
settingsDialog.addEventListener("pointerdown", event => {
  pressedBackdrop = event.target === settingsDialog && outsideSettings(event);
});
settingsDialog.addEventListener("click", event => {
  if (pressedBackdrop && event.target === settingsDialog && outsideSettings(event)) closeSettings();
  pressedBackdrop = false;
});
settingsDialog.addEventListener("keydown", event => {
  if (viewingTracks() || settingsMenu.hidden || event.altKey || event.ctrlKey || event.metaKey) return;
  const row = event.target.closest(".settings-row");
  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
    event.preventDefault();
    const rows = [...settingsMenu.querySelectorAll(".settings-row:not(:disabled)")];
    const current = rows.indexOf(row);
    const next = event.key === "ArrowDown" ? current + 1 : current < 0 ? rows.length - 1 : current - 1;
    rows[(next + rows.length) % rows.length].focus();
  } else if (row?.dataset.setting && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
    event.preventDefault();
    changeSetting(row.dataset.setting, event.key === "ArrowLeft" ? -1 : 1, event.shiftKey);
  }
});
settingsMenu.addEventListener("click", event => {
  const row = event.target.closest(".settings-choice");
  if (!row) return;
  row.focus({ preventScroll: true });
  const direction = event.target.closest("[data-direction]")?.dataset.direction;
  if (direction) changeSetting(row.dataset.setting, Number(direction));
});
$("settings-tools-open")?.addEventListener("click", event => {
  const open = !$("settings-menu").hidden;
  setSettingsTools(open);
  (open ? $("gta-browse") : event.currentTarget).focus();
});

window.addEventListener("pagehide", () => {
  remember();
  saveSettings();
  cacheAbort?.abort();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    cancelAnimationFrame(captionFrame);
    captionFrame = 0;
  } else render();
});

$("gta-browse")?.addEventListener("click", async () => {
  if (!await closeSettings()) return;
  $("gta-library").open = true;
  $("import").showModal();
});
$("radio-status-button").addEventListener("click", () => {
  if (!wantsPlayback) start();
});
$("diagnose-audio")?.addEventListener("click", async event => {
  const button = event.currentTarget;
  const target = playable(active) ? active : stations.find(playable);
  const result = $("audio-diagnostic-result");
  if (!target) {
    setText(result, "请先挂载或导入一台电台录音。");
    return;
  }
  button.disabled = true;
  setText(result, "正在检验本机解码与定位…");
  try {
    const remote = (target.variants ?? [target]).find(variant => variant.url && !variant.blob);
    if (remote) {
      await verifyRange(remote.url, remote.bytes);
      setText(result, "HTTP 206 · 正在验证解码…");
    }
    const { diagnoseAudio } = await import("./audio-diagnostics.mjs");
    await diagnoseAudio(target, message => setText(result, (remote ? "HTTP 206 · " : "") + message));
  } catch (error) {
    setText(result, "音源检查失败 · " + error.message);
  } finally { button.disabled = false; }
});
$("stop-radio").addEventListener("click", () => {
  pause();
  closeSettings();
});
$("gta-track-list").addEventListener("click", event => {
  const button = event.target.closest("button[data-start]");
  if (!button || !detailStation || !viewingTracks()) return;
  closeSettings();
  choose(detailStation.id, true);
  adjustPosition(Number(button.dataset.start));
});
trackScroll.addEventListener("scroll", () => {
  if (!viewingTracks()) return;
  positionTrackOnOpen = false;
  trackScroll.classList.add("is-scrolling");
  clearTimeout(trackScrollTimer);
  trackScrollTimer = setTimeout(() => trackScroll.classList.remove("is-scrolling"), 700);
}, { passive: true });
$("tracks-close").addEventListener("click", closeSettings);
$("tracks-back").addEventListener("click", async () => {
  if (!settingsDialog.classList.contains("is-entered")) return;
  const catalogButton = returnToCatalog;
  if (catalogButton) {
    if (!await closeSettings()) return;
    $("import").showModal();
    catalogButton.focus({ preventScroll: true });
  } else {
    showSettingsView(settingsHome, $("station-details-open"));
  }
});
$("gta-catalog")?.addEventListener("click", event => {
  const button = event.target.closest("button[data-reference]");
  if (!button) return;
  $("import").close();
  openStationDetails(stations.find(station => station.id === button.dataset.reference ||
    station.catalogId === button.dataset.reference), button);
});

$("station-details-open").addEventListener("click", () => {
  if (settingsDialog.classList.contains("is-entered")) openStationDetails();
});
$("import-open")?.addEventListener("click", async () => {
  if (!await closeSettings()) return;
  $("import-status").textContent = "";
  $("import").showModal();
});
if ("mediaSession" in navigator) {
  for (const [name, handler] of [
    ["play", start], ["pause", pause], ["previoustrack", () => step(-1)], ["nexttrack", () => step(1)],
    ["seekto", details => { if (Number.isFinite(details.seekTime)) adjustPosition(details.seekTime); }],
  ]) {
    try { navigator.mediaSession.setActionHandler(name, handler); }
    catch { /* The browser may not implement every media action. */ }
  }
}

async function parseFile(file) {
  if (!file) return [];
  if (file.size > 12_000_000) throw new Error("字幕文件超过 12 MB。");
  return parseCaptions(await file.text(), file.name);
}

function status(message) {
  if (privateEdition) setText($("import-status"), message);
}

function listenForm(id, action) {
  if (!privateEdition) return;
  $(id).addEventListener("submit", async event => {
    event.preventDefault();
    if (importing) return;
    importing = true;
    const button = event.submitter;
    if (button) button.disabled = true;
    status("正在处理…");
    try { await action(event.currentTarget); }
    catch (error) {
      status(error.name === "QuotaExceededError" ? "浏览器存储空间不足。可以改用 NAS 音源。" : error.message);
    }
    finally {
      importing = false;
      if (button) button.disabled = false;
      syncSelection();
    }
  });
}

function insert(station) {
  const existing = stations.findIndex(item => item.id === station.id);
  if (existing < 0) stations.push(station);
  else stations[existing] = station;
}

function localDuration(blob) {
  return new Promise((resolve, reject) => {
    const player = document.createElement("audio");
    const url = URL.createObjectURL(blob);
    const timeout = setTimeout(() => finish(), 8000);
    let finished = false;
    function finish(seconds) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      player.removeAttribute("src");
      player.load();
      URL.revokeObjectURL(url);
      if (Number.isFinite(seconds) && seconds > 0) resolve(seconds);
      else reject(new Error("浏览器无法读取这段录音。可试用 MP3 或 AAC。"));
    }
    player.addEventListener("loadedmetadata", () => finish(player.duration), { once: true });
    player.addEventListener("error", () => finish(), { once: true });
    player.preload = "metadata";
    player.src = url;
  });
}

function makeId() {
  return globalThis.crypto?.randomUUID?.() ?? "station-" + Date.now() + "-" + Math.random().toString(36).slice(2);
}

listenForm("add-station", async form => {
  const name = $("new-name").value.trim();
  if (!name) throw new Error("请填写电台名。");
  const blob = $("new-audio").files[0];
  const [seconds, lyrics, dj, ads, program] = await Promise.all([
    localDuration(blob), parseFile($("new-lyrics").files[0]), parseFile($("new-dj").files[0]),
    parseFile($("new-ads").files[0]), parseFile($("new-program").files[0]),
  ]);
  validateCaptions(seconds, lyrics, dj, ads, program);
  const known = gtaByName.get(catalogKey(name));
  const base = known && stations.find(item => item.catalogId === known.id);
  if (playable(base)) throw new Error("此电台已有录音，请先移除旧版本。");
  const record = {
    ...(base && storedStation(base)), id: base?.id ?? makeId(), name, genre: "本地录音", imported: true, blob, addedAt: Date.now(),
    duration: seconds, lyrics, dj, ads, program,
  };
  await libraryRequest("readwrite", store => store.put(record));
  insert(prepare(record));
  renderStations();
  choose(record.id, false);
  form.reset();
  $("import").close();
});

async function replaceCaptions(record) {
  await libraryRequest("readwrite", store => store.put(record));
  const station = prepare({ ...record, blob: record.blob ?? (active.id === record.id ? active.blob : undefined) });
  insert(station);
  if (active.id === record.id) active = station;
  renderGtaCatalog();
  render();
}

listenForm("add-captions", async form => {
  if (!canEditCaptions(active)) throw new Error("请先选择支持字幕的电台。");
  const lyricFile = $("edit-lyrics").files[0];
  const djFile = $("edit-dj").files[0];
  const adFile = $("edit-ads").files[0];
  const programFile = $("edit-program").files[0];
  if (!lyricFile && !djFile && !adFile && !programFile) throw new Error("请至少选择一份字幕文件。");
  const record = storedStation(active);
  const [lyrics, dj, ads, program] = await Promise.all([
    lyricFile ? parseFile(lyricFile) : record.lyrics,
    djFile ? parseFile(djFile) : record.dj,
    adFile ? parseFile(adFile) : record.ads,
    programFile ? parseFile(programFile) : record.program,
  ]);
  validateCaptions(record.duration, lyrics, dj, ads, program);
  await replaceCaptions({ ...record, lyrics, dj, ads, program });
  form.reset();
  status("字幕已更新。");
});

$("delete-station")?.addEventListener("click", async () => {
  if (!active.imported || importing) return;
  if (!confirm("移除当前电台及其浏览器内保存的素材？")) return;
  const { id, cachedKey } = active;
  const key = clockFor(active);
  try {
    await libraryRequest("readwrite", store => store.delete(id));
    await removeRecording(cachedKey).catch(() => {});
    const fallback = packaged.get(id) ?? catalog.find(station => station.id === id);
    if (fallback) insert(fallback);
    else stations = stations.filter(item => item.id !== id);
    const next = fallback ?? stations[0];
    choose(next.id, false, true);
    renderStations();
    delete settings.clocks[key];
    delete settings.offsets[id];
    saveSettings();
    $("import").close();
  } catch (error) { status(error.message); }
});

function httpURL(value, base) {
  const url = new URL(value, base);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("仅支持 HTTP 或 HTTPS 自有资源。");
  }
  if (/(^|\.)gtamusic\.fun$/i.test(url.hostname)) throw new Error("请使用自己的媒体存储或本地录音。");
  return url.href;
}

async function getJSON(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error("请求失败（" + response.status + "）。");
  return response.json();
}

function fileRole(file) {
  const match = file.name.match(/^(.*?)(?:\.(lyrics|dj|ads|program))?\.([a-z0-9]+)$/i);
  if (!match) return undefined;
  const [, stem, tag, extension] = match;
  const reference = gtaByName.get(catalogKey(stem));
  if (!reference) return undefined;
  if (/^(mp3|m4a|aac|ogg|wav|flac|opus|webm)$/i.test(extension) && !tag) return { reference, kind: "audio" };
  if (/^(lrc|srt|vtt|json)$/i.test(extension)) {
    return { reference, kind: tag?.toLowerCase() || (extension.toLowerCase() === "lrc" ? "lyrics" : "dj") };
  }
  return undefined;
}

function useCached(record, file) {
  if (!file) return record;
  return { ...record, blob: file, variants: [
    { ...record.cachedVariant, blob: file, cacheCopy: true },
    ...(record.variants ?? [{ url: record.url }]),
  ] };
}

function preferLocal(record, base) {
  if (!base) return record;
  const primary = base.blob || (privateEdition && base.packRecording && !base.imported) ? base : record;
  const secondary = primary === base ? record : base;
  return mergeSources(primary, secondary);
}

async function commitRecords(records) {
  const retired = [];
  const kept = records.map(record => {
    const visible = stations.find(station => station.id === record.id);
    const previous = folderPack?.shadow.get(record.id) ?? visible;
    if (!previous?.cachedKey) return record;
    if (previous.recordingId && previous.recordingId === record.recordingId) {
      return { ...record, ...Object.fromEntries(["cachedKey", "cachedType", "cachedVariant", "downloadedTimeline"]
        .map(key => [key, previous[key]])),
        ...Object.fromEntries(["lyrics", "dj", "ads", "program", "segments"].map(key => [key, previous[key]])),
        blob: previous.blob, variants: [
          { ...previous.cachedVariant, blob: previous.blob, cacheCopy: true }, ...(record.variants ?? []),
        ],
      };
    }
    retired.push(previous.cachedKey);
    return record;
  });
  await libraryRequest("readwrite", store => {
    for (const record of kept) store.put(storedStation(record));
  });
  for (const record of kept) {
    const bundled = packaged.get(record.id);
    const base = prepare(preferLocal(record, bundled));
    const mounted = folderPack?.stationById.get(record.id);
    if (mounted) folderPack.shadow.set(record.id, base);
    const station = mounted ? mergePack(mounted, base) : base;
    insert(station);
    if (active?.id === record.id) choose(station.id, false, true);
  }
  await Promise.all(retired.map(key => removeRecording(key).catch(() => {})));
  renderStations();
  syncSelection();
  render();
}

listenForm("add-gta-batch", async form => {
  const result = $("gta-result");
  setText(result, "正在匹配文件…");
  try {
    const groups = new Map();
    const notes = [];
    for (const file of $("gta-files").files) {
      const match = fileRole(file);
      if (!match) {
        notes.push("未匹配 " + file.name);
        continue;
      }
      const { reference, kind } = match;
      const group = groups.get(reference.id) ?? { reference };
      if (group[kind]) group.duplicate = true;
      else group[kind] = file;
      groups.set(reference.id, group);
    }

    const records = [];
    const addedAt = Date.now();
    for (const { reference, audio: blob, lyrics, dj, ads, program, duplicate } of groups.values()) {
      const id = gtaStationId(reference);
      const existing = stations.find(station => station.id === id);
      if (duplicate || (playable(existing) && blob) || (!playable(existing) && !blob)) {
        const reason = duplicate ? "有重复文件" : playable(existing) ? "已有录音" : "缺少录音";
        notes.push(reference.name + " " + reason);
        continue;
      }
      try {
        const [seconds, lyricCues, djCues, adCues, programCues] = await Promise.all([
          blob ? localDuration(blob) : existing.duration,
          lyrics ? parseFile(lyrics) : existing?.lyrics,
          dj ? parseFile(dj) : existing?.dj,
          ads ? parseFile(ads) : existing?.ads,
          program ? parseFile(program) : existing?.program,
        ]);
        validateCaptions(seconds, lyricCues, djCues, adCues, programCues);
        records.push({
          ...(existing && storedStation(existing)), id, catalogId: reference.id, name: reference.name,
          genre: existing?.genre ?? "GTA VI · 本地录音", imported: true, blob: blob ?? existing?.blob,
          duration: seconds, lyrics: lyricCues, dj: djCues, ads: adCues, program: programCues,
          addedAt: existing?.addedAt ?? addedAt + records.length,
        });
      } catch (error) {
        notes.push(reference.name + " " + error.message);
      }
    }
    if (records.length) {
      await commitRecords(records);
      form.reset();
    }
    const message = ["已导入或更新 " + records.length + " 台", ...notes].join("。");
    setText(result, message);
    status("");
  } catch (error) {
    setText(result, "");
    throw error;
  }
});

async function remoteCaptions(value, base) {
  if (!value) return undefined;
  if (typeof value === "object" && (value.original || value.translation)) {
    const [original, translation] = await Promise.all([
      remoteCaptions(value.original, base), remoteCaptions(value.translation, base),
    ]);
    return alignLanguages(original, translation);
  }
  if (typeof value !== "string") return parseCaptions(JSON.stringify(value), "cues.json");
  const url = httpURL(value, base);
  const response = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error("无法读取字幕（" + response.status + "）。");
  if (Number(response.headers.get("Content-Length")) > 12_000_000) throw new Error("字幕文件超过 12 MB。");
  return parseFile(new File([await response.blob()], new URL(url).pathname.split("/").at(-1)));
}


function labeledSegments(station, reference, duration) {
  if (Array.isArray(station.segments)) return recordingSegments(station.segments, duration, reference?.kind);
  if (!["gta6radio-reference", "gta-radio-reference"].includes(station.timing)) return undefined;
  if (!reference || Math.abs(reference.duration - duration) > 2) throw new Error("录音时长与参考曲目表不符。");
  return recordingSegments(reference.tracks.filter(row => row.t < duration), duration, reference.kind);
}

function validateCaptions(duration, ...groups) {
  for (const cues of groups) {
    if (cues?.some(cue => cue.start >= duration || cue.end > duration + 12)) {
      throw new Error("字幕超出录音时长，请检查是否为同一版本。");
    }
  }
}

async function readManifest(url, data, builtin = false) {
  if (!Array.isArray(data.stations)) throw new Error("清单缺少 stations 数组。");
  if (data.version !== undefined && data.version !== 1) throw new Error("不支持此清单版本。");
  const base = data.baseURL ? httpURL(data.baseURL.replace(/\/?$/, "/"), url) : url;
  const records = [];
  const notes = [];
  const seen = new Set();
  for (const entry of data.stations.slice(0, 100)) {
    if (!entry || typeof entry !== "object") continue;
    const reference = gtaByName.get(catalogKey(entry.id)) ?? gtaByName.get(catalogKey(entry.name));
    const original = reference ? catalog.find(station => station.catalogId === reference.id) : undefined;
    const clip = typeof entry.audio === "string" ? { path: entry.audio, duration: entry.duration }
      : entry.audio ?? entry.continuous;
    const duration = clip ? Number(clip.duration ?? entry.duration) : original?.duration;
    const id = original?.id ?? (entry.id ? "collection:" + String(entry.id).trim().slice(0, 80) : makeId());
    const name = String(reference?.name || entry.name || entry.id || clip?.title || "电台");
    if (seen.has(id)) {
      notes.push(name + " 在清单中重复");
      continue;
    }
    seen.add(id);
    try {
      const audioURL = clip?.path ? httpURL(clip.path, base) : undefined;
      if ((!audioURL && !original) || !Number.isFinite(duration) || duration <= 0) throw new Error("缺少有效音频地址或时长。");
      const logo = packaged.get(id)?.logo;
      const existing = builtin ? undefined : stations.find(station => station.id === id);
      if (audioURL && playable(existing) && existing.url !== audioURL) throw new Error("已绑定另一版录音。");

      const captions = entry.captions ?? {};
      const fields = ["lyrics", "dj", "ads", "program"];
      const results = audioURL ? await Promise.allSettled(fields.map(field => remoteCaptions(captions[field], base))) : [];
      const loadedCaptions = Object.fromEntries(results.map((result, index) => {
        const field = fields[index];
        if (result.status === "rejected") notes.push(name + " 的 " + field + " 字幕读取失败");
        const cues = result.value ?? existing?.[field];
        try { validateCaptions(duration, cues); }
        catch (error) {
          notes.push(name + " 的 " + field + " " + error.message);
          return [field, undefined];
        }
        return [field, cues];
      }));
      records.push({
        ...original, ...(existing && storedStation(existing)), id, name, catalogId: reference?.id,
        logo, title: clip?.title, artist: clip?.artist, duration, url: audioURL,
        imported: !builtin, genre: entry.genre || original?.genre || "自有电台",
        addedAt: existing?.addedAt ?? Date.now() + records.length,
        ...loadedCaptions,
        segments: labeledSegments({ ...entry, segments: entry.tracks ?? entry.segments }, reference, duration)
          ?? existing?.segments,
        timing: entry.timing ?? existing?.timing,
      });
    } catch (error) { notes.push(name + " " + error.message); }
  }
  return { records, notes };
}

listenForm("add-manifest", async form => {
  const file = $("manifest-file").files[0];
  const input = $("manifest-url").value.trim();
  if (!input && !file) throw new Error("请填写清单 URL 或选择 JSON 文件。");
  const url = input ? httpURL(input, location.href) : location.href;
  let result;
  if (file) {
    result = await openManifestFile(file, url, gtaStations);
  } else {
    try { result = await openHostedPack(url, gtaStations); }
    catch (error) {
      if (!privateEdition || !error.message.includes("无法识别媒体清单")) throw error;
      const { records, notes } = await readManifest(url, await getJSON(url));
      result = { records, issues: notes };
    }
  }
  const records = result.records.filter(playable).map(record => ({ ...record, imported: true, addedAt: Date.now() }));
  if (!records.length) throw new Error(result.issues.join("。") || "清单中没有可播放的连续录音。");
  await commitRecords(records);
  form.reset();
  status(["已导入 " + records.length + " 台", ...result.issues].join("。"));
});

$("save-recording")?.addEventListener("click", async () => {
  if (!active?.url || active.blob || cacheAbort || importing) return;
  const station = active;
  const controller = new AbortController();
  cacheAbort = controller;
  const button = $("save-recording");
  button.disabled = true;
  setText(button, "正在保存…");
  let key;
  try {
    navigator.storage?.persist?.().catch(() => {});
    const available = (station.variants ?? [station]).filter(variant => variant.url);
    const audio = document.createElement("audio");
    const variant = available.find(item => !item.query || audio.canPlayType(item.query)) ?? available[0];
    const [{ data, errors }, size] = await Promise.all([
      readTimeline(station, controller.signal), verifyRange(variant.url, variant.bytes, controller.signal),
    ]);
    if (errors.length) throw new Error("离线字幕或曲目未下载完整 · " + errors[0].message);
    const saved = await cacheRecording({ ...variant, bytes: size }, controller.signal);
    key = saved.key;
    const duration = await localDuration(saved.file);
    if (Math.abs(duration - station.duration) > .12) throw new Error("此浏览器读取的录音时长与清单不符。");
    if (stations.find(item => item.id === station.id) !== station) throw new Error("录音已更换，请重新保存。");
    const record = { ...storedStation(station), ...data, cachedKey: key, cachedType: saved.type,
      cachedVariant: variant, downloadedTimeline: true };
    await libraryRequest("readwrite", store => store.put(record));
    key = undefined;
    const updated = prepare(useCached(record, saved.file));
    insert(updated);
    if (active.id === updated.id) active = updated;
    renderGtaCatalog();
    status("已保存 " + updated.name + "，可离线收听。");
  } catch (error) {
    await removeRecording(key).catch(() => {});
    if (error.name !== "AbortError") status(error.message);
  } finally {
    cacheAbort = undefined;
    button.disabled = false;
    setText(button, "保存当前录音到此设备");
    syncSelection();
  }
});

$("remove-download")?.addEventListener("click", async () => {
  const station = active;
  if (!station?.cachedKey || cacheAbort || importing) return;
  const { cachedKey, cachedType, cachedVariant, downloadedTimeline, ...record } = storedStation(station);
  try {
    await libraryRequest("readwrite", store => station.imported ? store.put(record) : store.delete(station.id));
    if (active === station) choose(station.id, false, true);
    await removeRecording(cachedKey).catch(() => {});
    insert(prepare(station.imported ? record : packaged.get(station.id) ?? record));
    if (active?.id === station.id) choose(station.id, false, true);
    status("已移除此台的离线副本。");
  } catch (error) { status(error.message); }
});

listenForm("find-lyrics", async form => {
  if (!canEditCaptions(active)) throw new Error("请先选择支持字幕的电台。");
  const record = storedStation(active);
  const title = $("song-title").value.trim();
  const artist = $("song-artist").value.trim();
  const start = Number($("song-start").value);
  const length = Number($("song-length").value);
  if (!title || !artist || !Number.isFinite(start) || start < 0 || !Number.isFinite(length) || length <= 0) {
    throw new Error("请填写歌名、歌手和正确的曲目时间。");
  }
  if (record.duration && start >= record.duration) throw new Error("曲目起点超出了录音时长。");
  const params = new URLSearchParams({ track_name: title, artist_name: artist, duration: String(Math.round(length)) });
  let track;
  try { track = await getJSON("https://lrclib.net/api/get?" + params); }
  catch (error) {
    if (error.message.includes("404")) throw new Error("LRCLIB 未匹配到这个版本，可导入已有的 LRC。");
    throw new Error("暂时连不上 LRCLIB。");
  }
  if (!track.syncedLyrics) throw new Error("找到的版本没有带时间码的歌词。");
  const end = Math.min(start + length, record.duration || Infinity);
  const cues = parseCaptions(track.syncedLyrics, "song.lrc")
    .filter(cue => cue.start + start < end)
    .map(cue => ({ ...cue, start: cue.start + start, end: Math.min(cue.end + start, end) }));
  if (!cues.length) throw new Error("这段曲目时间内没有可用歌词。");
  const keepOutside = row => row.end <= start || row.start >= end;
  const lyrics = (record.lyrics ?? []).filter(keepOutside).concat(cues);
  const segments = (record.segments ?? []).filter(keepOutside).concat({ start, end, title, artist });
  await replaceCaptions({ ...record, lyrics, segments });
  form.reset();
  status("已加入这首歌的同步歌词。");
});

function mergePack(overlay, base) {
  const prior = overlay.packRecording && playable(base) && overlay.recordingId !== base.recordingId
    ? { referenceSegments: base.referenceSegments } : base;
  return prepare({ ...prior, ...mergeSources(overlay, base), logo: overlay.logo ?? base?.logo,
    poster: overlay.poster ?? base?.poster, backdrop: overlay.backdrop ?? base?.backdrop,
    packLogo: Boolean(overlay.packLogo || base?.packLogo) });
}

function applyFolderPack(result) {
  if (!result.records.length) {
    result.release();
    throw new Error(result.issues.join("。") || "资源包没有可挂载的本地文件。");
  }
  // Release the old audio elements before revoking their image URLs.
  const currentId = active?.id;
  if (active && folderPack) pause();
  const previous = folderPack;
  if (previous) {
    for (const [id, station] of previous.shadow) {
      if (station) insert(station);
      else stations = stations.filter(item => item.id !== id);
    }
  }
  const shadow = new Map();
  const stationById = new Map();
  for (const record of result.records) {
    const base = stations.find(item => item.id === record.id);
    // An icon-only entry should retain an already playable recording.
    const mounted = { ...record, folderMounted: true, imported: false };
    shadow.set(record.id, base);
    stationById.set(record.id, mounted);
    insert(mergePack(mounted, base));
  }
  folderPack = { ...result, shadow, stationById };
  const current = stations.find(station => station.id === currentId);
  const replacement = current && playable(current) ? current : stations.find(playable) ?? current ?? stations[0];
  if (active) {
    choose(replacement.id, false, true);
    renderStations();
  }
  previous?.release();
  const count = result.records.filter(record => record.packRecording).length;
  syncDirectory();
  status(["已挂载 " + count + " 台录音", ...result.issues].join("。"));
}

listenForm("mount-pack", async form => {
  applyFolderPack(await openFolderPack($("pack-folder").files, gtaStations));
  form.reset();
});

function syncDirectory() {
  $("pick-folder").hidden = !window.showDirectoryPicker;
  $("restore-folder").hidden = !savedDirectory || Boolean(folderPack);
  $("disconnect-folder").hidden = !savedDirectory && !folderPack;
}

async function connectDirectory(directory, rememberHandle) {
  applyFolderPack(await openDirectoryPack(directory, gtaStations));
  if (rememberHandle) {
    savedDirectory = directory;
    await libraryRequest("readwrite", store => store.put(directory, "folder"), "preferences")
      .catch(() => status("已挂载目录。此浏览器未能记住目录权限。"));
  }
  syncDirectory();
}

$("pick-folder")?.addEventListener("click", async () => {
  try {
    await connectDirectory(await window.showDirectoryPicker({ mode: "read" }), true);
  } catch (error) { if (error.name !== "AbortError") status(error.message); }
});

$("restore-folder")?.addEventListener("click", async () => {
  try {
    if (await savedDirectory.requestPermission({ mode: "read" }) !== "granted") {
      throw new Error("请重新选择目录，或使用文件导入。");
    }
    await connectDirectory(savedDirectory, false);
  } catch (error) { status(error.message); }
});

$("disconnect-folder")?.addEventListener("click", async () => {
  try {
    if (savedDirectory) await libraryRequest("readwrite", store => store.delete("folder"), "preferences");
  } catch (error) {
    status(error.message);
    return;
  }
  savedDirectory = undefined;
  const previous = folderPack;
  if (previous) {
    const currentId = active?.id;
    if (active) pause();
    for (const [id, station] of previous.shadow) {
      if (station) insert(station);
      else stations = stations.filter(item => item.id !== id);
    }
    folderPack = undefined;
    choose(stations.find(item => item.id === currentId && playable(item))?.id ??
      stations.find(playable)?.id ?? stations[0]?.id, false, true);
    renderStations();
    previous.release();
  }
  syncDirectory();
  status("已断开本地目录。");
});

const manifestURL = new URL("./recordings/manifest.json", location.href).href;
if (privateEdition) {
  try {
    const { records, notes } = await readManifest(manifestURL, await getJSON(manifestURL), true);
    for (const record of records) {
      const station = prepare(record);
      packaged.set(station.id, station);
      insert(station);
    }
    if (notes.length) status(notes.join("。"));
  } catch { /* Older private libraries may omit this manifest. */ }
}

const updatedPackURL = hostPack && await hostPack;
if (updatedPackURL || bundledPackURL) {
  const readPack = async url => {
    const { records, issues } = await openHostedPack(url, gtaStations);
    if (!privateEdition && (issues.length || !catalog.every(station =>
        records.some(record => record.id === station.id && playable(record) && (record.poster || record.backdrop))))) {
      throw new Error("媒体清单不完整");
    }
    return { records, issues };
  };
  try {
    const { records, issues } = updatedPackURL
      ? await readPack(updatedPackURL).catch(() => readPack(bundledPackURL))
      : await readPack(bundledPackURL);
    for (const record of records) {
      const station = mergePack(record, stations.find(item => item.id === record.id));
      packaged.set(station.id, station);
      insert(station);
    }
    if (issues.length) status(issues.join("。"));
  } catch (error) {
    if (privateEdition) status("默认媒体库暂不可用 · " + error.message);
    else {
      serviceUnavailable = true;
      setText($("station-name"), "电台服务暂不可用");
      setText($("track-title"), "点击重试");
      $("radio-status-button").setAttribute("aria-label", "重试连接电台");
      $("station-details-open").disabled = true;
    }
  }
}

function syncDownloads(manual = false) {
  if (!offline) return;
  let redrawDeck = false;
  let removingActiveAudio = false;
  for (const [id, base] of packaged) {
    const { saved, file, valid, current, complete } = offline.entry(base);
    const key = valid ? saved.cachedKey : undefined;
    const prior = stations.find(station => station.id === id);
    // Keep the last complete set for this exact recording until an attachment update succeeds.
    const savedAssets = complete && !current;
    if (prior?.offlineKey === key && Boolean(prior?.savedAssets) === savedAssets) continue;
    const fallback = savedAssets ? { logo: saved.logo, poster: saved.poster, backdrop: saved.backdrop,
      sidecars: saved.sidecars } : {};
    const updated = key ? prepare(useCached({ ...base, ...fallback, offlineKey: key, savedAssets,
      cachedVariant: saved.cachedVariant }, file)) : base;
    insert(updated);
    redrawDeck ||= prior?.logo !== updated.logo;
    if (active?.id === id) {
      removingActiveAudio = Boolean(manual && active.offlineKey && !key && wantsPlayback);
      active = updated;
      presentation = undefined;
    }
  }
  if (!active) return;
  if (redrawDeck) renderStations(active.id);
  if (removingActiveAudio) {
    if (navigator.onLine) choose(active.id, true, true);
    else pause();
  } else {
    updateArtwork();
    refreshTimelines();
    render();
  }
}

if (offline && supportsOffline()) {
  try {
    await offline.restore();
    syncDownloads();
  } catch { /* Streaming works without local storage. */ }
}

async function restorePrivateLibrary() {
  db = await storage.open();
  const custom = await libraryRequest("readonly", store => store.getAll());
  custom.sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0));
  for (const record of custom) {
    if (record.id.startsWith("gta-radio:")) continue;
    const reference = catalog.find(station => station.id === record.id);
    const bundle = packaged.get(record.id);
    if (!record.imported && !bundle && !reference) continue;
    const file = record.cachedKey
      ? await cachedRecording(record.cachedKey, record.cachedType).catch(() => undefined) : record.blob;
    if (!file && !record.url) continue;
    if (record.cachedKey && !file && !record.imported) continue;
    const station = useCached({ ...reference, ...record, blob: record.cachedKey ? undefined : file,
      logo: record.logo ?? bundle?.logo, packLogo: record.packLogo ?? bundle?.packLogo }, record.cachedKey ? file : undefined);
    // A vanished disk cache remains playable through its remote variant.
    if (!file && station.cachedKey) delete station.cachedKey;
    insert(prepare(preferLocal(station, bundle)));
  }
  savedDirectory = await libraryRequest("readonly", store => store.get("folder"), "preferences");
  if (savedDirectory && await savedDirectory.queryPermission({ mode: "read" }) === "granted") {
    await connectDirectory(savedDirectory, false);
  }
}

if (privateEdition) {
  try { await restorePrivateLibrary(); }
  catch { /* The built-in catalog works without a browser library. */ }
  syncDirectory();
}

const key = new URL(location.href).searchParams.get("station");
const reference = gtaByName.get(catalogKey(key));
const savedId = typeof settings.activeId === "string" ? settings.activeId.replace(/^gta-radio:/, "gta-vi:") : undefined;
const saved = stations.find(station => station.id === savedId);
const direct = stations.find(station => station.id === key);
const initialId = document.documentElement.dataset.initialStation;
delete document.documentElement.dataset.initialStation;
const initial = !privateEdition && stations.find(station => station.id === initialId && playable(station));
const available = key === "random" && !initial ? stations.filter(playable) : [];
const shuffled = available.length ? available[Math.floor(Math.random() * available.length)] : undefined;
const first = (initial || shuffled)?.id ?? (reference ? gtaStationId(reference) : direct?.id) ??
  (playable(saved) ? saved.id : stations.find(playable)?.id ?? saved?.id ?? stations[0]?.id);
if (!serviceUnavailable) {
  const offlineFirst = webDownloads && !navigator.onLine &&
    !stations.find(station => station.id === first)?.blob ? stations.find(station => station.blob)?.id : undefined;
  let restored;
  if (android) {
    try { restored = await radio.restore(); } catch { /* Allow the local interface to open. */ }
    radio.setMode(settings.mode);
  }
  const native = restored?.intent && stations.find(station => station.id === restored.selected);
  renderStations(native?.id ?? offlineFirst ?? first);
  if (native) {
    active = native;
    nativeSelection(native.id, true);
    settings.activeId = native.id;
    syncSelection();
    refreshTimelines();
    saveSettings();
    render();
  } else if (android) {
    active = stations.find(station => station.id === first);
    settings.activeId = first;
    syncSelection();
    refreshTimelines();
    saveSettings();
    render();
  } else choose(offlineFirst ?? first, false, true);
}

if (!android && location.protocol !== "file:" && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js", { scope: "./", updateViaCache: "none" }).catch(() => {});
}

window.addEventListener("online", () => {
  if (active) checkedTimelines.delete(active);
  const id = retryId ?? (wantsPlayback && !radio.snapshot().playing ? active?.id : undefined);
  if (id) choose(id, true, true);
  else refreshTimelines();
});
