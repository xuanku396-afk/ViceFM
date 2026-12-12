import { createIndexedOpusSource, indexedRecording } from "./indexed-opus.mjs";

const fadeSeconds = .075;
const poolSize = 4;
const tuneTimeout = 15000;
const playbackOf = slot => slot.indexed ?? slot.media;

// The clock lives in the app. Only the on-air recording and a few nearby
// positions get media elements. A staged element seeks while paused.
export function createRadio({ position, onChange, onFailure, preload = "auto" }) {
  let bus;
  let volume = 1;
  let context;
  let analyser;
  let requested;
  let onAir;
  let deadline;
  const limitedWarmup = preload === "metadata";
  const warmFailures = new Map();

  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  let previousSessionType;

  function updateAudioSession(playing) {
    if (!ios) return;
    try {
      const session = navigator.audioSession;
      if (typeof session?.type !== "string") return;
      if (playing && session.type !== "playback") {
        const previous = session.type;
        session.type = "playback";
        previousSessionType ??= previous;
      } else if (!playing && previousSessionType !== undefined) {
        if (session.type === "playback") session.type = previousSessionType;
        previousSessionType = undefined;
      }
    } catch {
      // Playback can continue when the browser restricts the optional API.
    }
  }

  if (ios) {
    const restoreAudioSession = () => {
      if (!document.hidden && requested) updateAudioSession(true);
    };
    document.addEventListener("visibilitychange", restoreAudioSession);
    window.addEventListener("pageshow", restoreAudioSession);
  }

  const slots = Array.from({ length: poolSize }, () => {
    const media = document.createElement("audio");
    media.loop = true;
    media.preload = "none";
    media.crossOrigin = "anonymous";
    const slot = { media, target: 0, level: 0 };
    media.volume = 0;
    for (const name of ["loadedmetadata", "loadeddata", "canplay", "playing", "seeked", "timeupdate", "waiting", "error"]) {
      media.addEventListener(name, () => {
        if (!slot.id || slot.indexed) return;
        if (media.error && unavailable(slot)) return;
        if (name === "canplay" && warmFailures.get(slot.id)?.source === slot.source) {
          warmFailures.delete(slot.id);
        }
        if (name === "loadedmetadata" && requested?.slot === slot && !durationMatches(requested)) {
          fail(requested, "录音长度与资源包不符", true);
          return;
        }
        if (name === "loadedmetadata" && slot.seek) {
          if (requested?.slot === slot && !requested.manual && requested.station) {
            slot.target = position(requested.station, Date.now());
          }
          seek(slot);
        }
        if (requested?.slot === slot) promote(requested);
        if (requested?.slot === slot || onAir === slot) onChange();
      });
    }
    return slot;
  });

  function unlock() {
    if (!context && (window.AudioContext || window.webkitAudioContext)) {
      try {
        const Audio = window.AudioContext || window.webkitAudioContext;
        context = new Audio();
        analyser = context.createAnalyser();
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = 0;
        analyser.maxDecibels = -12;
        bus = context.createGain();
        bus.gain.value = volume;
        bus.connect(analyser);
        analyser.connect(context.destination);
        for (const slot of slots) {
          const gain = context.createGain();
          gain.gain.value = slot.level;
          const input = context.createMediaElementSource(slot.media);
          input.connect(gain);
          gain.connect(bus);
          slot.gainNode = gain;
          slot.gain = gain.gain;
          slot.media.volume = 1;
        }
      } catch {
        // Keep the native volume envelope on browsers without Web Audio.
      }
    }
    if (context?.state === "suspended") context.resume().catch(() => {});
  }

  function level(slot, target, seconds = 0) {
    const previous = slot.level;
    slot.level = target;
    cancelAnimationFrame(slot.volumeFrame);
    if (slot.gain) {
      const now = context.currentTime;
      if (slot.gain.cancelAndHoldAtTime) slot.gain.cancelAndHoldAtTime(now);
      else {
        const current = slot.gain.value;
        slot.gain.cancelScheduledValues(now);
        slot.gain.setValueAtTime(current, now);
      }
      if (seconds) slot.gain.linearRampToValueAtTime(target, now + seconds);
      else slot.gain.setValueAtTime(target, now);
    } else if (seconds) {
      const start = performance.now();
      const animate = now => {
        const progress = Math.min(1, (now - start) / (seconds * 1000));
        slot.media.volume = volume * (previous + (target - previous) * progress);
        if (progress < 1) slot.volumeFrame = requestAnimationFrame(animate);
      };
      slot.volumeFrame = requestAnimationFrame(animate);
    } else slot.media.volume = volume * target;
  }

  function setVolume(value) {
    if (!Number.isFinite(value)) return;
    volume = Math.min(1, Math.max(0, value));
    // Keep the master level independent of each slot's crossfade.
    if (bus) bus.gain.setTargetAtTime(volume, context.currentTime, .012);
    for (const slot of slots) {
      if (!slot.gain) slot.media.volume = volume * slot.level;
    }
  }

  function reset(slot) {
    clearTimeout(slot.retire);
    slot.retire = 0;
    slot.id = undefined;
    slot.source = undefined;
    slot.seek = false;
    slot.indexed?.destroy();
    slot.indexed = undefined;
    level(slot, 0);
    slot.media.pause();
    slot.media.removeAttribute("src");
    slot.media.preload = "none";
    slot.media.load();
    if (slot.objectURL) URL.revokeObjectURL(slot.objectURL);
    slot.objectURL = undefined;
  }

  function audioChoices(station) {
    const choices = station.variants?.length ? station.variants : [station];
    const supported = choices.filter(variant => !variant.query || slots[0].media.canPlayType(variant.query) ||
      indexedRecording(variant, station.expectedDuration));
    return supported.length ? supported : choices;
  }

  function prepare(station, variant, protectedIds = new Set()) {
    const source = variant.blob ?? variant.url;
    if (!source) return undefined;
    const index = indexedRecording(variant, station.expectedDuration);
    if (index && !context) return undefined;
    const existing = slots.find(slot => slot.id === station.id && slot.source === source && !playbackOf(slot).error);
    if (existing) return existing;
    const slot = slots.find(item => !item.id) ?? slots.find(item =>
      item !== onAir && item !== requested?.slot && !item.retire && !protectedIds.has(item.id));
    if (!slot) return undefined;
    reset(slot);
    slot.id = station.id;
    slot.source = source;
    if (index && slot.gainNode) {
      slot.indexed = createIndexedOpusSource(context, slot.gainNode, variant, index, {
        startPosition(time) {
          const job = requested;
          if (job?.slot === slot && onAir !== slot && !job.manual && job.station) {
            return position(job.station, Date.now());
          }
          return time;
        },
        changed() {
          if (requested?.slot === slot) promote(requested);
          if (requested?.slot === slot || onAir === slot) onChange();
        },
        failed() { unavailable(slot, true); },
      });
      return slot;
    }
    slot.objectURL = variant.blob ? URL.createObjectURL(variant.blob) : undefined;
    slot.media.preload = preload;
    slot.media.src = slot.objectURL ?? variant.url;
    return slot;
  }

  function seek(slot) {
    const { media } = slot;
    if (media.readyState < 1) return;
    const last = Number.isFinite(media.duration) ? Math.max(0, media.duration - .01) : Infinity;
    try {
      media.currentTime = Math.min(last, Math.max(0, slot.target));
      slot.seek = false;
    } catch { /* Try again after metadata. */ }
  }

  function move(slot, target) {
    slot.target = target;
    if (slot.indexed) {
      slot.indexed.currentTime = target;
    } else {
      slot.seek = true;
      seek(slot);
    }
  }

  function retire(slot) {
    if (!slot || slot.retire) return;
    level(slot, 0, fadeSeconds);
    slot.retire = setTimeout(() => {
      slot.retire = 0;
      if (slot !== onAir && slot !== requested?.slot) playbackOf(slot).pause();
      onChange();
    }, Math.ceil(fadeSeconds * 1000) + 8);
  }

  function durationMatches(job) {
    const expected = job.station?.expectedDuration;
    const actual = playbackOf(job.slot).duration;
    return !expected || (Number.isFinite(actual) && Math.abs(actual - expected) <= .12);
  }

  function promote(job) {
    const { slot } = job;
    const media = playbackOf(slot);
    if (requested !== job || slot.seek || media.seeking || media.paused || media.readyState < 3) return;
    if (!durationMatches(job)) {
      fail(job, "录音长度与资源包不符", true);
      return;
    }
    clearTimeout(deadline);
    if (onAir === slot) return;
    const previous = onAir;
    onAir = slot;
    level(slot, 1, fadeSeconds);
    retire(previous);
  }

  function fail(job, reason, tryVariant = false) {
    if (job !== requested) return;
    clearTimeout(deadline);
    requested = undefined;
    const wasOnAir = job.slot === onAir;
    const time = wasOnAir ? playbackOf(job.slot).currentTime : job.slot.target;
    if (wasOnAir) onAir = undefined;
    reset(job.slot);
    if (tryVariant && job.choices?.[job.choice + 1]) {
      const manual = wasOnAir || job.manual;
      const target = manual ? time : position(job.station, Date.now());
      if (tune(job.station, target, manual, job.choices, job.choice + 1)) return;
    }
    // Restore the still-audible selection after a failed cold tune.
    if (onAir) requested = { slot: onAir, slotId: onAir.id };
    else updateAudioSession(false);
    onFailure(job.slotId, onAir?.id, reason);
    onChange();
  }

  function unavailable(slot, indexed = false) {
    if (requested?.slot === slot) {
      fail(requested, "录音暂不可用", true);
      return true;
    }
    if (slot !== onAir && (limitedWarmup || indexed)) {
      const previous = warmFailures.get(slot.id);
      const attempts = (previous?.source === slot.source ? previous.attempts : 0) + 1;
      const until = attempts < 3 ? Date.now() + 2000 * 2 ** (attempts - 1) : Infinity;
      warmFailures.set(slot.id, { source: slot.source, attempts, until });
      reset(slot);
      return true;
    }
    return false;
  }

  function tune(station, target, manual = false, choices = audioChoices(station), choice = 0) {
    updateAudioSession(true);
    unlock();
    if (limitedWarmup && choice === 0) warmFailures.delete(station.id);
    const previousRequest = requested?.slot;
    const variant = choices[choice];
    let slot = prepare(station, variant);
    if (!slot && previousRequest && previousRequest !== onAir) {
      reset(previousRequest);
      slot = prepare(station, variant);
    }
    // Rapidly retargeting a station still fading out can occupy the whole pool.
    if (!slot) {
      const retiring = slots.find(item => item.retire && item !== onAir);
      if (retiring) { reset(retiring); slot = prepare(station, variant); }
    }
    if (!slot) {
      if (!requested && !onAir) updateAudioSession(false);
      return false;
    }
    if (previousRequest && previousRequest !== slot && previousRequest !== onAir) reset(previousRequest);
    const wasFading = Boolean(slot.retire);
    clearTimeout(slot.retire);
    slot.retire = 0;
    clearTimeout(deadline);
    const job = { slot, slotId: station.id, station, choices, choice, manual };
    requested = job;
    const media = playbackOf(slot);
    const needsSeek = (onAir !== slot || media.paused) &&
      (slot.seek || media.readyState < 1 || Math.abs(media.currentTime - target) > .16);
    if (onAir !== slot && (!wasFading || needsSeek)) level(slot, 0);
    if (needsSeek) move(slot, target);
    deadline = setTimeout(() => fail(job, "录音连接超时", true), tuneTimeout);
    media.play()?.then(() => { promote(job); onChange(); }).catch(error => {
      if (job !== requested) return;
      const blocked = error.name === "NotAllowedError";
      fail(job, blocked ? "轻触继续收听" : "无法播放录音", !blocked);
    });
    promote(job);
    onChange();
    return true;
  }

  function bufferedAt(media, target) {
    const ranges = media.buffered;
    for (let index = 0; index < (ranges?.length ?? 0); index += 1) {
      if (ranges.start(index) <= target && ranges.end(index) > target + .5) return true;
    }
    return false;
  }

  function warm(stations) {
    const limit = limitedWarmup ? 2 : 3;
    const desired = stations.filter(station => station && (station.blob || station.url)).slice(0, limit);
    const ids = new Set(desired.map(station => station.id));
    for (const slot of slots) {
      if (slot.id && slot !== onAir && slot !== requested?.slot && !slot.retire && !ids.has(slot.id)) reset(slot);
    }
    // Keep headroom for a cold tune. Never play a standby element.
    for (const station of desired) {
      const existing = slots.find(item => item.id === station.id && (item === onAir || item === requested?.slot));
      if (existing) continue;
      const variant = audioChoices(station)[0];
      const failure = warmFailures.get(station.id);
      if (failure?.source === (variant.blob ?? variant.url) && failure.until > Date.now()) continue;
      const slot = prepare(station, variant, ids);
      if (!slot || slot === onAir || slot === requested?.slot || slot.retire) continue;
      const target = position(station, Date.now());
      const media = playbackOf(slot);
      if (limitedWarmup && (slot.seek || media.seeking || (slot.indexed?.bufferedAt(target) ?? bufferedAt(media, target)))) continue;
      if (Math.abs(slot.target - target) > 1 || !media.readyState && !slot.seek) move(slot, target);
    }
  }

  function stop() {
    clearTimeout(deadline);
    requested = undefined;
    onAir = undefined;
    for (const slot of slots) if (slot.id) reset(slot);
    updateAudioSession(false);
    onChange();
  }

  function seekTo(target) {
    if (!requested) return;
    requested.manual = true;
    move(requested.slot, target);
    onChange();
  }

  function snapshot() {
    const media = onAir && playbackOf(onAir);
    const playing = Boolean(media && !media.seeking && !media.paused && media.readyState >= 2);
    return {
      selected: requested?.slot.id,
      audible: onAir?.id,
      playing,
      ready: requested?.slot === onAir && playing,
      time: media?.currentTime ?? 0,
      duration: media?.duration,
    };
  }

  return { tune, warm, stop, seekTo, snapshot, setVolume, get analyser() { return analyser; } };
}
