import { GET, POST } from '../app/api/eve/[...path]/route.ts';
import { GET as callback } from '../app/eve/callback/route.ts';
import { readRequestBody } from '../app/lib/request-body.ts';
import { beginSignIn } from './loopback.mjs';
import { env } from './runtime.mjs';

// The HTTPS origin below is internal to the shared handler. No site or API
// listens there. Only the isolated renderer can use the custom protocol.
export const localOrigin = 'optieve://app';
const serviceOrigin = 'https://desktop.optieve.invalid';
const denied = () => Response.json({ error: 'Desktop request unavailable.' }, { status: 403 });

export function createService({ database, tokenKey, capability, browser, navigate }) {
  const localUser = 'local-profile';
  // The return listener belongs to this process. A prior sign-in cannot
  // resume, including when a previous run ended without a shutdown event.
  try {
    database.clearPendingSignIns(localUser);
    // The launcher already owns this profile's single-instance lock.
    // No earlier process can finish a refresh in this database now.
    database.clearInterruptedRefreshes(localUser);
  } catch (error) { database.close(); throw error; }
  Object.assign(env, { DB: database, EVE_TOKEN_KEY: tokenKey, EVE_SITE_ORIGIN: serviceOrigin });
  const identity = { 'oai-authenticated-user-id': localUser };
  const lifetime = new AbortController();
  let pending;
  let active;
  const revoke = url => callback(new Request(serviceOrigin + '/eve/callback?error=access_denied&state=' +
    encodeURIComponent(new URL(url).searchParams.get('state')), { headers: identity }));

  async function launch(url) {
    if (!pending || pending !== url || active) return denied();
    const flow = { url: pending };
    pending = undefined;
    active = flow;
    const failed = reason => {
      if (active !== flow) return;
      active = undefined;
      void revoke(flow.url).catch(() => {});
      navigate(reason === 'expired' ? '/?eve=failed&reason=expired' : '/?eve=failed');
    };
    try {
      flow.cancel = await beginSignIn(flow.url, browser, async received => {
        if (active !== flow) return;
        flow.completing = true;
        const response = await callback(new Request(received, { headers: identity }));
        const destination = response.headers.get('Location');
        if (!destination?.startsWith('/?eve=')) throw new Error('Unexpected sign-in result.');
        if (active === flow) {
          active = undefined;
          navigate(destination);
        }
      }, failed, () => failed('expired'));
      if (active !== flow) flow.cancel();
      return Response.json({ started: true });
    } catch {
      active = undefined;
      await revoke(flow.url);
      return denied();
    }
  }

  async function handle(request) {
    if (lifetime.signal.aborted) return denied();
    const url = new URL(request.url);
    const path = url.pathname;
    const origin = request.headers.get('origin');
    if (url.href !== localOrigin + path || (origin !== null && origin !== localOrigin) ||
        !capability || request.headers.get('x-optieve-session') !== capability) return denied();
    if (request.method === 'GET' && path === '/api/eve/status') {
      return GET(new Request(serviceOrigin + path, { headers: identity }));
    }
    if (request.method !== 'POST') return denied();
    if (path === '/session/start') return launch(await readRequestBody(request, 8192));
    if (path === '/session/cancel') {
      if (!active?.cancel || active.completing) return denied();
      const flow = active;
      active = undefined;
      flow.cancel();
      await revoke(flow.url);
      return Response.json({ cancelled: true });
    }
    if (!path.startsWith('/api/eve/') || request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
      return denied();
    }
    const connect = path === '/api/eve/connect';
    if (connect && active) return denied();
    const result = await POST(new Request(serviceOrigin + path, {
      method: 'POST', headers: { ...identity, origin: serviceOrigin, 'content-type': 'application/json' },
      body: request.body, duplex: 'half', signal: AbortSignal.any([request.signal, lifetime.signal]),
    }));
    if (connect && result.ok) {
      const data = await result.json();
      pending = data.url;
      return Response.json(data, { headers: result.headers });
    }
    // A desktop profile has no web session to renew. Direct expired EVE
    // grants back to Connections rather than offering ChatGPT authentication.
    if (result.status === 401) {
      // The wallet client ignores provider error bodies. Keep a revoked grant
      // distinct from a concurrent history edit and the storage limit.
      const headers = new Headers({ 'Cache-Control': 'no-store' });
      if (path === '/api/eve/wallet-history') headers.set('x-optieve-wallet-history', 'reconnect');
      return Response.json({error: 'Reconnect the character under Connections.'}, { status: 409, headers });
    }
    return result;
  }

  return {
    handle,
    busy: () => Boolean(active),
    close() {
      if (lifetime.signal.aborted) return;
      lifetime.abort();
      active?.cancel?.();
      pending = active = undefined;
      try { database.clearPendingSignIns(localUser); }
      catch { /* Retry before serving any requests at next launch. */ }
      finally { database.close(); }
    },
  };
}
