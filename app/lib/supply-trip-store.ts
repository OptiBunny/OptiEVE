import { env } from 'cloudflare:workers';
import { EveError } from './eve';
import { parseTripAction, validTrips, type TripList } from './supply-trip-data';

type Stored = { revision: string | null; encrypted: string | null };
type Context = Stored & { corporation_id: number; scopes: string; history_epoch: string };
const maxBytes = 384 * 1024;
const maxTrips = 64;
const changed = () => new EveError('Your connection or pending trips changed. Reload Supply Manager before continuing.', 409);
const unavailable = () => new EveError('Pending trips could not be read or saved. Reload before planning another departure.', 503);
const full = () => new EveError('The pending trip list is full. Reconcile a departure before adding another.', 413);
const bytes = (value: string) => new TextEncoder().encode(value);

function encode(data: Uint8Array) {
  // Keep the argument count bounded and split on complete base64 triples.
  let result = '';
  for (let i = 0; i < data.length; i += 24576)
    result += btoa(String.fromCharCode(...data.subarray(i, i + 24576)));
  return result;
}
function decode(value: string) {
  const data = Uint8Array.from(atob(value), c => c.charCodeAt(0));
  if (encode(data) !== value) throw unavailable();
  return data;
}

// The random nonce and GCM tag serve as the stored revision. Clearing the
// last trip removes all ciphertext but still authenticates the empty state.
async function seal(trips: TripList['trips'], key: CryptoKey, additionalData: Uint8Array<ArrayBuffer>) {
  const plain = trips.length ? bytes(JSON.stringify(trips)) : new Uint8Array(0);
  if (plain.length > maxBytes) throw full();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, plain));
  return {
    revision: encode(iv) + '.' + encode(cipher.subarray(-16)),
    encrypted: trips.length ? encode(cipher.subarray(0, -16)) : null,
  };
}

async function open(row: Stored, key: CryptoKey, additionalData: Uint8Array<ArrayBuffer>): Promise<TripList['trips']> {
  if (row.revision === null && row.encrypted === null) return []; // No row yet.
  if (typeof row.revision !== 'string' || row.revision.length !== 41 ||
      (row.encrypted !== null && (typeof row.encrypted !== 'string' || !row.encrypted.length || row.encrypted.length > maxBytes * 4 / 3)))
    throw unavailable();
  const [nonce, tag] = row.revision.split('.');
  if (nonce.length !== 16 || tag?.length !== 24) throw unavailable();
  const iv = decode(nonce), mac = decode(tag);
  if (iv.length !== 12 || mac.length !== 16) throw unavailable();
  const body = row.encrypted === null ? new Uint8Array(0) : decode(row.encrypted);
  const cipher = new Uint8Array(body.length + mac.length);
  cipher.set(body);
  cipher.set(mac, body.length);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData }, key, cipher);
  if (row.encrypted === null) return [];
  const trips: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain));
  if (!validTrips(trips) || !trips.length || trips.length > maxTrips) throw unavailable();
  return trips;
}

export async function supplyTrips(user: string, raw: unknown): Promise<TripList> {
  if (!user) throw new EveError('Sign in before managing pending trips.', 401);
  const action = parseTripAction(raw);
  if (!action) throw new EveError('Check the selected inventory and departure details.');
  const { characterId, corporationId, inventory } = action;
  const owner = [user, characterId, corporationId, inventory];
  try {
    const { DB: db, EVE_TOKEN_KEY: secret } = env as unknown as { DB: D1Database; EVE_TOKEN_KEY: string };
    if (!db || !secret) throw unavailable();
    const read = () => db.prepare(
      'SELECT c.corporation_id,c.scopes,c.history_epoch,t.revision,t.encrypted FROM eve_connections c ' +
      'LEFT JOIN eve_supply_trips t ON t.user_id=c.user_id AND t.character_id=c.character_id ' +
      'AND t.corporation_id=c.corporation_id AND t.inventory=? WHERE c.user_id=? AND c.character_id=?'
    ).bind(inventory, user, characterId).first<Context>();
    const context = await read();
    if (!context) throw new EveError('Select a connected character.', 404);
    if (context.corporation_id !== corporationId) throw changed();
    const scopes: unknown = JSON.parse(context.scopes);
    if (typeof context.history_epoch !== 'string' || !Array.isArray(scopes) || !scopes.every(s => typeof s === 'string'))
      throw unavailable();
    const grant = inventory === 'character' ? 'esi-assets.read_assets.v1' : 'esi-assets.read_corporation_assets.v1';
    if (!scopes.includes(grant)) throw changed();

    const rawKey = Uint8Array.from(atob(secret), c => c.charCodeAt(0));
    if (rawKey.length !== 32) throw unavailable();
    const key = await crypto.subtle.importKey('raw', rawKey, 'AES-GCM', false, ['encrypt', 'decrypt']);
    const binding = bytes('supply-trips:v1:' + JSON.stringify(owner));
    // Reauthorizing invalidates old edits, including edits to a never-used
    // list. A newly authorized read can still decrypt this owner's trips.
    const guard = [user, characterId, corporationId, context.scopes, context.history_epoch];
    async function token(stored: string | null) {
      const data = bytes('supply-trip-revision:v1:' + JSON.stringify([...guard, inventory, stored]));
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
      return Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
    }

    let expected: Stored = context;
    let revision = await token(context.revision);
    const trips = await open(context, key, binding);
    if (action.operation !== 'list') {
      if (action.revision !== revision) throw changed();
      if (action.operation === 'report') {
        if (trips.some(trip => trip.id === action.trip.id)) throw changed();
        if (trips.length >= maxTrips) throw full();
        trips.push(action.trip);
      } else {
        const index = trips.findIndex(trip => trip.id === action.id);
        if (index < 0) throw changed();
        trips.splice(index, 1);
      }
      if (!validTrips(trips)) throw new EveError('Check the departure details.');
      expected = await seal(trips, key, binding);
      const connected = 'EXISTS (SELECT 1 FROM eve_connections WHERE user_id=? AND character_id=? AND corporation_id=? AND scopes=? AND history_epoch=?)';
      const write = context.revision === null
        ? db.prepare('INSERT INTO eve_supply_trips (user_id,character_id,corporation_id,inventory,revision,encrypted) ' +
          'SELECT ?,?,?,?,?,? WHERE ' + connected + ' ON CONFLICT(user_id,character_id,corporation_id,inventory) DO NOTHING')
          .bind(...owner, expected.revision, expected.encrypted, ...guard)
        : db.prepare('UPDATE eve_supply_trips SET revision=?,encrypted=? WHERE user_id=? AND character_id=? ' +
          'AND corporation_id=? AND inventory=? AND revision=? AND ' + connected)
          .bind(expected.revision, expected.encrypted, ...owner, context.revision, ...guard);
      const result = await write.run();
      if (!result.success) throw unavailable();
      if (result.meta.changes !== 1) throw changed();
      revision = await token(expected.revision);
    }
    const after = await read();
    if (!after || after.history_epoch !== context.history_epoch || after.scopes !== context.scopes ||
        after.corporation_id !== corporationId || after.revision !== expected.revision || after.encrypted !== expected.encrypted)
      throw changed();
    return { characterId, corporationId, inventory, revision, trips };
  } catch (error) {
    if (error instanceof EveError) throw error;
    throw unavailable();
  }
}
