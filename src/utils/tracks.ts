export interface TrackFix {
  icao24: string;
  position: [number, number];
  // OpenSky reports velocity in m/s and trueTrack in degrees clockwise from north.
  velocity?: number | null;
  trueTrack?: number | null;
}

interface Track {
  points: [number, number][];
  velocity: number | null;
  trueTrack: number | null;
}

export interface Trail {
  id: string;
  path: [number, number][];
  // One RGBA per vertex: opaque at the aircraft, transparent at the far end
  colors: [number, number, number, number][];
}

// The wake is trimmed to a length that reads on screen rather than to a fixed
// time span: ten seconds of flight is a quarter of a pixel over Brazil at the
// initial zoom, so a time-based tail is invisible until zoom level ~10.
const TRAIL_TARGET_PX = 25;
// 120 fixes is 20 minutes at the 10 s poll, which covers the longest wake the
// country-wide view asks for.
const MAX_POINTS_PER_TRACK = 120;
const MAX_TRACKS = 400;
const STALE_FIX_MS = 2 * 60 * 1000;
// A fresh aircraft has no history, so the far end of its wake is projected
// backwards along its own heading. Real fixes take over as they arrive; the cap
// only binds at continent zoom, where the 25 px target would be hundreds of
// kilometres of invented flight.
const MAX_PREDICTED_KM = 250;
const PREDICTED_CHUNK_KM = 8;

const HEAD_COLOR = [150, 220, 255];
const TAIL_COLOR = [10, 40, 110];

const tracks = new Map<string, Track>();

function kmPerPixel(zoom: number, latitude: number): number {
  return (40075.017 * Math.cos((latitude * Math.PI) / 180)) / (256 * Math.pow(2, zoom));
}

const EARTH_RADIUS_KM = 6371;
const RAD = Math.PI / 180;

function segmentKm(a: [number, number], b: [number, number]): number {
  const dLat = (b[1] - a[1]) * RAD;
  const dLon = (b[0] - a[0]) * RAD;
  const lat1 = a[1] * RAD;
  const lat2 = b[1] * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function bearingDeg(from: [number, number], to: [number, number]): number {
  const lat1 = from[1] * RAD;
  const lat2 = to[1] * RAD;
  const dLon = (to[0] - from[0]) * RAD;
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

function destination(from: [number, number], bearing: number, km: number): [number, number] {
  const delta = km / EARTH_RADIUS_KM;
  const theta = bearing * RAD;
  const lat1 = from[1] * RAD;
  const lon1 = from[0] * RAD;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(delta) + Math.cos(lat1) * Math.sin(delta) * Math.cos(theta));
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(theta) * Math.sin(delta) * Math.cos(lat1),
      Math.cos(delta) - Math.sin(lat1) * Math.sin(lat2)
    );
  return [(lon2 / RAD + 540) % 360 - 180, lat2 / RAD];
}

function colorAt(fraction: number): [number, number, number, number] {
  const t = Math.min(1, Math.max(0, fraction));
  const rgb = HEAD_COLOR.map((channel, c) => Math.round(channel + (TAIL_COLOR[c] - channel) * t));
  // A linear fade leaves a two pixel line under alpha 128 for half its length,
  // which disappears on the dark basemap, so the wake stays bright and only the
  // last stretch dissolves.
  return [rgb[0], rgb[1], rgb[2], Math.round(255 * Math.sqrt(1 - t))];
}

export function recordFixes(fixes: TrackFix[], receivedAt: number, fresh: boolean): void {
  const now = Date.now();

  // Cached, emergency and static payloads describe an older instant. Stamping
  // their coordinates with the current time would stretch tracks across minutes
  // in which no new fix arrived.
  if (!fresh) {
    if (now - receivedAt > STALE_FIX_MS) tracks.clear();
    return;
  }

  const present = new Set(fixes.map(fix => fix.icao24));

  // A filtered aircraft that reappears later is a data gap, not a continuous track.
  for (const icao24 of Array.from(tracks.keys())) {
    if (!present.has(icao24)) tracks.delete(icao24);
  }

  for (const fix of fixes) {
    let track = tracks.get(fix.icao24);
    if (!track) {
      track = { points: [], velocity: null, trueTrack: null };
      tracks.set(fix.icao24, track);
    }
    if (typeof fix.velocity === 'number' && fix.velocity > 0) track.velocity = fix.velocity;
    if (typeof fix.trueTrack === 'number') track.trueTrack = fix.trueTrack;

    const last = track.points[track.points.length - 1];
    if (last && last[0] === fix.position[0] && last[1] === fix.position[1]) continue;
    track.points.push(fix.position);
    while (track.points.length > MAX_POINTS_PER_TRACK) track.points.shift();
  }
}

export function clearTracks(): void {
  tracks.clear();
}

export function trackCount(): number {
  return tracks.size;
}

/**
 * Trails whose on-screen length stays near TRAIL_TARGET_PX at the given view,
 * built from the real fixes each aircraft has left behind it and, where history
 * is still too short, extended backwards along that aircraft's own heading.
 */
export function getTrails(zoom: number, latitude: number): Trail[] {
  const targetKm = TRAIL_TARGET_PX * kmPerPixel(zoom, latitude);
  const trails: Trail[] = [];

  for (const [icao24, track] of Array.from(tracks)) {
    if (trails.length >= MAX_TRACKS) break;
    const points = track.points;
    if (points.length === 0) continue;

    // Walk back from the aircraft summing segments until the wake is long enough.
    const stepsFromHead: number[] = [];
    let totalKm = 0;
    let kept = 1;
    while (kept < points.length && totalKm < targetKm) {
      const step = segmentKm(points[points.length - kept - 1], points[points.length - kept]);
      stepsFromHead.push(step);
      totalKm += step;
      kept++;
    }

    // The path runs tail to head, so the segment list has to run the same way.
    const steps = stepsFromHead.reverse();
    const path = points.slice(points.length - kept);
    if (totalKm < targetKm) {
      const bearing =
        track.trueTrack !== null
          ? track.trueTrack
          : path.length > 1
            ? bearingDeg(path[path.length - 2], path[path.length - 1])
            : null;
      if (bearing !== null && track.velocity) {
        const predictedKm = Math.min(targetKm - totalKm, MAX_PREDICTED_KM);
        // Stepped rather than one long segment: PathLayer only draws the
        // projection faithfully when it is broken into pieces of the same order
        // as the real fixes, and the fade reads smoother for it.
        const chunks = Math.max(1, Math.ceil(predictedKm / PREDICTED_CHUNK_KM));
        const chunkKm = predictedKm / chunks;
        let from = path[0];
        for (let i = 0; i < chunks; i++) {
          from = destination(from, bearing + 180, chunkKm);
          path.unshift(from);
          steps.unshift(chunkKm);
        }
        totalKm += predictedKm;
      }
    }

    if (path.length < 2 || totalKm <= 0) continue;

    // steps is ordered tail-adjacent first, so the running distance from the
    // tail turns straight into the fade fraction for each vertex.
    const colors: [number, number, number, number][] = new Array(path.length);
    colors[0] = colorAt(1);
    let fromTail = 0;
    for (let i = 1; i < path.length; i++) {
      fromTail += steps[i - 1];
      colors[i] = colorAt(1 - fromTail / totalKm);
    }
    colors[path.length - 1] = colorAt(0);

    trails.push({ id: icao24, path, colors });
  }

  return trails;
}
