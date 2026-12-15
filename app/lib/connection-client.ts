export type Character = { characterId: number; name: string; corporationId: number; scopes: string[] };
const corporationFeatureScopes = {
  contracts: 'esi-contracts.read_corporation_contracts.v1',
  industry: 'esi-industry.read_corporation_jobs.v1',
  projects: 'esi-corporations.read_projects.v1',
  blueprints: 'esi-corporations.read_blueprints.v1',
  facilities: 'esi-corporations.read_facilities.v1',
  structures: 'esi-corporations.read_structures.v1',
  extractions: 'esi-industry.read_corporation_mining.v1',
  freelance: 'esi-corporations.read_freelance_jobs.v1',
} as const;
export type CorporationFeature = { id: keyof typeof corporationFeatureScopes; label: string; scope: string; description: string };
export type ConnectionStatus = {
  configured: boolean;
  clientId: string | null;
  setupUrl: string;
  callbackUrl: string;
  characters: Character[];
  scopes: { character: string[]; corporation: string[] };
  corporationFeatures?: CorporationFeature[];
};
export type ConnectionAccessSelection = { corporation: boolean; corporationFeatures: string[] };
export type ReconnectReview = {
  clientId: string;
  characterId: number;
  name: string;
  scopes: string[];
  omittedScopeCount: number;
  grantSnapshot: string;
};

export function connectionAccessPreset(status: ConnectionStatus, preset: 'character' | 'all'): ConnectionAccessSelection {
  return { corporation: preset === 'all', corporationFeatures: preset === 'all' ? (status.corporationFeatures ?? []).map(feature => feature.id) : [] };
}

export function selectedConnectionScopes(status: ConnectionStatus, selection: ConnectionAccessSelection): string[] {
  const features = status.corporationFeatures ?? [];
  if (typeof selection.corporation !== 'boolean' || !Array.isArray(selection.corporationFeatures) ||
      new Set(selection.corporationFeatures).size !== selection.corporationFeatures.length ||
      selection.corporationFeatures.some(id => !features.some(feature => feature.id === id))) {
    throw new ConnectionResponseError('The read access selection has changed. Choose an access preset again.');
  }
  return [...new Set([...status.scopes.character, ...(selection.corporation ? status.scopes.corporation : []),
    ...features.filter(feature => selection.corporationFeatures.includes(feature.id)).map(feature => feature.scope)])];
}

export function reviewReconnect(status: ConnectionStatus, characterId: number): ReconnectReview {
  const character = status.characters.find(character => character.characterId === characterId);
  if (!identifier(characterId) || !character || !status.configured || !status.clientId) {
    throw new ConnectionResponseError('This character is no longer ready to reconnect. Reload connection status and try again.');
  }
  // The status catalogue comes from the server's explicit read allowlist. The
  // server independently derives the actual OAuth scopes; this is review only.
  const supported = selectedConnectionScopes(status, connectionAccessPreset(status, 'all'));
  const saved = [...new Set(character.scopes)].sort();
  const scopes = supported.filter(scope => saved.includes(scope));
  return { clientId: status.clientId, characterId, name: character.name, scopes, omittedScopeCount: saved.length - scopes.length, grantSnapshot: JSON.stringify(saved) };
}

export function reconnectReviewIsCurrent(status: ConnectionStatus, review: ReconnectReview): boolean {
  try {
    const current = reviewReconnect(status, review.characterId);
    return current.clientId === review.clientId && current.name === review.name && current.grantSnapshot === review.grantSnapshot &&
      current.omittedScopeCount === review.omittedScopeCount && JSON.stringify(current.scopes) === JSON.stringify(review.scopes);
  } catch { return false; }
}

export async function reconnectAuthorization(status: ConnectionStatus, review: ReconnectReview) {
  if (!reconnectReviewIsCurrent(status, review)) throw new ConnectionResponseError('This character’s permissions changed. Review its reconnect selection again.');
  if (!review.scopes.length) throw new ConnectionResponseError('No supported permissions remain for this character. Choose an access preset to continue.');
  // Compare the complete reviewed set without sending selectors for new grants.
  // Sort on code units so the browser and Worker agree regardless of locale.
  const snapshot = JSON.stringify([review.clientId, review.characterId, JSON.parse(review.grantSnapshot), [...review.scopes].sort()]);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(snapshot));
  const reviewDigest = btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return { reconnectCharacterId: review.characterId, reviewDigest };
}

const callbackErrors: Record<string, string> = {
  state_storage: 'The connection service could not load this sign-in. Please start again.',
  state_decryption: 'The saved sign-in could not be read. Please start again.',
  token_request: 'EVE’s authorization service could not complete the token exchange. Please try again.',
  token_response: 'EVE did not return a complete authorization. Please try again.',
  signing_keys: 'EVE’s signing keys could not be loaded. Please try again.',
  profile_request: 'The character profile could not be retrieved from EVE. Please try again.',
  profile_response: 'EVE returned an incomplete character profile. Please try again.',
  token_storage: 'The authorization could not be encrypted for storage. Please try again.',
  connection_storage: 'The connection could not be saved. Please try again.',
  expired: 'This sign-in expired or was already used. Start a fresh sign-in below.',
  verification: 'EVE returned an authorization that could not be verified. Start a fresh sign-in below.',
  permissions: 'EVE returned permissions that do not match this sign-in. Review your access selection and reconnect.',
  character_mismatch: 'EVE returned a different character. Reconnect again and choose the character you selected.',
  authorization: 'EVE authorization was not accepted. Start a fresh sign-in below.',
  service: 'An EVE or connection service request failed. Please try again.',
};

export function callbackError(reason: string | null): string {
  return reason !== null && Object.hasOwn(callbackErrors, reason)
    ? callbackErrors[reason]
    : 'EVE sign-in did not finish. Please try connecting again.';
}

export class ConnectionResponseError extends Error {
  constructor(message: string, readonly status = 0) { super(message); }
}

type DashboardWorkspace = 'overview' | 'reputation' | 'industry' | 'corporation';

function workspaceFailure(workspace: DashboardWorkspace, status: number, json: boolean): ConnectionResponseError {
  const subject = workspace === 'overview' ? 'your overview' : `${workspace} data`;
  const messages: Record<number, string> = {
    400: 'Check the selected character and view, then try again.',
    401: `Sign in to this private connector to load ${subject}.`,
    403: 'Access was denied. Review the character’s read permissions and any required corporation roles.',
    404: 'Reload connection status and check the selected character before trying again.',
    409: 'The connection changed. Reload connection status before trying again.',
    429: 'Too many requests. Wait before trying again.',
    504: `The ${workspace} service took too long to respond. Please try again.`,
  };
  const fallback = json ? `Could not load ${subject}. Please try again or review your connection.`
    : `The ${workspace} service returned an unreadable response. Please try again.`;
  return new ConnectionResponseError(messages[status] ?? fallback, status);
}

// These panels share a deadline and transport, but keep their own selection and result checks.
export async function readWorkspacePayload(workspace: DashboardWorkspace, args: unknown, signal: AbortSignal): Promise<unknown> {
  const path = workspace === 'overview' ? 'overview' : workspace === 'corporation' ? 'corporation-workspace' : 'character-workspace';
  const cancelled = () => new ConnectionResponseError(`${workspace[0].toUpperCase()}${workspace.slice(1)} request cancelled.`);
  if (signal.aborted) throw cancelled();
  const controller = new AbortController();
  let abort: () => void = () => {};
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => { controller.abort(); reject(controller.signal.reason); };
  });
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 75000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let complete = false;
  async function read() {
    const response = await fetch('/api/eve/' + path, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args),
    });
    const json = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json';
    // A transport may still deliver headers after the UI has stopped waiting.
    if (controller.signal.aborted || !response.ok || !response.body || !json) {
      void response.body?.cancel().catch(() => {});
      throw workspaceFailure(workspace, response.status, json && !response.ok);
    }
    reader = response.body.getReader();
    const limit = 4 * 1024 * 1024;
    let bytes = new Uint8Array(16384), size = 0;
    for (;;) {
      const part = await reader.read();
      controller.signal.throwIfAborted();
      if (part.done) { complete = true; break; }
      const required = size + part.value.byteLength;
      if (required > limit) throw new ConnectionResponseError(`The ${workspace} response was too large. Please try again.`);
      if (required > bytes.byteLength) {
        const expanded = new Uint8Array(Math.min(limit, Math.max(required, bytes.byteLength * 2)));
        expanded.set(bytes.subarray(0, size));
        bytes = expanded;
      }
      bytes.set(part.value, size);
      size = required;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))) as unknown;
  }
  try {
    const value = await Promise.race([read(), interrupted]);
    controller.signal.throwIfAborted();
    return value;
  } catch (error) {
    if (controller.signal.aborted) throw signal.aborted ? cancelled() : new ConnectionResponseError(`The ${workspace} service took too long to respond. Please try again.`);
    if (error instanceof ConnectionResponseError) throw error;
    if (reader) throw new ConnectionResponseError(`The ${workspace} service returned an unreadable response. Please try again.`);
    throw new ConnectionResponseError(`Could not reach the ${workspace} service. Please try again.`);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    if (reader) {
      if (!complete) void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}
function webUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; }
}
function identifier(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function connectionStatus(value: unknown): ConnectionStatus {
  if (!record(value) || typeof value.configured !== 'boolean' ||
      !(value.clientId === null || typeof value.clientId === 'string') ||
      !webUrl(value.setupUrl) || !webUrl(value.callbackUrl) ||
      !record(value.scopes) || !strings(value.scopes.character) || !strings(value.scopes.corporation) ||
      (value.corporationFeatures !== undefined && (!Array.isArray(value.corporationFeatures) || value.corporationFeatures.length > Object.keys(corporationFeatureScopes).length ||
        new Set(value.corporationFeatures.map(feature => record(feature) ? feature.id : null)).size !== value.corporationFeatures.length ||
        !value.corporationFeatures.every(feature => record(feature) && typeof feature.id === 'string' && Object.hasOwn(corporationFeatureScopes, feature.id) &&
          typeof feature.label === 'string' && feature.scope === corporationFeatureScopes[feature.id as CorporationFeature['id']] && typeof feature.description === 'string'))) ||
      !Array.isArray(value.characters) || new Set(value.characters.map(character => record(character) ? character.characterId : null)).size !== value.characters.length || !value.characters.every(character =>
        record(character) && identifier(character.characterId) && identifier(character.corporationId) &&
        typeof character.name === 'string' && strings(character.scopes))) {
    throw new ConnectionResponseError('The connection service returned an incomplete status. Please try again.');
  }
  return value as ConnectionStatus;
}

export function signInUrl(value: unknown, clientId: string, scopes: readonly string[]): string {
  if (record(value) && typeof value.url === 'string') {
    try {
      const url = new URL(value.url);
      const grants = url.searchParams.get('scope')?.split(' ') ?? [];
      if (url.origin === 'https://login.eveonline.com' && !url.username && !url.password &&
          url.pathname === '/v2/oauth/authorize' && url.searchParams.getAll('client_id').length === 1 &&
          url.searchParams.get('client_id') === clientId && url.searchParams.getAll('scope').length === 1 &&
          grants.length === scopes.length && scopes.length > 0 && scopes.every(scope => grants.includes(scope))) return url.href;
    } catch { /* Report a safe, actionable message below. */ }
  }
  throw new ConnectionResponseError('The connection service returned an unexpected sign-in address. Please try again.');
}

export async function connectionRequest(path: 'status' | 'config' | 'connect' | 'disconnect', body?: unknown): Promise<unknown> {
  const controller = new AbortController();
  const guidance = path === 'disconnect' ? 'The character and saved history may already have been removed from this app. Reload the page to check before trying again.'
    : path === 'config' ? 'The Client ID may already have been saved. Reload the page to check before trying again.'
    : path === 'connect' ? 'A sign-in may be pending. Reload the page before trying again.'
    : 'Please try again.';
  // A transport can ignore abort, including after it has sent the headers.
  let expire!: () => void;
  const deadline = new Promise<never>((_, reject) => {
    expire = () => { controller.abort(); reject(controller.signal.reason); };
  });
  const timer = setTimeout(expire, 15000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, complete = false;
  async function load() {
    const response = await fetch('/api/eve/' + path, {
      cache: 'no-store', signal: controller.signal, redirect: 'error',
      ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    if (controller.signal.aborted || (!response.ok && (response.status < 400 || response.status === 401 || response.status >= 500))) {
      try { void response.body?.cancel().catch(() => {}); } catch {}
      controller.signal.throwIfAborted();
      if (response.status === 401) throw new ConnectionResponseError('Sign in to this private connector to load your connection.', 401);
      throw new ConnectionResponseError(`The connection service is unavailable or returned an unreadable response. ${guidance}`, response.status);
    }
    let value: unknown;
    try {
      reader = response.body?.getReader();
      if (!reader) value = await response.json();
      else {
        const decoder = new TextDecoder('utf-8', { fatal: true });
        let text = '';
        while (true) {
          const part = await reader.read();
          controller.signal.throwIfAborted();
          if (part.done) { complete = true; break; }
          text += decoder.decode(part.value, { stream: true });
        }
        value = JSON.parse(text + decoder.decode());
      }
    } catch {
      throw new ConnectionResponseError(`The connection service returned an unreadable response. ${guidance}`, response.status);
    }
    if (!response.ok) {
      const message = record(value) && typeof value.error === 'string' && value.error.trim() && value.error.length <= 512
        ? value.error : `The request could not be completed. ${guidance}`;
      throw new ConnectionResponseError(message, response.status);
    }
    // A successful HTTP exchange alone cannot confirm a settings change or erasure.
    const confirmation = path === 'config' ? 'configured' : path === 'disconnect' ? 'disconnected' : null;
    if (confirmation && (!record(value) || !Object.hasOwn(value, confirmation) ||
        value[confirmation] !== true || Object.hasOwn(value, 'error'))) {
      throw new ConnectionResponseError(`The connection service did not confirm the change. ${guidance}`);
    }
    return value;
  }
  try {
    const value = await Promise.race([load(), deadline]);
    controller.signal.throwIfAborted();
    return value;
  } catch (error) {
    if (controller.signal.aborted) throw new ConnectionResponseError(`The connection service took too long to respond. ${guidance}`);
    if (error instanceof ConnectionResponseError) throw error;
    throw new ConnectionResponseError(`Could not reach the connection service. ${guidance}`);
  } finally {
    clearTimeout(timer);
    if (reader) {
      if (!complete) { try { void reader.cancel().catch(() => {}); } catch {} }
      try { reader.releaseLock(); } catch {}
    }
  }
}
