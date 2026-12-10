import { stationArtwork } from "./artwork/catalog.mjs";
import { privateEdition } from "./profile.mjs";

const scenes = {
  night: ["vice-night.webp", "#271536", "vice-night-soft.webp"],
  coast: ["vice-coast.webp", "#44253f", "vice-coast-soft.webp"],
  road: ["twilight.webp", "#321838", "vice-road-soft.webp"],
};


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
  return file ? { file, key: file, color: fallback.color, poster: true } : fallback;
}

function drawImage(context, image, fit, anchor = .5, padding = 0) {
  const width = context.canvas.width - 2 * padding;
  const height = context.canvas.height - 2 * padding;
  const scale = fit(width / image.naturalWidth, height / image.naturalHeight);
  const w = image.naturalWidth * scale;
  const h = image.naturalHeight * scale;
  context.drawImage(image, padding + (width - w) * anchor, padding + (height - h) / 2, w, h);
}

function canvasFiltersWork() {
  const canvas = document.createElement("canvas");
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

function posterPainter() {
  if (canvasFiltersWork()) return (context, image, fit, blur) => {
    context.filter = "blur(" + blur + "px)";
    drawImage(context, image, fit);
  };

  const scratch = document.createElement("canvas");
  const raster = scratch.getContext("2d", { willReadFrequently: true });
  let first = new Float32Array(0);
  let second = new Float32Array(0);
  return (context, image, fit, blur) => {
    const { width, height } = context.canvas;
    const padding = blur * 3;
    scratch.width = width + 2 * padding;
    scratch.height = height + 2 * padding;
    drawImage(raster, image, fit, .5, padding);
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

function paintBackdrop(slot, root, paintPoster) {
  const { canvas, lyric, asset } = slot;
  const { art, image, soft } = asset;
  const width = Math.max(1, root.clientWidth);
  const height = Math.max(1, root.clientHeight);
  const scale = Math.min(1 / 3, 480 / Math.max(width, height));
  canvas.width = lyric.width = Math.max(1, Math.round(width * scale));
  canvas.height = lyric.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d");
  canvas.style.removeProperty("filter");
  lyric.style.removeProperty("filter");
  context.fillStyle = art.color;
  context.fillRect(0, 0, canvas.width, canvas.height);
  const compact = width < 670;
  if (art.poster) {
    // Use a small, pre-rendered blur. The full-resolution poster always fits inside the viewport.
    try {
      context.globalAlpha = .68;
      paintPoster(context, image, Math.max, 9);
      context.globalAlpha = 1;
      paintPoster(context, image, Math.min, 5);
    } catch (error) {
      if (error.name !== "SecurityError") throw error;
      // Private libraries can contain read-protected artwork from another origin.
      context.globalAlpha = .68;
      drawImage(context, image, Math.max);
      context.globalAlpha = 1;
      drawImage(context, image, Math.min);
      canvas.style.filter = lyric.style.filter = "blur(18px)";
    }
  } else if (image) drawImage(context, soft ?? image, Math.max, compact ? .63 : .64);

  const shade = lyric.getContext("2d");
  shade.drawImage(canvas, 0, 0);
  shade.globalCompositeOperation = "destination-in";
  shade.translate(canvas.width * (compact ? .32 : .21), canvas.height * (compact ? .75 : .67));
  shade.scale(canvas.width * (compact ? .73 : .39), canvas.height * (compact ? .24 : .31));
  const feather = shade.createRadialGradient(0, 0, 0, 0, 0, 1);
  feather.addColorStop(.08, "#000");
  feather.addColorStop(.42, "#000a");
  feather.addColorStop(.86, "transparent");
  shade.fillStyle = feather;
  shade.fillRect(-3, -5, 6, 10);
}

export function createArtView(root) {
  const paintPoster = posterPainter();
  const slots = [...root.querySelectorAll(".scene")].map(node => ({
    node, canvas: node.querySelector(".scene-soft"), lyric: node.querySelector(".scene-lyric"),
  }));
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const assets = new Map();
  let front = 0;
  let request;
  let nearby = [];
  let tuning = false;
  let holdBlur = false;
  let fade;

  function prune() {
    // Retain visible layers, the pending selection and at most two neighbors.
    const retained = new Set([request?.art.key, ...nearby.map(art => art.key),
      ...slots.map(slot => slot.asset?.art.key)]);
    for (const [file, asset] of assets) {
      if (retained.has(file)) continue;
      assets.delete(file);
      asset.image?.removeAttribute("src");
      asset.soft?.removeAttribute("src");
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
    slot.asset?.image?.remove();
    slot.asset = undefined;
    slot.node.style.opacity = "0";
  }

  function paint(slot, asset, above) {
    slot.asset = asset;
    slot.node.classList.toggle("is-poster", !!asset.art.poster);
    slot.node.style.zIndex = above ? "1" : "0";
    slot.node.style.opacity = above ? "0" : "1";
    if (asset.image) slot.node.insertBefore(asset.image, slot.lyric);
    paintBackdrop(slot, root, paintPoster);
  }

  function fadeOverlay(target) {
    if (fade?.target === target) return;
    const overlay = slots[1 - front];
    const current = Number(getComputedStyle(overlay.node).opacity);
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
    const current = slots[front];
    const overlay = slots[1 - front];
    setBlur();
    if (overlay.asset) {
      fadeOverlay(Number(overlay.asset.art.key === request.art.key));
      return;
    }
    if (current.asset?.art.key === request.art.key || !request.asset?.decoded) return;
    if (!current.asset) {
      paint(current, request.asset, false);
      setBlur();
      return;
    }
    // A fully opaque outgoing layer stays underneath the incoming image for the entire fade.
    paint(overlay, request.asset, true);
    fadeOverlay(1);
  }

  function select(station, isTuning, neighbors) {
    const art = stationScene(station);
    if (!request || request.station !== station) request = { station, art };
    if (tuning && !isTuning) holdBlur = slots[front].asset?.art.key !== request.art.key;
    tuning = isTuning;
    nearby = neighbors.map(stationScene);
    prune();
    const selected = request;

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
          watch();
          reconcile();
        });
      }
    }

    watch();
    reconcile();
    for (const neighbor of nearby) preload(neighbor);
  }

  let resizeFrame;
  window.addEventListener("resize", () => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      for (const slot of slots) if (slot.asset) paintBackdrop(slot, root, paintPoster);
    });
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

export function createMeter(radio, container) {
  const bars = [...container.children];
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const bins = new Uint8Array(128);
  const rest = bars.map(bar => Number(getComputedStyle(bar).getPropertyValue("--meter-rest")));
  const values = [...rest];
  let playing = false;
  let frame = 0;
  let lastFrame = 0;

  function reset() {
    cancelAnimationFrame(frame);
    frame = 0;
    lastFrame = 0;
    for (let index = 0; index < bars.length; index += 1) {
      values[index] = rest[index];
      bars[index].style.removeProperty("transform");
    }
  }

  function render(now) {
    frame = 0;
    if (motion.matches) return;
    const elapsed = now - lastFrame;
    if (elapsed < 24) {
      frame = requestAnimationFrame(render);
      return;
    }
    lastFrame = now;
    const { analyser } = radio;
    if (playing && analyser) analyser.getByteFrequencyData(bins);
    else bins.fill(0);
    let moving = playing;
    for (let index = 0; index < bars.length; index += 1) {
      const first = Math.max(1, Math.floor(1.48 ** index));
      const last = Math.min(bins.length, Math.max(first + 1, Math.floor(1.48 ** (index + 1))));
      let total = 0;
      for (let bin = first; bin < last; bin += 1) total += bins[bin];
      const energy = Math.pow(Math.max(0, total / (last - first) - 6) / 249, 1.24);
      const drive = .83 * (first <= 3 ? 1.45 : 1.35) * energy;
      // Compress peaks softly to preserve headroom without flattening the beat.
      const ceiling = .94 - rest[index];
      const knee = .65 * ceiling;
      const lift = drive <= knee ? drive
        : ceiling - (ceiling - knee) * Math.exp(-(drive - knee) / (ceiling - knee));
      const target = rest[index] + lift;
      const time = target > values[index] ? 52 : 135;
      values[index] += (target - values[index]) * (1 - Math.exp(-Math.min(elapsed, 80) / time));
      if (Math.abs(values[index] - rest[index]) > .002) moving = true;
      bars[index].style.transform = "scaleY(" + values[index].toFixed(3) + ")";
    }
    if (moving) frame = requestAnimationFrame(render);
    else reset();
  }

  function update(isPlaying) {
    if (playing === isPlaying) return;
    playing = isPlaying;
    container.classList.toggle("is-playing", playing);
    if (!motion.matches) frame ||= requestAnimationFrame(render);
  }

  motion.addEventListener("change", () => {
    reset();
    if (playing && !motion.matches) frame = requestAnimationFrame(render);
  });
  return { update };
}
