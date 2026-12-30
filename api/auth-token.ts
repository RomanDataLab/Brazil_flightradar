// Exchanges OpenSky OAuth2 client credentials for a short-lived access token.
// Same-origin endpoint so the browser never depends on the auth server's CORS
// policy. In dev, vite.config.js proxies this path straight to OpenSky.
// The request body is form-encoded exactly as OpenSky expects it.

const TOKEN_URL = 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token';
const REQUIRED_FIELDS = ['grant_type', 'client_id', 'client_secret'];

function setCorsHeaders(res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

export default async function handler(req: any, res: any) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'method_not_allowed' });
  }

  const form = new URLSearchParams(req.body || {});
  const missing = REQUIRED_FIELDS.filter(field => !form.get(field));
  if (missing.length) {
    // Never log the body: it carries the client secret.
    return res.status(400).json({ error: 'invalid_request', missing });
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    let upstream: Response;
    try {
      upstream = await fetch(TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: controller.signal
      });
    } finally {
      clearTimeout(timeout);
    }

    const payload = await upstream.json().catch(() => null);

    if (!payload) {
      return res.status(502).json({ error: 'auth_server_unreachable' });
    }

    // OpenSky answers with error / error_description on rejection.
    return res.status(upstream.status).json(payload);
  } catch (error: any) {
    if (error.name === 'AbortError') {
      return res.status(504).json({ error: 'auth_server_timeout' });
    }
    return res.status(502).json({ error: 'auth_server_unreachable' });
  }
}
