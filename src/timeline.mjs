const maxCueText = 1200;

export function wrap(time, duration) {
  return Number.isFinite(duration) && duration > 0
    ? ((time % duration) + duration) % duration
    : Math.max(0, time);
}

export function positionAt(clock, time, duration) {
  const elapsed = clock.advance ? Math.max(0, time - clock.at) / 1000 : 0;
  return wrap(clock.offset + elapsed, duration);
}

export function indexCues(cues) {
  let latestEnd = 0;
  return cues.slice().sort((a, b) => a.start - b.start).map(cue => {
    latestEnd = Math.max(latestEnd, cue.end);
    return { ...cue, latestEnd };
  });
}

function upperBound(cues, time) {
  let lo = 0;
  let hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].start <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function cueAt(cues, time) {
  let index = upperBound(cues, time) - 1;
  while (index >= 0 && cues[index].latestEnd > time) {
    if (time < cues[index].end) return cues[index];
    index -= 1;
  }
  return undefined;
}

export function cueAfter(cues, time) {
  return cues[upperBound(cues, time)];
}

function splitLanguage(value) {
  const lines = value.replace(/<[^>]*>/g, "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  return {
    zh: lines.filter(line => /\p{Script=Han}/u.test(line)).join("\n"),
    en: lines.filter(line => !/\p{Script=Han}/u.test(line)).join("\n"),
  };
}

function timestamp(value) {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || !/^\d+(?::\d{1,2}){0,2}(?:[.,]\d+)?$/.test(value.trim())) return NaN;
  return value.trim().replace(",", ".").split(":").reduce((seconds, part) => seconds * 60 + Number(part), 0);
}

function parseLrc(text) {
  const correction = Number(text.match(/\[offset\s*:\s*([+-]?\d+)\]/i)?.[1] ?? 0) / 1000;
  const grouped = new Map();
  for (const line of text.split(/\r?\n/)) {
    const pattern = /\[(\d{1,3}:\d{2}(?:[.,]\d{1,3})?)\]/g;
    const value = line.replace(pattern, "").trim();
    for (const [, stamp] of line.matchAll(pattern)) {
      const start = Math.max(0, timestamp(stamp) - correction);
      const group = grouped.get(start) ?? [];
      if (value) group.push(value);
      grouped.set(start, group);
    }
  }
  const stamps = [...grouped.keys()].sort((a, b) => a - b);
  return stamps.flatMap((start, i) => {
    const value = grouped.get(start).join("\n");
    if (!value) return [];
    return [{ start, end: Math.min(stamps[i + 1] ?? Infinity, start + 12), ...splitLanguage(value) }];
  });
}

export function parseCaptions(text, filename) {
  text = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const kind = filename.toLowerCase().split(".").at(-1);
  let rows;
  if (kind === "json") {
    const decoded = JSON.parse(text);
    rows = Array.isArray(decoded) ? decoded : decoded.cues;
    if (!Array.isArray(rows)) throw new Error("JSON 缺少 cues 数组。");
  } else if (kind === "lrc") {
    rows = parseLrc(text);
  } else {
    rows = text.split(/\n(?:[ \t]*\n)+/).flatMap(block => {
      const lines = block.split("\n");
      if (/^(NOTE(?:\s|$)|STYLE$|REGION$|WEBVTT(?:\s|$))/.test(lines[0])) return [];
      const timing = lines.findIndex(line => line.includes("-->"));
      if (timing < 0) return [];
      const match = lines[timing].trim().match(/^([\d:.,]+)\s+-->\s+([\d:.,]+)(?:\s|$)/);
      if (!match) return [];
      const value = lines.slice(timing + 1).join("\n");
      const speaker = value.match(/^<v\s+([^>]+)>/)?.[1];
      return [{ start: timestamp(match[1]), end: timestamp(match[2]), speaker, ...splitLanguage(value) }];
    });
  }
  const cues = rows.filter(row => row && typeof row === "object").map(row => ({
    start: timestamp(row.start ?? row.start_time),
    end: timestamp(row.end ?? row.end_time),
    zh: String(row.zh ?? row.translated_text ?? row.translation ?? "").trim().slice(0, maxCueText),
    en: String(row.en ?? row.source_text ?? row.original ?? row.text ?? "").trim().slice(0, maxCueText),
    speaker: String(row.speaker ?? "").trim().slice(0, 100),
    role: ["lyrics", "dj", "ads", "program"].includes(row.role) ? row.role : undefined,
  })).filter(cue => Number.isFinite(cue.start) && Number.isFinite(cue.end)
    && cue.start >= 0 && cue.end > cue.start && (cue.zh || cue.en));
  if (!cues.length) throw new Error("字幕文件中没有可用的时间段。");
  const byTime = new Map();
  for (const cue of cues) {
    const key = cue.start + ":" + cue.end;
    const previous = byTime.get(key);
    if (!previous) byTime.set(key, cue);
    else for (const language of ["zh", "en"]) {
      if (!cue[language] || previous[language] === cue[language]) continue;
      previous[language] = [previous[language], cue[language]].filter(Boolean).join("\n").slice(0, maxCueText);
    }
  }
  return [...byTime.values()].sort((a, b) => a.start - b.start);
}

export function alignLanguages(original, translation) {
  if (!original?.length && !translation?.length) return [];
  const originals = indexCues(original ?? []);
  const translations = indexCues(translation ?? []);
  const boundaries = [...new Set([...originals, ...translations].flatMap(cue => [cue.start, cue.end]))]
    .sort((a, b) => a - b);
  return boundaries.slice(0, -1).flatMap((start, index) => {
    const source = cueAt(originals, start);
    const translated = cueAt(translations, start);
    const en = source?.en || source?.zh || "";
    const zh = translated?.zh || translated?.en || (source?.en ? source?.zh : "") || "";
    return en || zh ? [{ start, end: boundaries[index + 1], en, zh }] : [];
  });
}


export function recordingSegments(data, duration, kind) {
  const tracks = Array.isArray(data) ? data : data?.tracks;
  if (!Array.isArray(tracks)) throw new Error("缺少曲目时间轴");
  const starts = tracks.map(row => row?.start ?? row?.t);
  if (starts.some((start, index) => !Number.isFinite(start) || start < 0 || start >= duration ||
      (index > 0 && start <= starts[index - 1]))) throw new Error("曲目起点不连续或超出录音");
  return tracks.flatMap((row, index) => {
    const start = starts[index];
    const end = Math.min(row.end ?? starts[index + 1] ?? duration, duration);
    if (!(end > start)) throw new Error("无效的曲目结束时间");
    const value = String(row.title ?? "").trim();
    const parts = !row.artist && value.includes(" — ") && kind !== "podcast" ? value.split(" — ") : [];
    const title = parts.length ? parts.slice(1).join(" — ") : value || (kind === "podcast" ? "Episode " + (index + 1) : "");
    const artist = parts.length ? parts[0] : String(row.artist ?? "");
    return title ? [{ start, end, title, artist }] : [];
  });
}
