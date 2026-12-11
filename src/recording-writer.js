let file;
let position = 0;

self.onmessage = async ({ data: { method, value } }) => {
  try {
    if (method === "open") {
      if (!value.createSyncAccessHandle) throw new Error("此浏览器无法将大录音写入本机。");
      file = await value.createSyncAccessHandle();
    } else if (method === "write") {
      let offset = 0;
      while (offset < value.byteLength) {
        const written = file.write(value.subarray(offset), { at: position });
        if (!written) throw new Error("无法继续写入录音。");
        offset += written;
        position += written;
      }
    } else {
      if (method === "close") file.flush();
      file.close();
      file = undefined;
    }
    self.postMessage({ ok: true });
  } catch (error) {
    file?.close();
    file = undefined;
    self.postMessage({ name: error.name, message: error.message });
  }
};
