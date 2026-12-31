import { useState, useEffect, useMemo, useCallback, useRef, type ChangeEvent } from 'react';
import { createRoot } from 'react-dom/client';
import DeckGL from '@deck.gl/react';
import { IconLayer, PathLayer } from '@deck.gl/layers';
import { Map } from 'react-map-gl/maplibre';
import { parseCredentialsFile, setCredentials, clearCredentials, hasCredentials, getAccessToken } from './utils/credentials';
import { recordFixes, getTrails, type Trail, type TrackFix } from './utils/tracks';
import { fetchBrazilFlights, DATA_INDEX } from './api/opensky';
import { saveFlightData, loadFlightData, loadFlightDataEmergency, recordApiFailure, loadStaticFlightData, loadFlightDataFromVercel, isRateLimited, getCacheAge } from './utils/storage';
import { fetchAirports, classifyAirport, countByClass, airportPixelSize, AIRPORT_SIZE_SCALE, AIRPORT_SIZE_MIN_PX, AIRPORT_SIZE_MAX_PX, type Airport, type AirportClass } from './utils/airports';
import { fetchAirlines, Airline } from './utils/airlines';
import 'maplibre-gl/dist/maplibre-gl.css';

// Brazil center coordinates
const BRAZIL_CENTER = {
  longitude: -55.0,
  latitude: -10.0
};

const INITIAL_VIEW_STATE = {
  ...BRAZIL_CENTER,
  zoom: 4.2,
  pitch: 45,
  bearing: 0
};

// Dark OpenStreetMap style (CartoDB Dark Matter)
const MAP_STYLE = 'https://basemaps.cartocdn.com/gl/dark-matter-nolabels-gl-style/style.json';

const AIRPORT_COLORS: Record<AirportClass, [number, number, number]> = {
  international: [255, 200, 87],
  domestic: [88, 217, 160],
  local: [140, 151, 165]
};

const AIRPORT_CLASSES: { key: AirportClass; label: string }[] = [
  { key: 'international', label: 'International' },
  { key: 'domestic', label: 'Domestic' },
  { key: 'local', label: 'Local / uncoded' }
];

const AIRPORT_HOVER_SCALE = 1.5;
const AIRPORT_BLINK_PERIOD_MS = 5 * 1000;
const AIRPORT_BLINK_DIM_MS = 350;
const AIRPORT_BLINK_TICK_MS = 100;
// A fully transparent phase, not a faint one: at 15% the icon still reads as
// lit on the dark basemap, so the blink was hard to see.
const AIRPORT_BLINK_DIM_ALPHA = 0;

// Update interval: 10 seconds, so a 10 s trail always has a fresh fix to fade
const UPDATE_INTERVAL_MS = 10 * 1000;

interface AircraftData {
  position: [number, number, number];
  heading: number;
  icao24: string;
  callsign: string | null;
  altitude: number;
  velocity: number | null;
}

// OpenSky reports the observation instant, which is what track timestamps need
function payloadTime(data: { time: number }): number {
  return data.time > 0 ? data.time * 1000 : Date.now();
}

// --- Credentials file modal ---
function CredentialsModal({ onLoaded, onCachedOnly }: { onLoaded: () => void; onCachedOnly: () => void }) {
  const [busy, setBusy] = useState(false);
  const [fileName, setFileName] = useState('');
  const [problem, setProblem] = useState('');

  const handleFile = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setFileName(file.name);
    setProblem('');
    setBusy(true);
    try {
      setCredentials(parseCredentialsFile(await file.text()));
      await getAccessToken(true);
      onLoaded();
    } catch (err: any) {
      clearCredentials();
      setProblem(err?.message || 'This file could not be used.');
      setFileName('');
    } finally {
      setBusy(false);
    }
  }, [onLoaded]);

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 9999,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      backgroundColor: 'rgba(0,0,0,0.85)'
    }}>
      <div style={{
        background: '#1a1a2e', borderRadius: 8, padding: 32,
        maxWidth: 420, width: '90%', color: '#fff', fontFamily: 'monospace'
      }}>
        <h2 style={{ margin: '0 0 8px', fontSize: 18 }}>OpenSky credentials file</h2>
        <p style={{ fontSize: 13, opacity: 0.7, margin: '0 0 20px' }}>
          OpenSky now uses OAuth2 API clients. Select the <code>credentials.json</code> you downloaded from
          OpenSky &rarr; My account &rarr; API clients. It is read in your browser and sent only to
          the OpenSky auth server; it is never stored or uploaded here.
        </p>
        <label style={{
          position: 'relative', display: 'block', padding: '10px 16px', borderRadius: 4,
          textAlign: 'center', background: busy ? '#333' : '#4CAF50', color: '#fff',
          cursor: busy ? 'default' : 'pointer', fontSize: 14, fontWeight: 'bold'
        }}>
          {busy ? `Checking ${fileName}…` : 'Select credentials file'}
          <input
            type="file" accept="application/json,.json"
            onChange={handleFile} disabled={busy}
            style={{
              position: 'absolute', inset: 0, width: '100%', height: '100%',
              opacity: 0, cursor: busy ? 'default' : 'pointer'
            }}
          />
        </label>
        {fileName && !busy && !problem && (
          <p style={{ fontSize: 12, margin: '12px 0 0', color: '#4CAF50' }}>
            {fileName} — token accepted, starting radar…
          </p>
        )}
        {problem && (
          <p style={{
            fontSize: 12, margin: '12px 0 0', padding: 8, borderRadius: 4,
            background: 'rgba(200, 60, 60, 0.2)', color: '#ff9a9a', wordBreak: 'break-word'
          }}>
            {problem}
          </p>
        )}
        <p style={{ fontSize: 12, opacity: 0.7, margin: '16px 0 0', textAlign: 'center' }}>
          No file yet?{' '}
          <a
            href="https://opensky-network.org/my-opensky/account"
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: '#4CAF50', textDecoration: 'underline' }}
          >
            Create an API client at OpenSky
          </a>
          {' '}·{' '}
          <button
            onClick={onCachedOnly}
            style={{
              background: 'none', border: 'none', padding: 0, cursor: 'pointer',
              color: '#aaa', fontFamily: 'monospace', fontSize: 12, textDecoration: 'underline'
            }}
          >
            Continue with cached data
          </button>
        </p>
      </div>
    </div>
  );
}

function App() {
  const [aircraftData, setAircraftData] = useState<AircraftData[]>([]);
  const [viewState, setViewState] = useState(INITIAL_VIEW_STATE);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [cacheStatus, setCacheStatus] = useState<string>('');
  const [airports, setAirports] = useState<Airport[]>([]);
  const [airlines, setAirlines] = useState<Airline[]>([]);
  const [showCredentialsModal, setShowCredentialsModal] = useState(false);
  const [liveMode, setLiveMode] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [trackVersion, setTrackVersion] = useState(0);
  const [visible, setVisible] = useState({ airports: true, planes: true, tracks: true });
  const [hoveredAirport, setHoveredAirport] = useState<Airport | null>(null);
  const [, setBlinkTick] = useState(0);
  const [pointerInside, setPointerInside] = useState(false);
  const hoveredAirportId = useRef<number | null>(null);
  const hoverStartedAt = useRef(0);

  const handleHover = useCallback((info: any) => {
    const airport = info?.layer?.id === 'airports-layer' && info.object
      ? info.object as Airport
      : null;
    const id = airport ? airport.id : null;
    if (id === hoveredAirportId.current) return;
    hoveredAirportId.current = id;
    hoverStartedAt.current = Date.now();
    setHoveredAirport(airport);
  }, []);

  const toggleLayer = useCallback((key: keyof typeof visible) => {
    setVisible(prev => ({ ...prev, [key]: !prev[key] }));
  }, []);

  // Fix #9: request deduplication
  const fetchInProgress = useRef(false);

  // On mount: paint whatever is cached while the credentials file is picked
  useEffect(() => {
    (async () => {
      // Load airports & airlines (cached with 7-day TTL)
      fetchAirports().then(setAirports);
      fetchAirlines().then(setAirlines);

      const cached = await loadFlightData();
      if (cached && cached.states && cached.states.length > 0) {
        processFlightData(cached, payloadTime(cached));
        const age = await getCacheAge();
        setCacheStatus(`Loaded from cache (${Math.round(age / 1000 / 60)} min old)`);
      }

      setShowCredentialsModal(true);
      setIsLoading(false);
    })();
  }, []);

  const handleCredentialsLoaded = useCallback(() => {
    setShowCredentialsModal(false);
    setError(null);
    setLiveMode(true);
    setInitialized(true);
  }, []);

  // Process flight data into deck.gl format
  const processFlightData = useCallback((
    data: { time: number; states: any[][] },
    receivedAt: number,
    fresh = false
  ) => {
    if (!data || !data.states || !Array.isArray(data.states)) return;

    const aircraft: AircraftData[] = [];
    const fixes: TrackFix[] = [];
    data.states.forEach((state, index) => {
      if (!state || !Array.isArray(state)) return;

      const lon = state[DATA_INDEX.LONGITUDE];
      const lat = state[DATA_INDEX.LATITUDE];
      const baroAltitude = state[DATA_INDEX.BARO_ALTITUDE];
      const trueTrack = state[DATA_INDEX.TRUE_TRACK];
      const icao24 = state[DATA_INDEX.ICAO24];
      const callsign = state[DATA_INDEX.CALLSIGN];
      const velocity = state[DATA_INDEX.VELOCITY];

      if (lon === null || lat === null || baroAltitude === null) return;

      aircraft.push({
        position: [lon, lat, baroAltitude / 100],
        heading: trueTrack !== null ? trueTrack : 0,
        icao24: icao24 || `unknown-${index}`,
        callsign: callsign ? callsign.trim() : null,
        altitude: baroAltitude,
        velocity: velocity || null
      });

      // The raw trueTrack is kept separate from the icon heading because a missing
      // track angle must not be read as due north when projecting the wake.
      fixes.push({
        icao24: icao24 || `unknown-${index}`,
        position: [lon, lat],
        velocity: velocity ?? null,
        trueTrack: trueTrack ?? null
      });
    });

    recordFixes(fixes, receivedAt, fresh);

    setAircraftData(aircraft);
    setTrackVersion(v => v + 1);
    console.log(`Processed ${aircraft.length} aircraft`);
  }, []);

  // Cached → emergency → server → static snapshot
  const applyFallback = useCallback(async (statusLabel: string) => {
    const cached = await loadFlightData();
    let fallback = cached;
    let fromCache = !!(cached && cached.states && cached.states.length > 0);

    if (!fallback?.states?.length) fallback = await loadFlightDataEmergency();
    if (!fallback?.states?.length) fallback = await loadFlightDataFromVercel();
    if (!fallback?.states?.length) fallback = await loadStaticFlightData();

    if (fallback && fallback.states && fallback.states.length > 0) {
      processFlightData(fallback, payloadTime(fallback));
      if (fromCache) {
        const age = await getCacheAge();
        setCacheStatus(`${statusLabel} (${Math.round(age / 1000 / 60)} min old)`);
      } else {
        setCacheStatus(statusLabel);
      }
    } else {
      setCacheStatus('No cached data available');
      setAircraftData([]);
    }
  }, [processFlightData]);

  const handleCachedOnly = useCallback(() => {
    setShowCredentialsModal(false);
    setLiveMode(false);
    setInitialized(true);
    applyFallback('Stored data — no credentials file loaded');
  }, [applyFallback]);

  // Fetch flight data with deduplication
  const fetchData = useCallback(async () => {
    // Fix #9: prevent concurrent fetches
    if (fetchInProgress.current) return;
    fetchInProgress.current = true;

    try {
      setIsLoading(true);
      setError(null);

      if (!liveMode) {
        await applyFallback('Stored data — no credentials file loaded');
        return;
      }

      // Fix #1: skip API call if currently rate-limited
      if (await isRateLimited()) {
        console.log('Rate-limited: using stored data');
        await applyFallback('Rate-limited — showing stored data');
        return;
      }

      // Try cached data first for immediate display
      const cachedData = await loadFlightData();
      if (cachedData && cachedData.states && cachedData.states.length > 0) {
        const age = await getCacheAge();
        processFlightData(cachedData, payloadTime(cachedData));
        setCacheStatus(`Loaded from cache (${Math.round(age / 1000 / 60)} min old)`);
      }

      // Fetch fresh data — the bearer token is minted from the picked file
      const data = await fetchBrazilFlights();

      if (data.states.length === 0) {
        console.warn('No aircraft found in response');
        return;
      }

      const receivedAt = Date.now();
      await saveFlightData(data);
      setCacheStatus(`Live: ${data.states.length} aircraft`);
      processFlightData(data, receivedAt, true);
    } catch (err: any) {
      console.error('Error fetching flights:', err);
      setError(err.message || 'Failed to fetch flight data');

      // Fix #1: record failure with status code
      const statusCode = err.message?.includes('429') ? 429 : undefined;
      await recordApiFailure(statusCode);

      await applyFallback('API error — showing stored data');

      // Credentials hit their 24 h in-memory limit
      if (!hasCredentials()) {
        setLiveMode(false);
        setShowCredentialsModal(true);
      }
    } finally {
      setIsLoading(false);
      fetchInProgress.current = false;
    }
  }, [processFlightData, applyFallback, liveMode]);

  // Start fetching once initialized
  useEffect(() => {
    if (!initialized) return;
    fetchData();
  }, [initialized, fetchData]);

  // Periodic updates
  useEffect(() => {
    if (!initialized) return;
    const interval = setInterval(fetchData, UPDATE_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [initialized, fetchData]);

  // Blink phase is wall-clock based, so it needs React renders between pointer moves.
  useEffect(() => {
    if (!hoveredAirport) return;
    const tick = setInterval(() => setBlinkTick(v => v + 1), AIRPORT_BLINK_TICK_MS);
    return () => clearInterval(tick);
  }, [hoveredAirport]);

  // deck.gl defers picking to the next redraw, so with a static scene a hover is
  // only noticed at the next data poll. The canvas keeps drawing while the
  // pointer is inside it.
  const tracksLayer = useMemo(() => {
    if (!visible.tracks) return null;
    // Rounding the view keeps the wake rebuild off every intermediate zoom frame;
    // 400 tracks of up to 120 fixes is not cheap to recompute.
    const zoom = Math.round(viewState.zoom * 4) / 4;
    const latitude = Math.round(viewState.latitude * 2) / 2;
    const trails = getTrails(zoom, latitude);
    if (!trails.length) return null;
    return new PathLayer<Trail>({
      id: 'tracks-layer',
      data: trails,
      getPath: (d: Trail) => d.path,
      getColor: (d: Trail) => d.colors,
      widthUnits: 'pixels',
      getWidth: 2,
      rounded: true,
      pickable: false
    });
  }, [visible.tracks, trackVersion, viewState.zoom, viewState.latitude]);

  // Icon layer for aircraft
  const iconLayer = useMemo(() => {
    if (!visible.planes || !aircraftData.length) return null;
    return new IconLayer({
      id: 'aircraft-icon-layer',
      data: aircraftData,
      getPosition: (d: AircraftData) => [d.position[0], d.position[1]],
      getIcon: () => ({
        url: '/airplane.svg',
        width: 16,
        height: 16,
        anchorY: 8
      }),
      getAngle: (d: AircraftData) => -d.heading,
      sizeScale: 8,
      sizeMinPixels: 16,
      sizeMaxPixels: 64,
      pickable: true
    });
  }, [aircraftData, visible.planes]);

  // Airports layer, tinted by class; the hovered airport grows 1.5x and blanks
  // once every 5 s, the first blink confirming the pick.
  const hoverDimmed = hoveredAirport !== null &&
    (Date.now() - hoverStartedAt.current) % AIRPORT_BLINK_PERIOD_MS < AIRPORT_BLINK_DIM_MS;

  // deck.gl regenerates an attribute only when its data or its update trigger
  // changes; the airports array is loaded once, so the hover state has to carry
  // the trigger or the new accessor closures are ignored.
  const hoverTrigger = hoveredAirport ? `${hoveredAirport.id}:${hoverDimmed ? 'dim' : 'lit'}` : 'none';

  const airportsLayer = useMemo(() => {
    if (!visible.airports || !airports.length) return null;

    return new IconLayer({
      id: 'airports-layer',
      data: airports,
      getPosition: (d: Airport) => [d.longitude, d.latitude],
      getIcon: () => ({
        url: '/airport.svg',
        width: 32,
        height: 32,
        anchorY: 16,
        mask: true
      }),
      getColor: (d: Airport) => {
        const rgb = AIRPORT_COLORS[classifyAirport(d)];
        if (hoverDimmed && d.id === hoveredAirport?.id) {
          return [rgb[0], rgb[1], rgb[2], AIRPORT_BLINK_DIM_ALPHA];
        }
        return rgb;
      },
      getSize: (d: Airport) => {
        const px = airportPixelSize(d);
        return (d.id === hoveredAirport?.id ? px * AIRPORT_HOVER_SCALE : px) / AIRPORT_SIZE_SCALE;
      },
      sizeScale: AIRPORT_SIZE_SCALE,
      sizeMinPixels: AIRPORT_SIZE_MIN_PX,
      sizeMaxPixels: AIRPORT_SIZE_MAX_PX,
      updateTriggers: { getSize: hoverTrigger, getColor: hoverTrigger },
      pickable: true
    });
  }, [airports, visible.airports, hoveredAirport, hoverDimmed, hoverTrigger]);

  const airportCounts = useMemo(() => countByClass(airports), [airports]);

  // Tooltip
  const getTooltip = useCallback((info: any) => {
    if (!info.object) return null;

    if ('name' in info.object && 'city' in info.object) {
      const airport = info.object as Airport;
      return {
        html: `
          <div style="padding: 8px; font-family: monospace; font-size: 12px;">
            <div><strong>${airport.name}</strong></div>
            <div>City: ${airport.city}</div>
            ${airport.iata ? `<div>IATA: ${airport.iata}</div>` : ''}
            ${airport.icao ? `<div>ICAO: ${airport.icao}</div>` : ''}
            <div>Class: ${classifyAirport(airport)}</div>
            <div>Altitude: ${Math.round(airport.altitude)} ft</div>
          </div>
        `,
        style: { backgroundColor: 'rgba(0, 0, 0, 0.8)', color: 'white', borderRadius: '4px' }
      };
    }

    const aircraft = info.object as AircraftData;
    return {
      html: `
        <div style="padding: 8px; font-family: monospace; font-size: 12px;">
          <div><strong>Callsign:</strong> ${aircraft.callsign || 'Unknown'}</div>
          <div><strong>ICAO24:</strong> ${aircraft.icao24}</div>
          <div><strong>Altitude:</strong> ${Math.round(aircraft.altitude)} m</div>
          <div><strong>Speed:</strong> ${aircraft.velocity ? Math.round(aircraft.velocity * 3.6) : 'N/A'} km/h</div>
        </div>
      `,
      style: { backgroundColor: 'rgba(0, 0, 0, 0.8)', color: 'white', borderRadius: '4px' }
    };
  }, []);

  return (
    <div style={{ width: '100%', height: '100%', position: 'relative' }}
      onPointerEnter={() => setPointerInside(true)}
      // A cursor that is already over the map when the page loads never fires an
      // enter event, which would leave picking without a redraw to run in.
      onPointerMove={() => setPointerInside(true)}
      onPointerLeave={() => {
        setPointerInside(false);
        setHoveredAirport(null);
      }}
    >
      {showCredentialsModal && (
        <CredentialsModal onLoaded={handleCredentialsLoaded} onCachedOnly={handleCachedOnly} />
      )}

      <DeckGL
        _animate={pointerInside}
        initialViewState={INITIAL_VIEW_STATE}
        viewState={viewState}
        onViewStateChange={({ viewState: newViewState }) => {
          if (newViewState) setViewState(newViewState as typeof INITIAL_VIEW_STATE);
        }}
        controller={true}
        layers={[
          ...(tracksLayer ? [tracksLayer] : []),
          ...(airportsLayer ? [airportsLayer] : []),
          ...(iconLayer ? [iconLayer] : [])
        ]}
        getTooltip={getTooltip}
        onHover={handleHover}
      >
        <Map
          mapStyle={MAP_STYLE}
          reuseMaps={true}
          longitude={viewState.longitude}
          latitude={viewState.latitude}
          zoom={viewState.zoom}
          pitch={viewState.pitch}
          bearing={viewState.bearing}
          onError={(e) => {
            console.error('Map error:', e);
            setError(`Map error: ${e.error?.message || 'Unknown error'}`);
          }}
        />
      </DeckGL>

      {error && (
        <div style={{
          position: 'absolute', top: 10, left: 10, padding: 10,
          backgroundColor: 'rgba(255, 0, 0, 0.8)', color: 'white',
          borderRadius: 4, fontFamily: 'monospace', fontSize: 12, zIndex: 1000
        }}>
          {error}
        </div>
      )}

      <div style={{
        position: 'absolute', bottom: 10, left: 10, padding: 10,
        backgroundColor: 'rgba(0, 0, 0, 0.8)', color: 'white',
        borderRadius: 4, fontFamily: 'monospace', fontSize: 12, zIndex: 1000
      }}>
        <div>Aircraft: {aircraftData.length}</div>
        <div>Airports: {airports.length}</div>
        <div>Updates every 10 s</div>
        <div>Hover: {hoveredAirport ? `${hoveredAirport.iata || '—'}/${hoveredAirport.icao}` : 'none'}</div>
        {cacheStatus && <div style={{ marginTop: 4, fontSize: 11, opacity: 0.8 }}>{cacheStatus}</div>}
        <button
          onClick={() => {
            clearCredentials();
            setLiveMode(false);
            setShowCredentialsModal(true);
          }}
          style={{
            marginTop: 8, padding: '4px 8px', borderRadius: 4,
            border: '1px solid #555', background: 'transparent',
            color: '#aaa', cursor: 'pointer', fontFamily: 'monospace', fontSize: 11
          }}
        >
          {hasCredentials() ? 'Reload credentials file' : 'Load credentials file'}
        </button>
      </div>

      {/* Layer toggles + airlines legend */}
      <div style={{
        position: 'absolute', top: 10, right: 10, padding: 10,
        backgroundColor: 'rgba(0, 0, 0, 0.9)', color: 'white',
        borderRadius: 4, fontFamily: 'monospace', fontSize: 11, zIndex: 1000,
        maxHeight: '80vh', overflowY: 'auto', minWidth: 200, maxWidth: 300
      }}>
        <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
          {(['airports', 'planes', 'tracks'] as const).map(key => (
            <button
              key={key}
              onClick={() => toggleLayer(key)}
              title={`${visible[key] ? 'Hide' : 'Show'} ${key}`}
              style={{
                flex: 1, padding: '5px 2px', borderRadius: 4, whiteSpace: 'nowrap',
                border: `1px solid ${visible[key] ? '#4A90D9' : '#555'}`,
                background: visible[key] ? 'rgba(74, 144, 217, 0.25)' : 'transparent',
                color: visible[key] ? '#cfe6ff' : '#888',
                cursor: 'pointer', fontFamily: 'monospace', fontSize: 10
              }}
            >
              {key}
            </button>
          ))}
        </div>
        {airports.length > 0 && (
          <div style={{ marginBottom: 10, opacity: visible.airports ? 1 : 0.4 }}>
            <div style={{
              fontWeight: 'bold', marginBottom: 6, fontSize: 11,
              borderBottom: '1px solid rgba(255,255,255,0.3)', paddingBottom: 4
            }}>
              Airports ({airports.length})
            </div>
            {AIRPORT_CLASSES.map(({ key, label }) => {
              const rgb = `rgb(${AIRPORT_COLORS[key][0]}, ${AIRPORT_COLORS[key][1]}, ${AIRPORT_COLORS[key][2]})`;
              return (
                <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3 }}>
                  <span style={{
                    width: 9, height: 9, borderRadius: 2, flexShrink: 0,
                    background: rgb, display: 'inline-block'
                  }} />
                  <span style={{ color: rgb }}>{label}</span>
                  <span style={{ marginLeft: 'auto', opacity: 0.7 }}>{airportCounts[key]}</span>
                </div>
              );
            })}
          </div>
        )}
        {isLoading && !showCredentialsModal && (
          <div style={{ marginBottom: 8, opacity: 0.8 }}>Loading...</div>
        )}
        {airlines.length > 0 && (
          <>
            <div style={{
              fontWeight: 'bold', marginBottom: 8, fontSize: 12,
              borderBottom: '1px solid rgba(255,255,255,0.3)', paddingBottom: 4
            }}>
              Brazil Airlines ({airlines.length})
            </div>
          {airlines.map((airline, index) => (
            <div
              key={airline.id || index}
              style={{
                padding: '4px 0',
                borderBottom: index < airlines.length - 1 ? '1px solid rgba(255,255,255,0.1)' : 'none'
              }}
            >
              <div style={{ fontWeight: 'bold' }}>{airline.name}</div>
              {(airline.iata || airline.icao) && (
                <div style={{ fontSize: 10, opacity: 0.8, marginTop: 2 }}>
                  {airline.iata && `IATA: ${airline.iata}`}
                  {airline.iata && airline.icao && ' | '}
                  {airline.icao && `ICAO: ${airline.icao}`}
                </div>
              )}
            </div>
          ))}
          </>
        )}
      </div>
    </div>
  );
}

const container = document.getElementById('root');
if (container) {
  const root = createRoot(container);
  root.render(<App />);
}
