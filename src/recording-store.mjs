import { createDigest } from "./digest.mjs";

const prefix = "vicefm-recordings";

async function audioDirectory(space) {
  if (!navigator.storage?.getDirectory) throw new Error("此浏览器无法保存音频，可通过本地文件导入。");
  const origin = await navigator.storage.getDirectory();
  const scope = new URL("./", location.href).pathname;
  const name = space ? prefix + "-" + space : prefix;
  const folder = space ? name + "-" + encodeURIComponent(scope) :
    location.pathname === "/" ? name : name + "-" + encodeURIComponent(scope);
  return origin.getDirectoryHandle(folder, { create: true });
}

export async function cachedRecording(key, type, space) {
  const directory = await audioDirectory(space);
  const file = await (await directory.getFileHandle(key)).getFile();
  return type ? file.slice(0, file.size, type) : file;
}

export async function removeRecording(key, space) {
  if (key) await (await audioDirectory(space)).removeEntry(key);
}

// Only the public download directory uses this collection and shares its write lock.
export async function collectRecordings(keep, space) {
  const directory = await audioDirectory(space);
  for await (const [key, handle] of directory.entries()) {
    if (handle.kind === "file" && /^[0-9a-f-]{36}$/.test(key) && !keep.has(key))
      await directory.removeEntry(key).catch(() => {});
  }
}

async function openWriter(handle) {
  if (handle.createWritable) {
    try { return { stream: await handle.createWritable() }; }
    catch (error) { if (error.name !== "NotSupportedError") throw error; }
  }
  const worker = new Worker(new URL("./recording-writer.js", import.meta.url));
  function call(method, value, transfers) {
    return new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => data.ok ? resolve() : reject(new DOMException(data.message, data.name));
      worker.onerror = () => reject(new Error("无法启动本机录音写入。"));
      worker.postMessage({ method, value }, transfers);
    });
  }
  try { await call("open", handle); }
  catch (error) { worker.terminate(); throw error; }
  return {
    stream: new WritableStream({
      write(bytes) {
        const chunk = bytes.slice();
        return call("write", chunk, [chunk.buffer]);
      },
      close: () => call("close"),
      abort: () => call("abort"),
    }),
    stop: () => worker.terminate(),
  };
}

export async function cacheRecording(variant, signal, { onProgress, space } = {}) {
  const directory = await audioDirectory(space);
  if (variant.bytes && navigator.storage.estimate) {
    const { quota, usage } = await navigator.storage.estimate();
    if (Number.isFinite(quota) && Number.isFinite(usage) && quota - usage < variant.bytes) {
      throw new DOMException("浏览器存储空间不足。", "QuotaExceededError");
    }
  }
  const response = await fetch(variant.url, { signal, credentials: "omit", redirect: "error" });
  const type = (response.headers.get("Content-Type") ?? "").split(";")[0].trim();
  if (response.status !== 200 || !response.body || !/^(audio\/|application\/octet-stream$)/i.test(type)) {
    await response.body?.cancel();
    throw new Error("服务器未返回可保存的完整音频。");
  }
  const expected = variant.bytes || (response.headers.get("Content-Encoding") ? 0 : Number(response.headers.get("Content-Length")));
  const hash = variant.sha256 ? createDigest() : undefined;
  const key = crypto.randomUUID();
  const handle = await directory.getFileHandle(key, { create: true });
  let bytes = 0;
  let writer;
  try {
    writer = await openWriter(handle);
    const guard = new TransformStream({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (expected > 0 && bytes > expected) throw new Error("下载的录音超过清单大小。");
        hash?.update(chunk);
        onProgress?.(bytes, expected);
        controller.enqueue(chunk);
      },
      flush() {
        if (!bytes || (expected > 0 && bytes !== expected)) throw new Error("录音下载不完整。");
        if (hash && hash.hex() !== variant.sha256) throw new Error("录音的 SHA-256 与清单不符。");
      },
    });
    await response.body.pipeThrough(guard).pipeTo(writer.stream, { signal });
    const file = await handle.getFile();
    const mime = variant.mime || type;
    return { key, type: mime, file: file.slice(0, file.size, mime) };
  } catch (error) {
    writer?.stop?.();
    if (!response.body.locked) await response.body.cancel().catch(() => {});
    await directory.removeEntry(key).catch(() => {});
    throw error;
  } finally { writer?.stop?.(); }
}
