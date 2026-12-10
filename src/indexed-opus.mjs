import { readAudioRange } from "./library-pack.mjs";

const rate = 48000;
const isWebKit = globalThis.navigator?.vendor === "Apple Computer, Inc.";
const opus = isWebKit && await globalThis.AudioDecoder?.isConfigSupported?.({
  codec: "opus", sampleRate: rate, numberOfChannels: 2,
}).catch(() => undefined);
const indexModule = opus?.supported ? await import("./opus-seek-index.mjs").catch(() => undefined) : undefined;
const indexes = indexModule?.opusSeekIndex ?? {};
const decodedIndexes = new Map();

export function indexedRecording(variant, duration) {
  if (variant.codec !== "opus" || variant.mime !== "audio/ogg" || !duration) return undefined;
  const entry = indexes[variant.sha256];
  if (!entry) return undefined;
  let index = decodedIndexes.get(variant.sha256);
  if (!index) {
    const [serial, skip, channels, encoded] = entry;
    const bytes = atob(encoded);
    const offsets = [], samples = [], preroll = [];
    let cursor = 0, offset = 0, sample = 0;
    function integer() {
      let value = 0, scale = 1, byte;
      do {
        byte = bytes.charCodeAt(cursor++);
        value += (byte & 127) * scale;
        scale *= 128;
      } while (byte & 128);
      return value;
    }
    while (cursor < bytes.length) {
      offsets.push(offset += integer());
      samples.push(sample += integer());
      preroll.push(offset - integer());
    }
    index = { serial, skip, channels, offsets, samples, preroll, times: samples.map(value => value / rate) };
    decodedIndexes.set(variant.sha256, index);
  }
  if (variant.bytes === index.offsets.at(-1) && Math.abs(duration - index.times.at(-1)) <= .12) return index;
}

function packetFrames(packet) {
  const config = packet[0] >> 3;
  const frame = config < 12 ? [480, 960, 1920, 2880][config & 3]
    : config < 16 ? [480, 960][config & 1] : [120, 240, 480, 960][config & 3];
  const code = packet[0] & 3;
  const frames = code === 0 ? 1 : code === 3 ? packet[1] & 63 : 2;
  const size = frame * frames;
  if (!packet.length || !size || size > 5760) throw new Error("Invalid Opus packet duration");
  return size;
}

function opusPackets(bytes, serial, expectedEnd) {
  const view = new DataView(bytes);
  const data = new Uint8Array(bytes);
  const packets = [];
  let page = 0, lastPage, origin, end = 0, frames = 0;
  while (page + 27 <= data.length) {
    const flags = view.getUint8(page + 5);
    const pageNumber = view.getUint32(page + 18, true);
    if (view.getUint32(page) !== 0x4f676753 || view.getUint8(page + 4) !== 0 || (flags & 3) ||
        view.getUint32(page + 14, true) !== serial || (lastPage != null && pageNumber !== lastPage + 1)) break;
    const laces = page + 27;
    const start = laces + view.getUint8(page + 26);
    if (start > data.length) break;
    let first = start, last = start;
    for (let lace = laces; lace < start; lace += 1) {
      last += data[lace];
      if (last > data.length || (data[lace] === 255 && lace + 1 === start)) {
        throw new Error("Incomplete Ogg packet");
      }
      if (data[lace] === 255) continue;
      const packet = data.subarray(first, last);
      packets.push({ packet, timestamp: Math.round(frames * 1_000_000 / rate) });
      frames += packetFrames(packet);
      first = last;
    }
    end = Number(view.getBigInt64(page + 6, true));
    origin ??= end - frames;
    const padding = origin + frames - end;
    if (origin < 0 || padding < 0 || (padding && (!(flags & 4) || padding >= 5760)) ||
        ((flags & 4) && last !== data.length)) break;
    lastPage = pageNumber;
    page = last;
  }
  if (!packets.length || page !== data.length || !Number.isSafeInteger(origin) || end !== expectedEnd) {
    throw new Error("Ogg range does not match the verified recording");
  }
  return { packets, origin, frames };
}

async function decodeSegment(context, bytes, index, part, signal) {
  const end = index.samples[part + 1] + index.skip;
  const { packets, origin, frames } = opusPackets(bytes, index.serial, end);
  const start = index.samples[part] + index.skip;
  const from = start - origin;
  const until = end - origin;
  if (from < 0 || until > frames || from >= until) throw new Error("Ogg seek point lies outside decoded audio");

  const audio = context.createBuffer(index.channels, until - from, rate);
  let emitted = 0, failure;
  const decoder = new AudioDecoder({
    output(frame) {
      try {
        if (signal.aborted) return;
        if (frame.sampleRate !== rate || frame.numberOfChannels !== index.channels) {
          throw new Error("Unexpected Opus output format");
        }
        const first = Math.max(from, emitted);
        const last = Math.min(until, emitted + frame.numberOfFrames);
        for (let channel = 0; last > first && channel < index.channels; channel += 1) {
          const plane = audio.getChannelData(channel).subarray(first - from, last - from);
          frame.copyTo(plane, {
            planeIndex: channel, format: "f32-planar", frameOffset: first - emitted, frameCount: last - first,
          });
        }
        emitted += frame.numberOfFrames;
      } catch (error) {
        failure = error;
      } finally { frame.close(); }
    },
    error(error) { failure = error; },
  });
  function close() { if (decoder.state !== "closed") decoder.close(); }
  signal.addEventListener("abort", close, { once: true });
  try {
    signal.throwIfAborted();
    decoder.configure({ codec: "opus", sampleRate: rate, numberOfChannels: index.channels });
    for (const { packet, timestamp } of packets) {
      decoder.decode(new EncodedAudioChunk({ type: "key", data: packet, timestamp }));
    }
    await decoder.flush();
    if (failure) throw failure;
    if (emitted !== frames) throw new Error("Opus sample count does not match the recording timeline");
    return audio;
  } finally {
    signal.removeEventListener("abort", close);
    close();
  }
}

// Safari's progressive Ogg duration is sometimes estimated from bitrate. Its
// MediaSource path can seek accurately but does not feed the Web Audio analyser.
// Decode verified, pre-rolled ranges directly into the shared audio mixer.
export function createIndexedOpusSource(context, output, variant, index, { startPosition, changed, failed }) {
  const { times, offsets, preroll } = index;
  const last = times.length - 2;
  const duration = times.at(-1);
  const clip = time => Math.max(0, Math.min(time, duration - .01));
  const lead = 7;
  const decoded = new Map();
  let position, head, next, pending, timer, failure;
  let paused = true, destroyed = false;

  function segmentAt(time) {
    let start = 0, end = last;
    while (start < end) {
      const probe = Math.ceil((start + end) / 2);
      if (times[probe] <= time) start = probe;
      else end = probe - 1;
    }
    return start;
  }

  function currentTime() {
    const now = context.currentTime;
    const playing = next && next.when <= now ? next : head;
    if (!playing) return position ?? 0;
    return clip(playing.time + Math.max(0, Math.min(now, playing.end) - playing.when));
  }

  function cancelNodes() {
    for (const scheduled of [head, next]) {
      if (!scheduled) continue;
      scheduled.source.onended = null;
      scheduled.source.stop();
      scheduled.source.disconnect();
    }
    head = next = undefined;
  }

  function schedule(part, time, when) {
    const source = context.createBufferSource();
    source.buffer = decoded.get(part);
    source.connect(output);
    const end = when + (times[part + 1] - time);
    const scheduled = { source, part, time, when, end };
    source.onended = () => {
      source.disconnect();
      if (head !== scheduled) return;
      position = part === last ? 0 : times[part + 1];
      head = next;
      next = undefined;
      pump();
      changed();
    };
    source.start(when, Math.max(0, time - times[part]));
    return scheduled;
  }

  function cancelLoad() {
    pending?.request.abort();
    pending = undefined;
  }

  async function load(part) {
    if (failure || pending?.part === part) return;
    cancelLoad();
    const request = new AbortController();
    const { signal } = request;
    pending = { part, request };
    try {
      const start = preroll[part];
      // A seek close to a range boundary can stage both clips with one round trip.
      const lastPart = !paused && !head && part < last && times[part + 1] - position < lead &&
        !decoded.has(part + 1) ? part + 1 : part;
      const bytes = await readAudioRange(variant, start, offsets[lastPart + 1], signal);
      for (let item = part; item <= lastPart; item += 1) {
        const chunk = lastPart === part ? bytes : bytes.slice(preroll[item] - start, offsets[item + 1] - start);
        const audio = await decodeSegment(context, chunk, index, item, signal);
        if (signal.aborted || destroyed) return;
        decoded.set(item, audio);
        if (decoded.size > 3) decoded.delete(decoded.keys().next().value);
      }
    } catch (error) {
      if (!signal.aborted) {
        failure = error;
        failed(error);
      }
      return;
    } finally { if (pending?.request === request) pending = undefined; }
    pump();
    changed();
  }

  function pump() {
    if (destroyed || position == null) return;
    if (!head) {
      if (!paused) position = clip(startPosition(position));
      const part = segmentAt(position);
      if (!decoded.has(part)) { load(part); return; }
      if (paused) return;
      head = schedule(part, position, context.currentTime);
    }
    if (next || head.end - context.currentTime > lead) return;
    const part = head.part === last ? 0 : head.part + 1;
    if (decoded.has(part)) {
      next = schedule(part, times[part], Math.max(context.currentTime, head.end));
    } else load(part);
  }

  function pause() {
    position = currentTime();
    paused = true;
    clearInterval(timer);
    cancelNodes();
    if (pending?.part !== segmentAt(position)) cancelLoad();
  }

  return {
    duration,
    get error() { return failure; },
    get currentTime() { return currentTime(); },
    set currentTime(time) {
      position = clip(time);
      cancelNodes();
      if (pending?.part !== segmentAt(position)) cancelLoad();
      // A tune sets the position and starts playback during the same user gesture.
      if (paused) queueMicrotask(pump);
      else pump();
    },
    get paused() { return paused; },
    get seeking() { return position != null && !head && !decoded.has(segmentAt(position)); },
    get readyState() {
      if (!paused && context.state !== "running") return 0;
      return head || (position != null && decoded.has(segmentAt(position))) ? 4 : 0;
    },
    bufferedAt(time) { return decoded.has(segmentAt(clip(time + .5))); },
    play() {
      paused = false;
      position ??= 0;
      clearInterval(timer);
      timer = setInterval(() => { pump(); changed(); }, 230);
      pump();
    },
    pause,
    destroy() {
      destroyed = true;
      pause();
      cancelLoad();
      decoded.clear();
    },
  };
}
