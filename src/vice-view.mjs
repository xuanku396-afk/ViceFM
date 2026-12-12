import { stationArtwork } from "./artwork/catalog.mjs";
import { privateEdition } from "./profile.mjs";

const scenes = {
  night: ["vice-night.webp", "#271536", "vice-night-soft.webp"],
  coast: ["vice-coast.webp", "#44253f", "vice-coast-soft.webp"],
  road: ["twilight.webp", "#321838", "vice-road-soft.webp"],
};


// Image-space focal points picked on the original artwork for the mobile cover crop.
const posterFocus = {
  __proto__: null,
  "flash-fm": [.58, .55],
  "cocoteo-fm": [.57, .55],
  "dirty-south-classics": [.60, .57],
  "back-country-radio": [.64, .57],
  "afrobank-fm": [.64, .46],
  "the-chamber-106-6": [.51, .56],
  "vice-city-fm": [.62, .53],
  "v-rock": [.66, .53],
  "emotion-98-3": [.67, .57],
  "vcrr": [.72, .54],
  "honey-fm": [.61, .61],
  "stockyard-fm": [.65, .52],
  "worldwide-fm": [.76, .51],
  "circoloco-records-radio": [.59, .58],
  "kaleidoscope-fm": [.25, .56],
  "radio-la-ola": [.32, .56],
  "radio-on-u": [.70, .52],
  "gloriana-blues-radio": [.46, .57],
  "leonida-jazz-radio": [.32, .55],
  "symphony-fm": [.76, .52],
  "the-vault-radio": [.66, .59],
  "the-wipe": [.42, .52],
  "the-sniper-of-la-perle": [.58, .54],
  "wktt": [.48, .47],
  "drunk-kings": [.57, .59],
  "final-act": [.27, .55],
  "fuck-marry-murder": [.51, .53],
  "the-safe-trap": [.68, .37],
  "vice-city-true-stories": [.67, .52],
};

const centerFocus = [.5, .5];

function coverPosition(image, width, height, [x, y]) {
  const imageWidth = image.naturalWidth ?? image.width;
  const imageHeight = image.naturalHeight ?? image.height;
  const scale = Math.max(width / imageWidth, height / imageHeight);
  function align(point, size, frame) {
    const overflow = size - frame;
    return overflow > 0 ? Math.max(0, Math.min(1, (point * size - frame / 2) / overflow)) : .5;
  }
  // In wide crops keep the original title area along the top of the poster.
  const vertical = width > height ? Math.min(y, .44) : y;
  return [align(x, scale * imageWidth, width), align(vertical, scale * imageHeight, height)];
}

export function stationGenre(station) {
  return station.genre;
}

export function stationFace(station) {
  const face = document.createElement("span");
  face.className = "station-face";
  face.setAttribute("aria-hidden", "true");
  if (station.logo) {
    const image = document.createElement("img");
    image.alt = "";
    image.decoding = "async";
    if (!privateEdition) {
      image.crossOrigin = "anonymous";
      image.loading = "lazy";
    }
    image.addEventListener("load", async () => {
      if (station.packLogo && (image.naturalWidth !== 256 || image.naturalHeight !== 256)) {
        image.dispatchEvent(new Event("error"));
        return;
      }
      const button = face.closest(".station");
      if (!button) return;
      try {
        await image.decode?.();
        if (face.contains(image)) button.classList.add("has-ready-picture");
      } catch { /* Leave the selection stroke hidden if the icon cannot be decoded. */ }
    }, { once: true });
    image.addEventListener("error", () => {
      image.remove();
      face.classList.add("is-unbranded");
      const button = face.closest(".station");
      button?.classList.remove("has-ready-picture");
      button?.classList.add("has-no-picture");
      if (face.parentElement?.classList.contains("now-mark")) face.parentElement.hidden = true;
    }, { once: true });
    image.src = station.logo;
    face.append(image);
  } else face.classList.add("is-unbranded");
  return face;
}

function defaultScene(station) {
  const [file, color, soft] = scenes[station.scene] ?? scenes.night;
  if (station.backdrop?.file) {
    return { ...station.backdrop, key: station.backdrop.file, color };
  }
  return privateEdition ? { file, soft, key: file, color } : { key: color, color };
}

function stationScene(station) {
  const fallback = defaultScene(station);
  const file = station.poster ?? stationArtwork[station.catalogId];
  return file ? { file, key: file, color: fallback.color, poster: true,
    focus: posterFocus[station.catalogId] ?? centerFocus } : fallback;
}

function drawImage(context, image, fit, anchor = .5, padding = 0, vertical = .5) {
  const width = context.canvas.width - 2 * padding;
  const height = context.canvas.height - 2 * padding;
  const imageWidth = image.naturalWidth ?? image.width;
  const imageHeight = image.naturalHeight ?? image.height;
  const scale = fit(width / imageWidth, height / imageHeight);
  const w = imageWidth * scale;
  const h = imageHeight * scale;
  context.drawImage(image, padding + (width - w) * anchor, padding + (height - h) * vertical, w, h);
}

function rasterCanvas() {
  return typeof document === "undefined" ? new OffscreenCanvas(1, 1) : document.createElement("canvas");
}

function canvasFiltersWork() {
  const canvas = rasterCanvas();
  canvas.width = canvas.height = 9;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context || !("filter" in context)) return false;
  context.filter = "blur(2px)";
  context.fillRect(4, 4, 1, 1);
  return context.getImageData(5, 4, 1, 1).data[3] > 0;
}

function boxBlur(source, destination, width, height, radius, horizontal) {
  const lineCount = horizontal ? height : width;
  const length = horizontal ? width : height;
  const lineStep = horizontal ? width * 4 : 4;
  const pixelStep = horizontal ? 4 : width * 4;
  const divisor = 2 * radius + 1;
  for (let line = 0; line < lineCount; line += 1) {
    for (let channel = 0; channel < 4; channel += 1) {
      const start = line * lineStep + channel;
      let sum = 0;
      for (let x = 0; x <= radius && x < length; x += 1) sum += source[start + x * pixelStep];
      for (let x = 0; x < length; x += 1) {
        const index = start + x * pixelStep;
        destination[index] = sum / divisor;
        if (x + radius + 1 < length) sum += source[index + (radius + 1) * pixelStep];
        if (x >= radius) sum -= source[index - radius * pixelStep];
      }
    }
  }
}

function posterPainter(native) {
  if (native) return (context, image, fit, blur, [x, y] = centerFocus) => {
    context.filter = "blur(" + blur + "px)";
    drawImage(context, image, fit, x, 0, y);
  };

  const scratch = rasterCanvas();
  const raster = scratch.getContext("2d", { willReadFrequently: true });
  let first = new Float32Array(0);
  let second = new Float32Array(0);
  return (context, image, fit, blur, [x, y] = centerFocus) => {
    const { width, height } = context.canvas;
    const padding = blur * 3;
    scratch.width = width + 2 * padding;
    scratch.height = height + 2 * padding;
    drawImage(raster, image, fit, x, padding, y);
    const pixels = raster.getImageData(0, 0, scratch.width, scratch.height);
    const { data } = pixels;
    if (first.length < data.length) {
      first = new Float32Array(data.length);
      second = new Float32Array(data.length);
    }
    // Three box passes approximate the native Gaussian. Premultiplied alpha
    // keeps the feathered edges of the contained poster free of dark halos.
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3] / 255;
      first[i] = data[i] * alpha;
      first[i + 1] = data[i + 1] * alpha;
      first[i + 2] = data[i + 2] * alpha;
      first[i + 3] = data[i + 3];
    }
    for (const radius of [blur - 1, blur, blur]) {
      boxBlur(first, second, pixels.width, pixels.height, radius, true);
      boxBlur(second, first, pixels.width, pixels.height, radius, false);
    }
    for (let i = 0; i < data.length; i += 4) {
      const alpha = first[i + 3];
      const unpremultiply = alpha > 0 ? 255 / alpha : 0;
      data[i] = first[i] * unpremultiply;
      data[i + 1] = first[i + 1] * unpremultiply;
      data[i + 2] = first[i + 2] * unpremultiply;
      data[i + 3] = alpha;
    }
    raster.putImageData(pixels, 0, 0);
    context.drawImage(scratch, padding, padding, width, height, 0, 0, width, height);
  };
}

function paintBackdrop(slot, width, height, compact, paintPoster, mobile) {
  const { canvas, lyric, asset } = slot;
  const { art, image, soft } = asset;
  canvas.width = lyric.width = width;
  canvas.height = lyric.height = height;
  const context = canvas.getContext("2d");
  canvas.style?.removeProperty("filter");
  lyric.style?.removeProperty("filter");
  context.fillStyle = art.color;
  context.fillRect(0, 0, canvas.width, canvas.height);
  if (art.poster) {
    const alignment = mobile ? coverPosition(image, width, height, art.focus) : centerFocus;
    const fit = mobile ? Math.max : Math.min;
    try {
      context.globalAlpha = .68;
      paintPoster(context, image, Math.max, 9, alignment);
      context.globalAlpha = 1;
      paintPoster(context, image, fit, 5, alignment);
    } catch (error) {
      if (error.name !== "SecurityError" || !canvas.style) throw error;
      // Private libraries can contain read-protected artwork from another origin.
      context.globalAlpha = .68;
      drawImage(context, image, Math.max, alignment[0], 0, alignment[1]);
      context.globalAlpha = 1;
      drawImage(context, image, fit, alignment[0], 0, alignment[1]);
      canvas.style.filter = lyric.style.filter = "blur(18px)";
    }
  } else if (image) drawImage(context, soft ?? image, Math.max, compact ? .63 : .64);

  const shade = lyric.getContext("2d");
  shade.drawImage(canvas, 0, 0);
  shade.globalCompositeOperation = "destination-in";
  shade.translate(canvas.width * (compact ? .32 : .23), canvas.height * (compact ? .66 : .63));
  shade.scale(canvas.width * (compact ? .73 : .45), canvas.height * (compact ? .27 : .35));
  const feather = shade.createRadialGradient(0, 0, 0, 0, 0, 1);
  feather.addColorStop(.08, "#000");
  feather.addColorStop(.42, "#000a");
  feather.addColorStop(.86, "transparent");
  shade.fillStyle = feather;
  shade.fillRect(-3, -5, 6, 10);
}

// The mobile renderer uses the same blur algorithm in its dedicated worker.
if (typeof WorkerGlobalScope !== "undefined" && self instanceof WorkerGlobalScope) {
  let painter;
  let nativeCanvas;
  let decoded;
  self.addEventListener("message", async ({ data: { url, art, grid, native } }) => {
    try {
      nativeCanvas ??= canvasFiltersWork();
      if (native && !nativeCanvas) throw new Error("Native canvas filter unavailable");
      painter ??= posterPainter(native);
      // Read compressed bytes from the HTTP cache rather than synchronously
      // snapshotting an HTMLImageElement on the input thread.
      if (decoded?.url !== url) {
        const response = await fetch(url);
        if (!response.ok) throw new Error("Poster fetch failed");
        const image = await createImageBitmap(await response.blob());
        decoded?.image.close();
        decoded = { url, image };
      }
      const canvas = rasterCanvas();
      const lyric = rasterCanvas();
      paintBackdrop({ canvas, lyric, asset: { art, image: decoded.image } },
        grid.columns, grid.rows, grid.compact, painter, true);
      const soft = canvas.transferToImageBitmap();
      const shade = lyric.transferToImageBitmap();
      self.postMessage({ soft, shade }, [soft, shade]);
    } catch {
      self.postMessage({ failed: true });
    }
  });
}

export function createArtView(root) {
  const nativeFilter = canvasFiltersWork();
  const paintPoster = posterPainter(nativeFilter);
  const slots = [...root.querySelectorAll(".scene")].map(node => ({ node }));
  const templates = [".scene-soft", ".scene-lyric"].map(selector => root.querySelector(selector).cloneNode(false));
  for (const node of root.querySelectorAll(".scene-soft, .scene-lyric")) node.remove();
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const mobile = matchMedia("(hover: none) and (pointer: coarse)");
  const assets = new Map();
  let front = 0;
  let request;
  let nearby = [];
  let tuning = false;
  let holdBlur = false;
  let firstPainted = false;
  let fade;
  let previousBackdrop;
  let width, height;
  let rasterWorker;
  let rasterWork;
  let useWorker = typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined" &&
    typeof createImageBitmap === "function";

  // A missing src can leave a detached image registered with Chromium's viewport
  // matcher. Let finished images be collected and cancel pending loads with a valid image.
  const emptyImage = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  function prune() {
    // Retain visible layers, the pending selection and at most two neighbors.
    const retained = new Set([request?.art.key, ...nearby.map(art => art.key),
      ...slots.map(slot => slot.asset?.art.key)]);
    for (const [file, asset] of assets) {
      if (retained.has(file)) {
        if (asset !== previousBackdrop && asset !== request?.asset && !slots.some(slot => slot.asset === asset)) {
          asset.backdrop = undefined;
        }
        continue;
      }
      assets.delete(file);
      if (previousBackdrop === asset) previousBackdrop = undefined;
      for (const image of [asset.image, asset.soft]) {
        if (image && !image.complete) image.src = emptyImage;
      }
    }
  }

  function preload(art) {
    if (assets.has(art.key)) return assets.get(art.key);
    const image = art.file ? new Image() : undefined;
    const soft = art.soft ? new Image() : undefined;
    if (image) {
      image.className = "scene-image";
      image.alt = "";
      image.decoding = "async";
      if (!privateEdition) image.crossOrigin = "anonymous";
      image.src = art.file;
    }
    if (soft) {
      if (!privateEdition) soft.crossOrigin = "anonymous";
      soft.src = art.soft;
    }
    const asset = { art, image, soft };
    assets.set(art.key, asset);
    asset.ready = Promise.all([image?.decode(), soft?.decode().catch(() => undefined)]).then(() => {
      if (!soft?.naturalWidth) asset.soft = undefined;
      asset.decoded = true;
    }).catch(error => {
      if (assets.get(art.key) === asset) assets.delete(art.key);
      throw error;
    });
    asset.ready.catch(() => {});
    return asset;
  }

  function setBlur() {
    if (!tuning && slots[front].asset?.art.key === request?.art.key) holdBlur = false;
    root.classList.toggle("is-art-tuning", tuning || holdBlur);
  }

  function clear(slot) {
    if (slot.asset) {
      previousBackdrop = slot.asset;
      slot.asset.image?.remove();
      slot.asset.backdrop?.canvas.remove();
      slot.asset.backdrop?.lyric.remove();
    }
    slot.asset = undefined;
    slot.node.style.opacity = "0";
  }

  function finishRaster(result = {}) {
    const { soft, shade, failed } = result;
    const job = rasterWork;
    rasterWork = undefined;
    if (job && assets.get(job.asset.art.key) === job.asset && job.asset.backdrop === job.backdrop &&
        job.backdrop.target === job.grid.key) {
      if (failed) job.asset.rasterFallback = true;
      if (soft) {
        const { backdrop, grid } = job;
        for (const [canvas, bitmap] of [[backdrop.canvas, soft], [backdrop.lyric, shade]]) {
          canvas.width = grid.columns;
          canvas.height = grid.rows;
          canvas.getContext("2d").drawImage(bitmap, 0, 0);
        }
        backdrop.raster = grid.key;
      }
    }
    soft?.close();
    shade?.close();
    if (!document.hidden) {
      if (request) reconcile();
      if (width !== undefined) {
        for (const slot of slots) if (slot.asset) backdropFor(slot.asset, width, height);
      }
    }
  }

  function queueRaster(asset, backdrop, grid) {
    if (rasterWork) return;
    try {
      if (!rasterWorker) {
        const worker = rasterWorker = new Worker(import.meta.url, { type: "module" });
        worker.onmessage = ({ data }) => {
          if (rasterWorker === worker) finishRaster(data);
          else {
            data.soft?.close();
            data.shade?.close();
          }
        };
        worker.onerror = () => {
          if (rasterWorker !== worker) return;
          useWorker = false;
          worker.terminate();
          rasterWorker = undefined;
          finishRaster({ failed: true });
        };
      }
    } catch {
      useWorker = false;
      return;
    }
    rasterWork = { asset, backdrop, grid };
    const url = new URL(asset.art.file, document.baseURI).href;
    try {
      rasterWorker.postMessage({ url, art: asset.art, grid, native: nativeFilter });
    } catch {
      asset.rasterFallback = true;
      rasterWork = undefined;
    }
  }

  function backdropFor(asset, width, height) {
    const backdrop = asset.backdrop ??= {
      canvas: templates[0].cloneNode(false), lyric: templates[1].cloneNode(false),
    };
    const compact = width < 670;
    const cover = mobile.matches && asset.art.poster;
    const scale = Math.min(1 / 3, 480 / Math.max(width, height));
    const columns = Math.max(1, Math.round(width * scale));
    const rows = Math.max(1, Math.round(height * scale));
    const key = columns + ":" + rows + ":" + compact + ":" + cover;
    backdrop.target = key;
    if (backdrop.raster !== key) {
      if (cover && firstPainted && !asset.rasterFallback && useWorker) {
        queueRaster(asset, backdrop, { key, columns, rows, compact });
      }
      if (!cover || !firstPainted || asset.rasterFallback || !useWorker) {
        paintBackdrop({ ...backdrop, asset }, columns, rows, compact, paintPoster, cover);
        backdrop.raster = key;
      }
    }
    if (cover && (backdrop.viewWidth !== width || backdrop.viewHeight !== height || !backdrop.cover)) {
      const [x, y] = coverPosition(asset.image, width, height, asset.art.focus);
      asset.image.style.setProperty("--poster-x", x * 100 + "%");
      asset.image.style.setProperty("--poster-y", y * 100 + "%");
    } else if (asset.art.poster && !cover &&
        (backdrop.viewWidth !== width || backdrop.viewHeight !== height || backdrop.cover)) {
      // Blend the poster's printed masthead and letterbox edges into its own
      // soft layer. The foreground image still uses its full, contained frame.
      const { naturalWidth, naturalHeight, style } = asset.image;
      const scale = Math.min(width / naturalWidth, height / naturalHeight);
      const margin = Math.max(0, (width - naturalWidth * scale) / 2);
      style.setProperty("--print-height", naturalHeight * scale + "px");
      style.setProperty("--side-inset", margin + "px");
      style.setProperty("--side-fade", Math.min(margin, naturalWidth * scale * .045) + "px");
    }
    backdrop.viewWidth = width;
    backdrop.viewHeight = height;
    backdrop.cover = cover;
    return backdrop;
  }

  function paint(slot, asset, backdrop, above) {
    slot.asset = asset;
    slot.node.classList.toggle("is-poster", !!asset.art.poster);
    slot.node.style.zIndex = above ? "1" : "0";
    slot.node.style.opacity = above ? "0" : "1";
    slot.node.append(backdrop.canvas);
    if (asset.image) slot.node.append(asset.image);
    slot.node.append(backdrop.lyric);
  }

  function fadeOverlay(target) {
    if (fade?.target === target) return;
    const overlay = slots[1 - front];
    const current = Number(fade ? getComputedStyle(overlay.node).opacity : overlay.node.style.opacity);
    fade?.animation.cancel();
    fade = undefined;
    overlay.node.style.opacity = String(target);
    function finish() {
      if (target) {
        clear(slots[front]);
        front = 1 - front;
        overlay.node.style.zIndex = "0";
      } else clear(overlay);
      prune();
      reconcile();
    }
    const distance = Math.abs(target - current);
    if (motion.matches || distance < .001) {
      finish();
      return;
    }
    const animation = overlay.node.animate([{ opacity: current }, { opacity: target }],
      { duration: 220 * distance, easing: "cubic-bezier(.25,.55,.35,1)" });
    animation.startTime = document.timeline.currentTime;
    fade = { animation, target };
    animation.onfinish = () => {
      if (fade?.animation !== animation) return;
      fade = undefined;
      finish();
    };
  }

  function reconcile() {
    if (document.hidden) return;
    const current = slots[front];
    const overlay = slots[1 - front];
    setBlur();
    if (overlay.asset) {
      fadeOverlay(Number(overlay.asset.art.key === request.art.key));
      return;
    }
    if (current.asset?.art.key === request.art.key || !request.asset?.decoded) return;
    if (width === undefined) readSize();
    const backdrop = backdropFor(request.asset, width, height);
    if (backdrop.raster !== backdrop.target) return;
    if (!current.asset) {
      paint(current, request.asset, backdrop, false);
      setBlur();
      // Leave the connection to the first poster until the browser can show it.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        firstPainted = true;
        if (!document.hidden) warmNeighbors();
      }));
      return;
    }
    // A fully opaque outgoing layer stays underneath the incoming image for the entire fade.
    paint(overlay, request.asset, backdrop, true);
    fadeOverlay(1);
  }

  function select(station, isTuning, neighbors) {
    const art = stationScene(station);
    if (!request || request.station !== station) request = { station, art };
    if (tuning && !isTuning) holdBlur = slots[front].asset?.art.key !== request.art.key;
    tuning = isTuning;
    nearby = neighbors.map(stationScene);
    prune();
    if (!document.hidden) prepareArtwork();
  }

  function prepareArtwork() {
    const selected = request;
    const { station } = selected;

    function watch() {
      const current = slots[front].asset;
      const overlay = slots[1 - front].asset;
      if (selected === request && !selected.asset) {
        selected.asset = [current, overlay].find(asset => asset?.art.key === selected.art.key)
          ?? preload(selected.art);
        selected.asset.ready.then(() => {
          if (selected === request) reconcile();
        }, () => {
          if (selected !== request) return;
          const fallback = defaultScene(station);
          if (selected.art.key === fallback.key) {
            holdBlur = false;
            root.classList.toggle("is-art-tuning", tuning);
            return;
          }
          selected.art = fallback;
          selected.asset = undefined;
          if (!document.hidden) {
            watch();
            reconcile();
          }
        });
      }
    }

    watch();
    reconcile();
    if (firstPainted) warmNeighbors();
  }

  function warmNeighbors() {
    for (const neighbor of nearby) preload(neighbor);
  }

  let resizeFrame;
  function readSize() {
    width = Math.max(1, root.clientWidth);
    height = Math.max(1, root.clientHeight);
  }
  function repaint() {
    if (document.hidden) return;
    readSize();
    for (const slot of slots) if (slot.asset) backdropFor(slot.asset, width, height);
  }
  function resize() {
    width = undefined;
    if (!document.hidden && !resizeFrame) {
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        repaint();
      });
    }
  }
  window.addEventListener("resize", resize);
  if (typeof ResizeObserver !== "undefined") {
    const sizeObserver = new ResizeObserver(() => { if (mobile.matches) resize(); });
    sizeObserver.observe(root);
  }
  mobile.addEventListener("change", resize);
  function releaseRasterWorker() {
    rasterWorker?.terminate();
    rasterWorker = undefined;
    rasterWork = undefined;
  }
  function resumeArtwork() {
    if (document.hidden) return;
    repaint();
    if (request) prepareArtwork();
  }
  window.addEventListener("pagehide", releaseRasterWorker);
  window.addEventListener("pageshow", event => {
    if (event.persisted) resumeArtwork();
  });
  document.addEventListener("visibilitychange", () => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = 0;
    if (document.hidden) releaseRasterWorker();
    else resumeArtwork();
  });
  return { select };
}

const captionPunctuation = /(?<=\p{L})['’](?=\p{L})|(?<=[\p{L}\p{N}])[-‐‑](?=[\p{L}\p{N}])|(?<=\p{N})[.．٫](?=\p{N})|(?<=\p{N})[%‰]|(\p{P})/gu;
const emptyCaption = /^(?:[纯純]音[乐樂](?:\s*[请請]?欣[赏賞])?|[无無]歌[词詞]|[静靜](?:默|音)|instrumental(?: music)?|music only|no lyrics|[♪♫♬♩🎵🎶\s]+)$/iu;
const instrumentalDirection = /^\s*[\[（(【]\s*(?:instrumental\b.*|music|silence|伴奏|器[乐樂]|[静靜][默音])\s*[\]）)】]\s*$/iu;

export function formatCaption(value = "") {
  return value.split(/\r?\n/).filter(line => !instrumentalDirection.test(line)).map(line =>
    line.replace(captionPunctuation, (match, punctuation) => punctuation ? " " : match)
      .replace(/\s+/g, " ").trim()
  ).filter(line => line && !emptyCaption.test(line)).join("\n");
}

function meterBands(analyser, count) {
  const hzPerBin = analyser.context.sampleRate / analyser.fftSize;
  const high = Math.min(12500, analyser.context.sampleRate / 2);
  const edge = index => 42 * (high / 42) ** (index / count) / hzPerBin;
  return Array.from({ length: count }, (_, index) => {
    const low = edge(index);
    const high = edge(index + 1);
    const first = Math.floor(low + .5);
    const last = Math.min(analyser.frequencyBinCount - 1, Math.ceil(high - .5));
    // Share edge bins in proportion to their overlap with each logarithmic band.
    const weights = Array.from({ length: last - first + 1 }, (_, i) =>
      Math.min(high, first + i + .5) - Math.max(low, first + i - .5));
    return { first, weights, width: weights.reduce((sum, weight) => sum + weight, 0) };
  });
}

export function createMeter(radio, container) {
  const bars = [...container.children];
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const rest = Number(getComputedStyle(bars[0]).getPropertyValue("--meter-rest"));
  const envelopes = new Float32Array(bars.length);
  const energy = new Float32Array(bars.length);
  const drawn = new Float32Array(bars.length);
  const amplitudes = new Float32Array(256);
  const powers = new Float64Array(256);
  let source;
  let bins, bands;
  let reference = 0;
  let playing = false;
  let frame = 0;
  let lastFrame = 0;

  function reset() {
    cancelAnimationFrame(frame);
    frame = lastFrame = reference = 0;
    envelopes.fill(0);
    drawn.fill(0);
    for (const bar of bars) bar.style.removeProperty("transform");
  }

  function readSpectrum(analyser) {
    if (analyser !== source) {
      source = analyser;
      bins = new Uint8Array(analyser.frequencyBinCount);
      bands = meterBands(analyser, bars.length);
      const { minDecibels, maxDecibels } = analyser;
      for (let bin = 1; bin < amplitudes.length; bin += 1) {
        const db = minDecibels + bin / 255 * (maxDecibels - minDecibels);
        amplitudes[bin] = db < -81 ? 0 : 10 ** (db / 20);
        powers[bin] = amplitudes[bin] * amplitudes[bin];
      }
    }
    analyser.getByteFrequencyData(bins);
    let peak = 0;
    for (let index = 0; index < bars.length; index += 1) {
      const { first, weights, width } = bands[index];
      let power = 0;
      let localPeak = 0;
      for (let bin = 0; bin < weights.length; bin += 1) {
        const reading = bins[first + bin];
        const value = amplitudes[reading];
        power += powers[reading] * weights[bin];
        localPeak = Math.max(localPeak, value);
      }
      energy[index] = .65 * Math.sqrt(power / width) + .35 * localPeak;
      peak = Math.max(peak, energy[index]);
    }
    return peak;
  }

  function render(now) {
    frame = 0;
    if (document.hidden) return;
    if (motion.matches) {
      reset();
      return;
    }
    const elapsed = lastFrame ? Math.min(now - lastFrame, 64) : 16.7;
    lastFrame = now;
    const { analyser } = radio;
    const peak = playing && analyser ? readSpectrum(analyser) : 0;
    reference += (peak - reference) * (1 - Math.exp(-elapsed / (peak > reference ? 240 : 1250)));
    const gain = 1 / Math.max(.0025, reference);
    const bassAttack = 1 - Math.exp(-elapsed / 33);
    const attack = 1 - Math.exp(-elapsed / 43);
    const release = 1 - Math.exp(-elapsed / 150);
    let moving = playing;
    for (let index = 0; index < bars.length; index += 1) {
      const drive = peak ? energy[index] * gain : 0;
      const target = 1 - Math.exp(-1.4 * drive ** .74);
      const envelope = envelopes[index];
      const response = target > envelope ? (index < 3 ? bassAttack : attack) : release;
      const lift = envelopes[index] = envelope + (target - envelope) * response;
      if (lift > .003) moving = true;
      if (Math.abs(lift - drawn[index]) >= .003) {
        drawn[index] = lift;
        // Leave a little headroom beside the station name at peak level.
        bars[index].style.transform = "scaleY(" + (rest + (.94 - rest) * lift).toFixed(3) + ")";
      }
    }
    if (moving) frame = requestAnimationFrame(render);
    else reset();
  }

  function update(isPlaying) {
    if (playing === isPlaying) return;
    playing = isPlaying;
    container.classList.toggle("is-playing", playing);
    if (!motion.matches && !document.hidden) frame ||= requestAnimationFrame(render);
  }

  motion.addEventListener("change", () => {
    reset();
    if (playing && !motion.matches && !document.hidden) frame = requestAnimationFrame(render);
  });
  document.addEventListener("visibilitychange", () => {
    cancelAnimationFrame(frame);
    frame = lastFrame = 0;
    if (document.hidden || motion.matches) return;
    if (playing) frame = requestAnimationFrame(render);
    else reset();
  });
  return { update };
}
