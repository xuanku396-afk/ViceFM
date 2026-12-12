import { parseCaptions, recordingSegments } from "./timeline.mjs";

const maxText = 12_000_000;
const roles = ["lyrics", "dj", "ads", "program"];
const ids = /^(?:gta-vi:)?[a-z0-9][a-z0-9-]{0,79}$/;
const sha = /^[a-f0-9]{64}$/i;
const formats = {
  opus: { mime: ["audio/ogg", "audio/webm"], query: mime => mime + '; codecs="opus"' },
  aac: { mime: ["audio/mp4"], query: () => 'audio/mp4; codecs="mp4a.40.2"' },
  mp3: { mime: ["audio/mpeg"], query: () => "audio/mpeg" },
};

export function mediaURL(value, base) {
  const url = new URL(value, base);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  // A phone preview can serve its own catalog and media from one LAN origin.
  const sameOrigin = url.origin === globalThis.location?.origin && url.origin === new URL(base).origin;
  if (typeof value !== "string" || !value.trim() || url.username || url.password ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && (local || sameOrigin)))) {
    throw new Error("请使用 HTTPS 音源或本站提供的媒体。");
  }
  url.hash = "";
  return url.href;
}

function relativePath(value) {
  if (typeof value !== "string" || !value || value.split("/").some(part =>
      !part || part === "." || part === ".." || /[\u0000-\u001f\\:?#%]/.test(part))) {
    throw new Error("目录内的资源必须使用安全的相对路径。");
  }
  return value;
}

function combineSignal(signal, timeout = 12000) {
  const deadline = AbortSignal.timeout(timeout);
  if (!signal) return deadline;
  if (AbortSignal.any) return AbortSignal.any([signal, deadline]);
  const controller = new AbortController();
  for (const part of [signal, deadline]) {
    if (part.aborted) controller.abort(part.reason);
    else part.addEventListener("abort", () => controller.abort(part.reason), { once: true });
  }
  return controller.signal;
}

function waitForRetry(delay, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, delay);
    function cancel() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}

const temporaryStatuses = new Set([408, 429, 500, 502, 503, 504]);

function retryAfter(response) {
  const header = response?.headers.get("Retry-After");
  if (!header) return 0;
  if (/^\d+$/.test(header)) return 1000 * Number(header);
  return Math.max(0, Date.parse(header) - Date.now()) || 0;
}

async function remoteResponse(url, { signal, headers, cache } = {}) {
  const deadline = combineSignal(signal);
  const maxRetries = 2;
  for (let attempt = 0;; attempt += 1) {
    let response;
    let failure;
    try {
      response = await fetch(url, { signal: deadline, headers, cache, credentials: "omit", redirect: "error" });
    } catch (error) {
      if (deadline.aborted || error.name !== "TypeError" || globalThis.navigator?.onLine === false) throw error;
      failure = error;
    }
    if (response?.ok) return response;
    const minWait = retryAfter(response);
    if (response) {
      failure = new Error("音源返回 HTTP " + response.status);
      await response.body?.cancel().catch(() => {});
      if (!temporaryStatuses.has(response.status)) throw failure;
    }
    if (attempt === maxRetries || minWait > 8000 || globalThis.navigator?.onLine === false) throw failure;
    await waitForRetry(Math.max(minWait, 300 * 2 ** attempt) + Math.random() * 100, deadline);
  }
}

async function readBytes(asset, signal) {
  if (asset.file) {
    if (asset.file.size > maxText) throw new Error("清单或字幕超过 12 MB。");
    return new Uint8Array(await asset.file.arrayBuffer());
  }
  const response = await remoteResponse(asset.url, { signal, cache: asset.cache });
  if (!response.body) throw new Error("服务器未返回数据。");
  const reader = response.body.getReader();
  const length = Number(response.headers.get("Content-Length"));
  if (length > maxText) {
    await reader.cancel();
    throw new Error("清单或字幕超过 12 MB。");
  }
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxText) throw new Error("清单或字幕超过 12 MB。");
      chunks.push(value);
    }
    const result = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function verifiedBytes(asset, signal) {
  const bytes = await readBytes(asset, signal);
  if (asset.sha256) {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const hex = Array.from(hash, n => n.toString(16).padStart(2, "0")).join("");
    if (hex !== asset.sha256) throw new Error("资源校验值与清单不符。");
  }
  return bytes;
}

async function text(asset, signal) {
  return new TextDecoder().decode(await verifiedBytes(asset, signal));
}

function httpSource(manifestURL) {
  return {
    entry: { url: manifestURL, cache: "reload" },
    resolve: async value => ({ url: mediaURL(value, manifestURL) }),
  };
}

function localFiles(fileAt, prefix = "") {
  return {
    resolve: async value => {
      const file = await fileAt(prefix + relativePath(value));
      if (!file?.size) throw new Error("缺少 " + value);
      return { file };
    },
  };
}

async function fileSource(fileAt) {
  for (const prefix of ["", "radio/"]) {
    const entry = await fileAt(prefix + "manifest.json");
    if (entry?.size) return { ...localFiles(fileAt, prefix), entry: { file: entry }, fileAt };
  }
  throw new Error("请选择包含 manifest.json 的媒体包目录，或包含 radio/ 的 ViceFM 文件夹。");
}

function folderSource(files) {
  const filesByPath = new Map([...files].filter(file => file.webkitRelativePath.includes("/"))
    .map(file => [file.webkitRelativePath.split("/").slice(1).join("/"), file]));
  return fileSource(value => filesByPath.get(value));
}

function handleSource(directory) {
  return fileSource(async value => {
    try {
      const pieces = value.split("/");
      const file = pieces.pop();
      let inside = directory;
      for (const piece of pieces) inside = await inside.getDirectoryHandle(piece);
      return await (await inside.getFileHandle(file)).getFile();
    } catch (error) {
      if (error.name !== "NotFoundError") throw error;
      return undefined;
    }
  });
}

function requireHash(value) {
  if (typeof value !== "string" || !sha.test(value)) throw new Error("缺少有效的 SHA-256。");
  return value.toLowerCase();
}

function version(value) {
  if (typeof value !== "string" || !/^[a-zA-Z0-9._-]{1,128}$/.test(value)) throw new Error("录音标识无效。");
  return value;
}

function asStation(row, id, catalogId, reference) {
  if (typeof row.name !== "string" || !row.name.trim() || row.name.length > 100) throw new Error("电台名称无效。");
  return {
    id, catalogId, name: reference?.name ?? row.name.trim(),
    genre: String(reference?.genre || row.genre || "Radio").slice(0, 100),
    kind: reference?.kind || row.kind || "music",
    scene: reference?.scene ?? (["night", "coast", "road"].includes(row.scene) ? row.scene : undefined),
  };
}

async function audioVariant(spec, format, source) {
  const codec = formats[spec.codec];
  if (!codec?.mime.includes(spec.mime) || !Number.isSafeInteger(spec.bytes) || spec.bytes <= 0) {
    throw new Error("录音格式或字节数无效。");
  }
  const hash = requireHash(spec.sha256);
  const asset = await source.resolve(spec[format]);
  if (asset.file && asset.file.size !== spec.bytes) throw new Error("本地录音大小与清单不符。");
  return {
    url: asset.url,
    blob: asset.file?.slice(0, asset.file.size, spec.mime),
    query: codec.query(spec.mime), codec: spec.codec, mime: spec.mime,
    bytes: spec.bytes, sha256: hash,
  };
}

async function picture(value, source, urls, hash) {
  if (!value) return undefined;
  const asset = await source.resolve(value);
  if (asset.url) return asset.url;
  if (!/\.(?:webp|png|jpe?g|avif)$/i.test(asset.file.name) || asset.file.size > maxText) {
    throw new Error("图片格式或大小无效。");
  }
  if (hash) await verifiedBytes({ ...asset, sha256: requireHash(hash) });
  const url = URL.createObjectURL(asset.file);
  urls.push(url);
  return url;
}

async function sidecar(spec, recordingId, source) {
  if (!spec) return undefined;
  if (spec.recordingId !== recordingId) throw new Error("曲目或字幕对应另一版录音。");
  return {
    ...(await source.resolve(spec.url)),
    sha256: requireHash(spec.sha256),
    name: new URL(spec.url, "https://example.invalid/").pathname.split("/").at(-1),
  };
}

async function withIssues(label, issues, action) {
  try { return await action(); }
  catch (error) { issues.push(label + " · " + error.message); }
}

async function legacyArtwork(fileAt, urls, issues) {
  const posters = new Map();
  const backdrops = new Map();
  const legacyScenes = {
    night: ["vice-night.webp", "vice-night-soft.webp"],
    coast: ["vice-coast.webp", "vice-coast-soft.webp"],
    road: ["twilight.webp", "vice-road-soft.webp"],
  };
  if (!fileAt) return { posters, backdrops };
  const root = localFiles(fileAt);
  for (const directory of ["artwork/", "ViceFM-Source/artwork/"]) {
    const index = await fileAt(directory + "IMPORT-REPORT.json");
    if (!index?.size) continue;
    const report = await withIssues("海报索引", issues, async () => {
      const data = JSON.parse(await text({ file: index }));
      if (!Array.isArray(data.installed) || data.installed.length > 100) throw new Error("海报索引格式无效。");
      return data.installed;
    });
    for (const asset of report ?? []) {
      if (!asset || typeof asset.id !== "string" || !ids.test(asset.id) ||
          !/^[-a-z0-9.]+\.webp$/i.test(asset.file) || !sha.test(asset.sha256)) {
        issues.push("海报索引含有无效条目");
        continue;
      }
      posters.set(asset.id, asset);
    }
    await Promise.all([...posters].map(async ([id, asset]) => {
      const url = await withIssues(id, issues, () => picture(directory + asset.file, root, urls, asset.sha256));
      if (url) posters.set(id, url);
      else posters.delete(id);
    }));
    const sceneRoot = directory.slice(0, -"artwork/".length);
    await Promise.all(Object.entries(legacyScenes).map(async ([scene, [file, soft]]) => {
      if (!(await fileAt(sceneRoot + file))?.size) return;
      const image = await withIssues(file, issues, () => picture(sceneRoot + file, root, urls));
      const blur = (await fileAt(sceneRoot + soft))?.size
        ? await withIssues(soft, issues, () => picture(sceneRoot + soft, root, urls)) : undefined;
      if (image) backdrops.set(scene, { file: image, soft: blur });
    }));
    break;
  }
  return { posters, backdrops };
}

async function normalize(row, legacy, reference, source, urls, issues, visuals) {
  const catalogId = row.id.replace(/^gta-vi:/, "");
  const id = (legacy || reference || row.id.startsWith("gta-vi:") ? "gta-vi:" : "media:") + catalogId;
  const result = asStation(row, id, catalogId, reference);
  const artwork = row.artwork ?? {};
  if (legacy && row.logo) {
    const checked = reference?.artwork;
    if (checked && (row.logo.asset !== checked.asset || row.logo.sha256 !== checked.sha256 ||
        row.logo.source !== "https://six.mics.dev/brands" || !row.logo.permission?.trim())) {
      issues.push(result.name + " · 图标与目录不符");
    } else result.logo = await withIssues(result.name, issues, () => picture(row.logo.path, source, urls, row.logo.sha256));
    result.packLogo = Boolean(result.logo);
  } else result.logo = await withIssues(result.name, issues, () => picture(artwork.logo, source, urls));
  result.poster = await withIssues(result.name, issues, () => picture(artwork.poster, source, urls))
    ?? visuals?.posters.get(catalogId);
  result.backdrop = visuals?.backdrops.get(result.scene ?? "night");
  if (artwork.backdrop?.file) {
    const file = await withIssues(result.name, issues, () => picture(artwork.backdrop.file, source, urls));
    const soft = await withIssues(result.name, issues, () => picture(artwork.backdrop.soft, source, urls));
    if (file) result.backdrop = { file, soft };
  }

  const recording = legacy ? row : row.recording;
  const audio = legacy ? recording.audio : recording?.variants;
  // The retired icon-only local manifest is still valid.
  if (legacy && !audio?.length) return result;
  if (!recording || !Array.isArray(audio) || audio.length < 1 || audio.length > 4 ||
      !Number.isFinite(recording.duration) || recording.duration <= 0 || recording.duration > 7 * 86400) {
    throw new Error("录音时长或音频变体无效。");
  }
  const recordingId = legacy ? requireHash(row.source?.sha256) : version(recording.id);
  const variants = (await Promise.all(audio.map(spec => withIssues(result.name, issues, () =>
    audioVariant(spec, legacy ? "path" : "url", source))))).filter(Boolean);
  if (!variants.length) return result;
  Object.assign(result, {
    ...variants[0], variants, recordingId, duration: recording.duration,
    expectedDuration: recording.duration, packRecording: true,
  });

  if (legacy) {
    async function legacySidecar(path) {
      return path && { ...(await source.resolve(path)), name: path.split("/").at(-1) };
    }
    result.sidecars = {};
    result.sidecars.tracks = await withIssues(result.name, issues, () => legacySidecar(row.tracks));
    if (!row.tracks && row.timing === "gta-radio-reference" && reference &&
        Math.abs(reference.duration - result.duration) <= 2) {
      result.segments = recordingSegments(reference.tracks, result.duration, result.kind);
    }
    for (const role of roles) {
      result.sidecars[role] = await withIssues(result.name, issues, () => legacySidecar(row.captions?.[role]));
    }
  } else {
    // Reject a version mismatch at import rather than displaying a partial, untrusted timeline.
    result.sidecars = { tracks: await sidecar(recording.tracks, recordingId, source) };
    for (const role of roles) result.sidecars[role] = await sidecar(recording.captions?.[role], recordingId, source);
  }
  return result;
}

async function openPack(source, references, signal, data = undefined) {
  data ??= JSON.parse(await text(source.entry, signal));
  const legacy = data.format === "vicefm.radio/1";
  if ((!legacy && data.format !== "vicefm.media/1") || !Array.isArray(data.stations) ||
      !data.stations.length || data.stations.length > 100) throw new Error("无法识别媒体清单或清单超过 100 台。");
  const keys = data.stations.map(row => row?.id);
  if (keys.some(key => typeof key !== "string" || !ids.test(key) || (legacy && key.includes(":")))) {
    throw new Error("电台 ID 无效。");
  }
  const stationIds = keys.map(key => key.replace(/^gta-vi:/, ""));
  if (new Set(stationIds).size !== keys.length) throw new Error("电台 ID 重复。");
  const byId = new Map(references.map(station => [station.id, station]));
  const issues = [];
  const urls = [];
  const release = () => { for (const url of urls) URL.revokeObjectURL(url); };
  try {
    const visuals = legacy && await legacyArtwork(source.fileAt, urls, issues);
    const records = (await Promise.all(data.stations.map(row => withIssues(row.id, issues, () =>
      normalize(row, legacy, byId.get(row.id.replace(/^gta-vi:/, "")), source, urls, issues, visuals || undefined)))))
      .filter(record => record && (record.logo || record.poster || record.backdrop || record.packRecording));
    return { records, issues, release };
  } catch (error) {
    release();
    throw error;
  }
}

export const openFolderPack = async (files, references) => openPack(await folderSource(files), references);
export const openDirectoryPack = async (directory, references) => openPack(await handleSource(directory), references);
export const openHostedPack = (url, references, signal) => openPack(httpSource(url), references, signal);
export async function openManifestFile(file, base, references) {
  const data = JSON.parse(await text({ file }));
  return openPack(httpSource(base), references, undefined, data);
}


// A search and a subsequent tune share the same verified track list. A new
// manifest supplies new asset objects, even when the station ID is unchanged.
const parsedTracks = new WeakMap();

export async function readTimeline(record, signal) {
  const entries = Object.entries(record.sidecars ?? {}).filter(([, asset]) => asset);
  const results = await Promise.allSettled(entries.map(async ([role, asset]) => {
    if (role === "tracks") {
      if (!parsedTracks.has(asset)) {
        const data = JSON.parse(await text(asset, signal));
        parsedTracks.set(asset, recordingSegments(data, record.duration, record.kind));
      }
      return ["segments", parsedTracks.get(asset)];
    }
    const cues = parseCaptions(await text(asset, signal), asset.name);
    if (cues.some(cue => cue.start >= record.duration || cue.end > record.duration + 12)) {
      throw new Error("字幕超出此录音的时间范围。");
    }
    return [role, cues];
  }));
  if (signal?.aborted) throw signal.reason;
  return {
    data: Object.fromEntries(results.filter(result => result.status === "fulfilled").map(result => result.value)),
    errors: results.filter(result => result.status === "rejected").map(result => result.reason),
  };
}

export async function verifyRange(url, expectedSize, signal) {
  const response = await remoteResponse(url, { headers: { Range: "bytes=0-1" }, signal });
  const match = /^bytes 0-1\/(\d+)$/.exec(response.headers.get("Content-Range") ?? "");
  await response.body?.cancel();
  if (response.status !== 206 || !match || (expectedSize && +match[1] !== expectedSize)) {
    throw new Error("需要可跨域读取的 HTTP 206 和正确的 Content-Range。");
  }
  return +match[1];
}

export async function readAudioRange(variant, start, end, signal) {
  const size = end - start;
  let bytes;
  if (variant.blob) {
    bytes = await variant.blob.slice(start, end).arrayBuffer();
  } else {
    const range = `${start}-${end - 1}`;
    const response = await remoteResponse(variant.url, { headers: { Range: `bytes=${range}` }, signal });
    const rangeHeader = response.headers.get("Content-Range");
    const length = response.headers.get("Content-Length");
    const type = response.headers.get("Content-Type")?.split(";", 1)[0].trim();
    if (response.status !== 206 || rangeHeader !== `bytes ${range}/${variant.bytes}` ||
        (length !== null && Number(length) !== size) || type !== variant.mime) {
      await response.body?.cancel().catch(() => {});
      throw new Error("Audio host did not return the requested recording range");
    }
    bytes = await response.arrayBuffer();
  }
  signal.throwIfAborted();
  if (bytes.byteLength !== size) throw new Error("Audio range length does not match the manifest");
  return bytes;
}

// Sources can share a playback fallback only when they use the same recording timeline.
export function mergeSources(primary, other) {
  if (!other || !primary.recordingId || other.recordingId !== primary.recordingId ||
      Math.abs(other.duration - primary.duration) > .12) return primary;
  const variants = [...(primary.variants ?? [primary]), ...(other.variants ?? [other])]
    .filter((variant, index, sources) => (variant.url || variant.blob) &&
      sources.findIndex(item => item.blob === variant.blob && item.url === variant.url) === index);
  return { ...other, ...primary, variants, logo: primary.logo ?? other.logo,
    poster: primary.poster ?? other.poster, sidecars: { ...other.sidecars, ...primary.sidecars } };
}
