export interface TrackFix {
  icao24: string;
  position: [number, number];
}

interface TrackPoint {
  position: [number, number];
  timestamp: number;
}

export interface Trail {
  id: string;
  path: [number, number][];
  // One RGBA per vertex: opaque at the aircraft, transparent TRAIL_FADE_MS back
  colors: [number, number, number, number][];
}

// The requested wake: 10 s of flight behind each aircraft. Pruning waits one
// extra poll so the tail does not blink out while the next fix is in flight.
const TRAIL_FADE_MS = 10 * 1000;
const TRAIL_KEEP_MS = 2 * TRAIL_FADE_MS;
const MAX_POINTS_PER_TRACK = 4;
const MAX_TRACKS = 400;
const STALE_FIX_MS = 2 * 60 * 1000;

const HEAD_COLOR = [150, 220, 255];
const TAIL_COLOR = [10, 40, 110];

const tracks = new Map<string, TrackPoint[]>();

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
    let points = tracks.get(fix.icao24);
    if (!points) {
      points = [];
      tracks.set(fix.icao24, points);
    }
    const last = points[points.length - 1];
    if (last && last.position[0] === fix.position[0] && last.position[1] === fix.position[1]) continue;
    points.push({ position: fix.position, timestamp: now });
    while (points.length > MAX_POINTS_PER_TRACK) points.shift();
  }
}

export function getTrails(): Trail[] {
  const now = Date.now();
  const trails: Trail[] = [];

  const alive: { icao24: string; points: TrackPoint[] }[] = [];
  for (const [icao24, points] of Array.from(tracks.entries())) {
    while (points.length && now - points[0].timestamp > TRAIL_KEEP_MS) points.shift();
    if (points.length >= 2) alive.push({ icao24, points });
  }

  for (const track of alive.sort((a, b) =>
    b.points[b.points.length - 1].timestamp - a.points[a.points.length - 1].timestamp
  ).slice(0, MAX_TRACKS)) {
    const colors = track.points.map(point => {
      const t = Math.min(1, (now - point.timestamp) / TRAIL_FADE_MS);
      const rgb = HEAD_COLOR.map((channel, c) =>
        Math.round(channel + (TAIL_COLOR[c] - channel) * t)
      );
      return [rgb[0], rgb[1], rgb[2], Math.round(255 * (1 - t))] as [number, number, number, number];
    });

    trails.push({
      id: track.icao24,
      path: track.points.map(point => point.position),
      colors
    });
  }

  return trails;
}
