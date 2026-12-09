import { createDigest } from "./digest.mjs";

const prefix = "vicefm-recordings";

async function audioDirectory() {
  if (!navigator.storage?.getDirectory) throw new Error("此浏览器无法保存音频，可通过本地文件导入。");
  const origin = await navigator.storage.getDirectory();
  const folder = location.pathname === "/" ? prefix : prefix + "-" + encodeURIComponent(new URL("./", location.href).pathname);
  return origin.getDirectoryHandle(folder, { create: true });
}

export async function cachedRecording(key, type) {
  const directory = await audioDirectory();
  const file = await (await directory.getFileHandle(key)).getFile();
  return type ? file.slice(0, file.size, type) : file;
}

export async function removeRecording(key) {
  if (key) await (await audioDirectory()).removeEntry(key);
}

export async function cacheRecording(variant, signal) {
  const directory = await audioDirectory();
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
  try {
    const writer = await handle.createWritable();
    const guard = new TransformStream({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (expected > 0 && bytes > expected) throw new Error("下载的录音超过清单大小。");
        hash?.update(chunk);
        controller.enqueue(chunk);
      },
      flush() {
        if (!bytes || (expected > 0 && bytes !== expected)) throw new Error("录音下载不完整。");
        if (hash && hash.hex() !== variant.sha256) throw new Error("录音的 SHA-256 与清单不符。");
      },
    });
    await response.body.pipeThrough(guard).pipeTo(writer, { signal });
    const file = await handle.getFile();
    const mime = variant.mime || type;
    return { key, type: mime, file: file.slice(0, file.size, mime) };
  } catch (error) {
    await directory.removeEntry(key).catch(() => {});
    throw error;
  }
}
