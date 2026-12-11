import { createSettingsStore } from "./settings-store.mjs";
import { cacheRecording, cachedRecording, collectRecordings, removeRecording } from "./recording-store.mjs";
import { readTimeline } from "./library-pack.mjs";

const scope = "vicefm:" + new URL("./", location.href).pathname;
const space = "web-downloads";
const cacheName = scope + ":offline";
const assetLimit = 12_000_000;

export function supportsOffline() {
  return isSecureContext && "serviceWorker" in navigator && Boolean(globalThis.caches &&
    globalThis.indexedDB && navigator.storage?.getDirectory && globalThis.FileSystemFileHandle &&
    (globalThis.FileSystemFileHandle.prototype.createWritable || globalThis.Worker));
}

function assetsFor(station) {
  const pictures = [station.logo, station.poster, station.backdrop?.file, station.backdrop?.soft].filter(Boolean);
  return [...Object.values(station.sidecars ?? {}).filter(Boolean),
    ...pictures.map(url => ({ url, sha256: /\/([a-f0-9]{64})\//i.exec(new URL(url).pathname)?.[1] }))];
}

async function ensureShell(signal) {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error("离线网页尚未就绪，请刷新后重试。")), 15000);
    function done(error) {
      clearTimeout(timer);
      navigator.serviceWorker.removeEventListener("controllerchange", check);
      signal.removeEventListener("abort", cancel);
      if (error) reject(error);
      else resolve();
    }
    function check() { if (navigator.serviceWorker.controller) done(); }
    function cancel() { done(signal.reason); }
    navigator.serviceWorker.addEventListener("controllerchange", check);
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    else check();
  });
}

async function pinAsset(cache, asset, signal) {
  const old = await cache.match(asset.url);
  if (old) return old.blob();
  const response = await fetch(asset.url, { signal, credentials: "omit", redirect: "error" });
  if (response.status !== 200 || !response.body || Number(response.headers.get("Content-Length")) > assetLimit) {
    await response.body?.cancel();
    throw new Error("无法保存电台美术或字幕。");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > assetLimit) throw new Error("离线附件超过 12 MB。");
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  if (!length) throw new Error("服务器返回空附件。");
  const type = response.headers.get("Content-Type") || "application/octet-stream";
  const blob = new Blob(chunks, { type });
  if (asset.sha256) {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
    if (Array.from(hash, value => value.toString(16).padStart(2, "0")).join("") !== asset.sha256.toLowerCase())
      throw new Error("离线附件与清单校验值不符。");
  }
  signal.throwIfAborted();
  await cache.put(asset.url, new Response(blob, { headers: {
    "Content-Type": type, "Content-Length": String(blob.size),
  } }));
  return blob;
}

export function createOfflineLibrary() {
  const storage = createSettingsStore(false);
  let db;
  let entries = new Map();
  let files = new Map();
  let pinnedURLs = new Set();

  function request(mode, operation) {
    db ??= storage.open();
    return db.then(database => storage.transaction(database, mode, operation));
  }

  async function restore() {
    const rows = await request("readonly", store => store.getAll());
    const loaded = await Promise.all(rows.map(async row => {
      try {
        const audio = await cachedRecording(row.cachedKey, row.cachedVariant.mime, space);
        return audio.size === row.cachedVariant.bytes ? audio : undefined;
      } catch { return undefined; }
    }));
    entries = new Map(rows.map(row => [row.id, row]));
    files = new Map(rows.map((row, index) => [row.id, loaded[index]]));
    pinnedURLs = rows.length ? new Set((await (await caches.open(cacheName)).keys()).map(key => key.url)) : new Set();
  }

  function entry(station) {
    const saved = entries.get(station.id);
    const file = files.get(station.id);
    const valid = Boolean(file && station.recordingId === saved.recordingId && station.variants?.some(variant =>
      variant.sha256 === saved.cachedVariant.sha256 && variant.bytes === saved.cachedVariant.bytes));
    const savedURLs = new Set(saved?.assets.map(asset => asset.url));
    const current = valid && assetsFor(station).every(asset => savedURLs.has(asset.url) && pinnedURLs.has(asset.url));
    const complete = valid && saved.assets.every(asset => pinnedURLs.has(asset.url));
    return { saved, file, valid, complete, current };
  }

  async function recoverRecordings() {
    if (navigator.locks) await collectRecordings(new Set([...entries.values()].map(row => row.cachedKey)), space).catch(() => {});
  }

  async function prune(cache) {
    const keep = new Set([...entries.values()].flatMap(row => row.assets.map(asset => asset.url)));
    for (const key of await cache.keys()) {
      if (!keep.has(key.url)) {
        await cache.delete(key);
        pinnedURLs.delete(key.url);
      }
    }
  }

  function locked(task, signal) {
    if (!navigator.locks) return task();
    return navigator.locks.request(scope + ":offline-write", signal ? { signal } : {}, task);
  }

  async function save(station, variant, signal, progress) {
    await ensureShell(signal);
    return locked(async () => {
      await restore();
      await recoverRecordings();
      const previous = entry(station);
      if (previous.current) return;
      const cache = await caches.open(cacheName);
      const reuseAudio = previous.valid && previous.saved.cachedVariant.sha256 === variant.sha256;
      let key;
      try {
        const assets = new Map();
        for (const asset of assetsFor(station)) {
          if (assets.has(asset.url)) continue;
          signal.throwIfAborted();
          const file = await pinAsset(cache, asset, signal);
          assets.set(asset.url, file);
          pinnedURLs.add(asset.url);
        }
        const sidecars = Object.fromEntries(Object.entries(station.sidecars ?? {}).filter(([, asset]) => asset)
          .map(([role, asset]) => [role, { ...asset, file: assets.get(asset.url) }]));
        const { errors } = await readTimeline({ ...station, sidecars }, signal);
        if (errors.length) throw errors[0];
        const saved = reuseAudio ? { key: previous.saved.cachedKey, file: previous.file } :
          await cacheRecording(variant, signal, { onProgress: progress, space });
        if (!reuseAudio) key = saved.key;
        signal.throwIfAborted();
        const row = { id: station.id, recordingId: station.recordingId, cachedVariant: variant, cachedKey: saved.key,
          logo: station.logo, poster: station.poster, backdrop: station.backdrop, sidecars: station.sidecars,
          assets: [...assets].map(([url, file]) => ({ url, bytes: file.size })) };
        await request("readwrite", store => store.put(row));
        key = undefined;
        entries.set(row.id, row);
        files.set(row.id, saved.file);
        if (previous.saved && previous.saved.cachedKey !== saved.key)
          await removeRecording(previous.saved.cachedKey, space).catch(() => {});
      } finally {
        if (key) await removeRecording(key, space).catch(() => {});
        await prune(cache).catch(() => {});
      }
    }, signal);
  }

  async function remove(ids) {
    return locked(async () => {
      await restore();
      await recoverRecordings();
      const rows = [...entries.values()].filter(row => !ids || ids.includes(row.id));
      if (!rows.length) return;
      await request("readwrite", store => {
        if (!ids) return store.clear();
        for (const row of rows) store.delete(row.id);
      });
      for (const row of rows) {
        entries.delete(row.id);
        files.delete(row.id);
        await removeRecording(row.cachedKey, space).catch(() => {});
      }
      await prune(await caches.open(cacheName));
    });
  }

  function bytesUsed() {
    const distinct = new Map();
    let bytes = 0;
    for (const row of entries.values()) {
      bytes += files.get(row.id)?.size ?? 0;
      for (const asset of row.assets) distinct.set(asset.url, asset.bytes);
    }
    for (const size of distinct.values()) bytes += size;
    return bytes;
  }

  return { restore, entry, save, remove, bytesUsed };
}
