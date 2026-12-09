function openStore(name, store, keyPath) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(store, keyPath ? { keyPath } : undefined);
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}

export function createSettingsStore(privateEdition) {
  const namespace = "vicefm:" + new URL("./", location.href).pathname;
  const storageKey = privateEdition ? "afterglow-settings" : namespace + ":settings";
  const database = privateEdition ? "afterglow-library" : namespace + ":library";
  let preferences;
  return {
    read() {
      try { return JSON.parse(localStorage.getItem(storageKey)); }
      catch { return null; }
    },
    save(settings) {
      try { localStorage.setItem(storageKey, JSON.stringify(settings)); }
      catch { /* Playback is independent of browser storage. */ }
    },
    open() { return openStore(database, "stations", "id"); },
    async transaction(db, mode, operation, name = "stations") {
      if (name === "preferences") {
        preferences ??= openStore(namespace + ":preferences", "preferences");
        db = await preferences;
      }
      if (!db) throw new Error("当前浏览器无法保存电台文件。");
      return new Promise((resolve, reject) => {
        const tx = db.transaction(name, mode);
        const request = operation(tx.objectStore(name));
        tx.oncomplete = () => resolve(request?.result);
        tx.onabort = () => reject(tx.error ?? request?.error ?? new Error("保存失败。"));
      });
    },
  };
}
