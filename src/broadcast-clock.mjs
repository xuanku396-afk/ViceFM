import { positionAt, wrap } from "./timeline.mjs";

export function clockKey(station, privateEdition) {
  // Existing private station clocks are keyed by the original station ID.
  return !privateEdition && station.recordingId ? station.id + "@" + station.recordingId : station.id;
}

export function stationPosition(station, settings, now, privateEdition) {
  const clock = settings.clocks[clockKey(station, privateEdition)];
  if (clock) {
    return positionAt({ ...clock, advance: settings.mode === "live" }, now, station.duration);
  }
  if (settings.mode !== "live") return 0;
  const epoch = station.recordingId || station.catalogId ? 0 : (settings.epoch ?? now);
  return wrap((now - epoch) / 1000, station.duration);
}
