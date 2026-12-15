import { once } from 'node:events';
import { createServer } from 'node:http';

export const callbackUrl = 'http://127.0.0.1:46731/eve/callback';
const callback = new URL(callbackUrl);
const authorize = 'https://login.eveonline.com/v2/oauth/authorize?';
const digest = /^[A-Za-z0-9_-]{43}$/;

// Only the shared service chooses scopes and creates state. The browser boundary
// accepts its canonical serialization, never a renderer-supplied navigation.
function signInState(url) {
  if (typeof url !== 'string' || url.length > 8192 || !url.startsWith(authorize)) return;
  const fields = new URLSearchParams(url.slice(authorize.length));
  const scopes = (fields.get('scope') ?? '').split(' ');
  const state = fields.get('state');
  if (url !== authorize + fields.toString() || fields.size !== 7 ||
      fields.get('response_type') !== 'code' || fields.get('redirect_uri') !== callbackUrl ||
      !/^\b[A-Za-z0-9_-]{16,128}\b$/.test(fields.get('client_id')) ||
      !digest.test(state) || !digest.test(fields.get('code_challenge')) ||
      fields.get('code_challenge_method') !== 'S256' ||
      scopes.length !== new Set(scopes).size ||
      !scopes.every(scope => /^esi\.(?:activity|cosmetic)\.char:read$/.test(scope) ||
        /^esi-(?:[a-z]+\.read_[a-z_]+|planets\.manage_planets|search\.search_structures|markets\.structure_markets)\.v1$/.test(scope))) return;
  return state;
}

function readCallback(request, state) {
  const { headers, url } = request;
  const path = callback.pathname + '?';
  if (request.method !== 'GET' || headers.host !== callback.host ||
      request.headersDistinct.host?.length !== 1 || headers['transfer-encoding'] !== undefined ||
      (headers['content-length'] !== undefined && headers['content-length'] !== '0') ||
      !url.startsWith(path) || url.length > 13 * 1024) return;
  const query = url.slice(path.length);
  if (/[?#]|%(?![\da-f]{2})/i.test(query)) return;
  const fields = new URLSearchParams(query);
  if (fields.get('state') !== state || fields.size !== query.split('&').length) return;
  const code = fields.get('code');
  const error = fields.get('error');
  if (fields.size === 2 && code && /^[!-~]{1,4096}$/.test(code)) {
    return callbackUrl + '?' + new URLSearchParams({ code, state });
  }
  if (error && /^[a-z][a-z0-9_]{0,63}$/.test(error) &&
      (fields.size === 2 || (fields.size === 3 && fields.has('error_description')))) {
    // The shared callback cancels this state. Discard provider-authored prose.
    return callbackUrl + '?' + new URLSearchParams({ error, state });
  }
}

export async function beginSignIn(url, openExternal, complete, onFailure, onExpired = onFailure) {
  const state = signInState(url);
  if (!state) throw new Error('Invalid EVE sign-in request.');
  let active = true;
  let deadline;
  let opening;
  const server = createServer({
    maxHeaderSize: 16 * 1024, headersTimeout: 5000, requestTimeout: 5000,
    connectionsCheckingInterval: 1000,
  }, (request, response) => {
    const result = active && readCallback(request, state);
    response.writeHead(result ? 200 : 400, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff', Connection: 'close',
    });
    if (!result) return response.end('Invalid sign-in request.');
    // Claim once before yielding, including when a browser responds during launch.
    stop();
    response.once('close', () => server.closeAllConnections());
    response.end('Return to OptiEVE to check the sign-in result. You can close this tab.');
    void deliver(result);
  });
  server.maxConnections = 8;
  server.maxRequestsPerSocket = 1;
  server.maxHeadersCount = 0; // Inspect all Host fields within the byte limit.
  server.setTimeout(5000);

  function stop() {
    active = false;
    clearTimeout(deadline);
    server.close();
  }
  function cancel() {
    if (!active) return;
    stop();
    server.closeAllConnections();
  }
  function fail(notify) {
    if (!active) return;
    cancel();
    notify();
  }
  async function deliver(result) {
    try { await opening; } catch { return; } // Launch errors are reported by beginSignIn.
    try { await complete(result); } catch { onFailure(); }
  }

  let launchTimeout;
  try {
    server.listen({ host: callback.hostname, port: Number(callback.port), exclusive: true });
    await once(server, 'listening');
    server.on('error', () => fail(onFailure));
    // The shared service has already created the ten-minute sign-in state.
    // Waiting for the default browser must not extend the listener lifetime.
    deadline = setTimeout(() => fail(onExpired), 600000);
    opening = Promise.race([
      openExternal(url),
      new Promise((_, reject) => { launchTimeout = setTimeout(reject, 30000); }),
    ]);
    await opening;
    return cancel;
  } catch {
    cancel();
    throw new Error('Could not start EVE sign-in. Check the browser and local callback port.');
  } finally {
    clearTimeout(launchTimeout);
  }
}
