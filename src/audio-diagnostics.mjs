function mediaState(media, predicate, events, timeout = 7000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error("读取超时")), timeout);
    function finish(error) {
      clearTimeout(timer);
      media.removeEventListener("error", onError);
      for (const event of events) media.removeEventListener(event, check);
      if (error) reject(error);
      else resolve();
    }
    function onError() { finish(new Error("此设备未能解码或读取该文件")); }
    function check() {
      if (media.error) onError();
      else if (predicate()) finish();
    }
    media.addEventListener("error", onError);
    for (const event of events) media.addEventListener(event, check);
    check();
  });
}

async function verify(variant) {
  const media = document.createElement("audio");
  const url = variant.blob ? URL.createObjectURL(variant.blob) : undefined;
  media.crossOrigin = "anonymous";
  media.preload = "auto";
  media.muted = true;
  const name = variant.codec?.toUpperCase() ?? "当前格式";
  try {
    if (variant.query && !media.canPlayType(variant.query)) return name + "：浏览器未声明支持";
    media.src = url ?? variant.url;
    await mediaState(media, () => media.readyState >= 1, ["loadedmetadata"]);
    if (!Number.isFinite(media.duration) || media.duration <= .3) throw new Error("没有可定位的录音时长");
    for (const fraction of [.68, .24]) {
      const point = media.duration * fraction;
      media.currentTime = point;
      await mediaState(media, () => !media.seeking && media.readyState >= 2 && Math.abs(media.currentTime - point) < .12,
        ["seeked", "loadeddata", "canplay"]);
    }
    const start = media.currentTime;
    const advancing = mediaState(media, () => media.currentTime > start + .08, ["timeupdate", "playing"]);
    try { await Promise.all([media.play(), advancing]); }
    catch (error) {
      if (error.name === "NotAllowedError") return name + "：定位通过，浏览器阻止静音播放测试";
      throw error;
    }
    return name + "：解码、两次定位和播放通过";
  } catch (error) {
    return name + "：" + error.message;
  } finally {
    media.pause();
    media.removeAttribute("src");
    media.load();
    if (url) URL.revokeObjectURL(url);
  }
}

export async function diagnoseAudio(station, report) {
  const results = [];
  for (const variant of station.variants ?? [station]) {
    results.push(await verify(variant));
    report([station.name, ...results].join(" · "));
  }
}
