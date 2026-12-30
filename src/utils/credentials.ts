// OpenSky switched to OAuth2 client-credentials on 2026-03-18; Basic auth with
// username/password is rejected. The client secret is held in memory only and
// exchanged for a 30-minute access token when needed.
// Keycloak allows the deployed origins but answers 403 "Invalid origin" for
// localhost, so dev keeps the vite proxy rule in vite.config.js and prod calls
// the auth server directly.

const KEYCLOAK_TOKEN_URL = 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token';
const CREDENTIAL_TTL_MS = 24 * 60 * 60 * 1000;
const TOKEN_REFRESH_MARGIN_MS = 30 * 1000;

function tokenEndpoint(): string {
  const host = typeof location === 'undefined' ? '' : location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '' ? '/api/auth-token' : KEYCLOAK_TOKEN_URL;
}

export interface OpenSkyClientCredentials {
  clientId: string;
  clientSecret: string;
}

let credentials: (OpenSkyClientCredentials & { loadedAt: number }) | null = null;
let accessToken: { token: string; expiresAt: number } | null = null;

function firstString(source: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

export function parseCredentialsFile(text: string): OpenSkyClientCredentials {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('The selected file is not valid JSON.');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Expected a JSON object with OpenSky client credentials.');
  }

  const record = raw as Record<string, unknown>;
  const nested = record.opensky && typeof record.opensky === 'object'
    ? record.opensky as Record<string, unknown>
    : null;
  const source = { ...record, ...(nested || {}) };

  const clientId = firstString(source, ['clientId', 'client_id']);
  const clientSecret = firstString(source, ['clientSecret', 'client_secret']);
  if (!clientId || !clientSecret) {
    throw new Error('The file has no clientId / clientSecret. Download it from OpenSky > My account > API clients.');
  }

  return { clientId, clientSecret };
}

export function setCredentials(creds: OpenSkyClientCredentials): void {
  credentials = { ...creds, loadedAt: Date.now() };
  accessToken = null;
}

export function hasCredentials(): boolean {
  return !!credentials && Date.now() - credentials.loadedAt < CREDENTIAL_TTL_MS;
}

export function clearCredentials(): void {
  credentials = null;
  accessToken = null;
}

export function invalidateAccessToken(): void {
  accessToken = null;
}

export async function getAccessToken(force = false): Promise<string> {
  if (!credentials) throw new Error('No credentials loaded — select the OpenSky credentials file.');
  if (Date.now() - credentials.loadedAt >= CREDENTIAL_TTL_MS) {
    clearCredentials();
    throw new Error('Credentials are older than 24 h — select the credentials file again.');
  }

  if (!force && accessToken && Date.now() < accessToken.expiresAt) return accessToken.token;

  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: credentials.clientId,
    client_secret: credentials.clientSecret
  });

  let response: Response;
  try {
    response = await fetch(tokenEndpoint(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    });
  } catch {
    throw new Error('Could not reach the OpenSky auth server — check your connection and try again.');
  }

  const payload = await response.json().catch(() => null) as { access_token?: string; expires_in?: number; error?: string; error_description?: string } | null;

  if (!response.ok || !payload?.access_token) {
    accessToken = null;
    const reason = payload?.error_description || payload?.error || `HTTP ${response.status}`;
    // A 5xx here is our proxy or the auth server failing, not a bad client file.
    throw new Error(response.status >= 500
      ? `The OpenSky auth server failed: ${reason}`
      : `OpenSky rejected these credentials: ${reason}`);
  }

  const expiresIn = Number(payload.expires_in) || 1800;
  accessToken = {
    token: payload.access_token,
    expiresAt: Date.now() + expiresIn * 1000 - TOKEN_REFRESH_MARGIN_MS
  };
  return accessToken.token;
}
