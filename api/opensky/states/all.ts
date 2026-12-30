// Edge runtime: Vercel's Node functions (iad1 and fra1 both) could not reach
// opensky-network.org within 8 s, so the proxy runs on the edge network instead,
// whose egress is not an AWS range. Token forwarding is unchanged.
export const config = { runtime: 'edge' };

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type'
};

export default async function handler(req: Request) {
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 200, headers: CORS });
  }

  const incoming = new URL(req.url);
  const query = incoming.search || '';

  if (incoming.searchParams.get('debug')) {
    const out: Record<string, string> = {};
    for (const u of ['https://api.github.com/zen', 'https://httpbin.org/get', 'https://opensky-network.org/', 'https://opensky-network.org/api/states/all?lamin=4&lomin=-60&lamax=5&lomax=-59']) {
      try {
        const r = await fetch(u, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
        const body = await r.text().catch(() => '');
        out[u] = `HTTP ${r.status} ct=${r.headers.get('content-type') || '-'} head=${body.slice(0, 60).replace(/\s+/g, ' ')}`;
      } catch (e: any) {
        out[u] = `ERR ${e.name || '?'}: ${String(e.message || e).slice(0, 120)}`;
      }
    }
    return new Response(JSON.stringify(out, null, 2), { headers: { ...CORS, 'Content-Type': 'application/json' } });
  }

  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    // OpenSky only accepts OAuth2 bearer tokens since 2026-03-18. The browser
    // mints the token from the picked credentials file; we forward it untouched.
    const auth = req.headers.get('authorization');
    if (auth) headers['Authorization'] = auth;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    let upstream: Response;
    try {
      upstream = await fetch(`https://opensky-network.org/api/states/all${query}`, {
        method: 'GET',
        headers,
        signal: controller.signal
      });
    } finally {
      clearTimeout(timeout);
    }

    const text = await upstream.text();
    try {
      JSON.parse(text);
    } catch {
      console.error('[OpenSky Edge] Non-JSON response:', text.slice(0, 200));
      return new Response(JSON.stringify({ error: 'OpenSky returned non-JSON response' }), {
        status: 502,
        headers: { ...CORS, 'Content-Type': 'application/json' }
      });
    }

    return new Response(text, {
      status: upstream.status,
      headers: { ...CORS, 'Content-Type': 'application/json' }
    });
  } catch (error: any) {
    if (error.name === 'AbortError') {
      console.error('[OpenSky Edge] Upstream timed out after 25s');
      return new Response(JSON.stringify({
        error: 'OpenSky API request timed out',
        message: 'The API took too long to respond. Try again shortly.'
      }), { status: 504, headers: { ...CORS, 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({ error: 'Proxy error', message: String(error.message || error), name: error.name, stack: String(error.stack || '').slice(0, 600) }), {
      status: 500,
      headers: { ...CORS, 'Content-Type': 'application/json' }
    });
  }
}
