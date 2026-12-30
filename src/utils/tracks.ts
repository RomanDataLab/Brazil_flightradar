export interface TrackFix {
  icao24: string;
  position: [number, number];
}

interface TrackPoint {
  position: [number, number];
  timestamp: number;
}

export interface TrackSegment {
  id: string;
  path: [[number, number], [number, number]];
  color: [number, number, number, number];
}

const TRACK_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_POINTS_PER_TRACK = 24;
const MAX_TRACKS = 200;
const STALE_FIX_MS = 2 * 60 * 1000;

// Newest segment -> oldest segment
const START_COLOR = [120, 205, 255, 255];
const END_COLOR = [8, 32, 105, 26];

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

export function getTrackSegments(): TrackSegment[] {
  const now = Date.now();
  const alive: { icao24: string; points: TrackPoint[]; head: number }[] = [];

  for (const [icao24, points] of Array.from(tracks.entries())) {
    while (points.length && now - points[0].timestamp > TRACK_TTL_MS) points.shift();
    if (points.length < 2) continue;
    alive.push({ icao24, points, head: points[points.length - 1].timestamp });
  }

  const segments: TrackSegment[] = [];

  for (const track of alive.sort((a, b) => b.head - a.head).slice(0, MAX_TRACKS)) {
    for (let i = 1; i < track.points.length; i++) {
      const age = now - (track.points[i].timestamp + track.points[i - 1].timestamp) / 2;
      const t = Math.min(1, age / TRACK_TTL_MS);
      const color = START_COLOR.map((channel, c) =>
        Math.round(channel + (END_COLOR[c] - channel) * t)
      ) as [number, number, number, number];

      segments.push({
        id: `${track.icao24}-${i}`,
        path: [track.points[i - 1].position, track.points[i].position],
        color
      });
    }
  }

  return segments;
}
