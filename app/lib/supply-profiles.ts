import { env } from 'cloudflare:workers';
import { EveError } from './eve';
import { supplyItems } from './supply-workspace';
import { checkSupplySettings, supplyAccess, type SupplyAction, type SupplyProfile, type SupplyProfiles } from './supply-settings';
import type { SupplyRequest } from './supply-types';

type Context = { character_id: number; corporation_id: number; scopes: string; history_epoch: string; selected: string | null };
type Row = { profile_id: string; revision: string; encrypted: string };
type Preferences = { name: string; settings: SupplyRequest };
const invalid = () => new EveError('Check the profile name, selection and settings.');
const changed = () => new EveError('Your connection or profile changed. Reload Supply Manager before continuing.', 409);
const token = (s: unknown) => typeof s === 'string' && /^[a-f0-9-]{36}$/.test(s);
const validName = (s: unknown): s is string => typeof s === 'string' && s.length <= 48 && s.trim().length > 0 &&
  /^[\p{L}\p{M}\p{N} ()_.-]+$/u.test(s);
const encode = (a: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(a)));
const decode = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const bytes = (s: string) => new TextEncoder().encode(s);

function parse(raw: unknown) {
  const x = raw as SupplyAction;
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw invalid();
  const keys = ['operation', 'characterId'];
  if (x.operation !== 'list' || x.characterId !== undefined) {
    if (!Number.isSafeInteger(x.characterId) || !x.characterId || x.characterId < 1) throw invalid();
  }
  if (x.operation === 'save' || x.operation === 'select' || x.operation === 'delete') {
    keys.push('id', 'revision');
    if ((x.operation !== 'save' || x.id !== undefined || x.revision !== undefined) && (!token(x.id) || !token(x.revision))) throw invalid();
    if (x.operation === 'save') {
      keys.push('name', 'settings');
      if (!validName(x.name)) throw invalid();
      const issue = checkSupplySettings(x.settings);
      if (issue) throw new EveError(issue);
      if (x.settings.characterId !== x.characterId) throw invalid();
    }
  } else if (x.operation !== 'list') throw invalid();
  if (Object.keys(x).some(k => !keys.includes(k))) throw invalid();
  return x;
}

// One selected profile per authenticated app user. The connection FK owns
// each encrypted record. Never substitute another character on an explicit read.
export async function supplyProfiles(user: string, raw: unknown): Promise<SupplyProfiles> {
  if (!user) throw new EveError('Sign in before managing supply profiles.', 401);
  const x = parse(raw);
  const { DB: db, EVE_TOKEN_KEY: secret } = env as unknown as { DB: D1Database; EVE_TOKEN_KEY: string };
  if (!db || !secret) throw new EveError('Supply profile storage is unavailable.', 503);
  const getContext = (id?: number) => db.prepare(
    'SELECT c.character_id,c.corporation_id,c.scopes,c.history_epoch,s.profile_id AS selected FROM eve_connections c ' +
    'LEFT JOIN eve_supply_selection s ON s.user_id=c.user_id AND s.character_id=c.character_id ' +
    'WHERE c.user_id=? AND (? IS NULL OR c.character_id=?) ORDER BY s.profile_id IS NULL,c.name,c.character_id LIMIT 1'
  ).bind(user, id ?? null, id ?? null).first<Context>();
  const context = await getContext(x.characterId);
  if (!context) throw new EveError('Select a connected character.', 404);
  const characterId = context.character_id;
  const scopes = JSON.parse(context.scopes);
  if (!Array.isArray(scopes) || !scopes.every(s => typeof s === 'string')) throw changed();
  const character = { characterId, corporationId: context.corporation_id, scopes };
  const key = await crypto.subtle.importKey('raw', decode(secret), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const binding = (id: string, revision: string) => bytes('supply:v1:' + JSON.stringify([user, characterId, id, revision]));
  const rows = async () => (await db.prepare(
    'SELECT profile_id,revision,encrypted FROM eve_supply_profiles WHERE user_id=? AND character_id=? ORDER BY rowid LIMIT 8'
  ).bind(user, characterId).all<Row>()).results;
  const open = async (row: Row): Promise<SupplyProfile> => {
    const { profile_id: id, revision, encrypted } = row;
    const unavailable = { id, revision, name: 'Unavailable profile', settings: null };
    if (encrypted.length > 32768) return unavailable;
    try {
      const [iv, data] = encrypted.split('.');
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(iv), additionalData: binding(id, revision) }, key, decode(data));
      const { name, settings } = JSON.parse(new TextDecoder().decode(plain)) as Preferences;
      if (!validName(name) || checkSupplySettings(settings) || !supplyAccess(settings, character)) return unavailable;
      return { id, revision, name, settings: { ...settings, otherOwnedOrdersReviewed: false } };
    } catch { return unavailable; }
  };

  if (x.operation !== 'list') {
    const id = x.id ?? crypto.randomUUID();
    const previous = x.id && (await rows()).find(r => r.profile_id === id && r.revision === x.revision);
    if (x.id && !previous) throw changed();
    const connected = 'EXISTS (SELECT 1 FROM eve_connections WHERE user_id=? AND character_id=? AND corporation_id=? AND scopes=? AND history_epoch=?)';
    const guard = [user, characterId, context.corporation_id, context.scopes, context.history_epoch];
    if (x.operation === 'delete') {
      const result = await db.prepare('DELETE FROM eve_supply_profiles WHERE user_id=? AND character_id=? AND profile_id=? AND revision=? AND ' + connected)
        .bind(user, characterId, id, x.revision, ...guard).run();
      // The composite key matches at most one profile. D1 includes the
      // cascaded selection in changes, while desktop SQLite counts only
      // the parent. Verify both records again in the response below.
      if (!result.success || ![1, 2].includes(result.meta.changes)) throw changed();
    } else {
      if (previous && !(await open(previous)).settings) throw changed();
      const writes: D1PreparedStatement[] = [];
      let revision = x.revision;
      if (x.operation === 'save') {
        if (!supplyAccess(x.settings, character)) throw changed();
        // Check the same recipe expansion as a read before replacing a usable
        // profile. Older profiles must remain editable after a catalog change.
        supplyItems(x.settings);
        revision = crypto.randomUUID();
        // Keep only explicit preferences. The review of open orders applies
        // to the current session and must never carry over to another one.
        const preferences = { name: x.name.trim(), settings: { ...x.settings, otherOwnedOrdersReviewed: false } };
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: binding(id, revision) },
          key, bytes(JSON.stringify(preferences)));
        const encrypted = encode(iv.buffer) + '.' + encode(cipher);
        writes.push(previous
          ? db.prepare('UPDATE eve_supply_profiles SET revision=?,encrypted=? WHERE user_id=? AND character_id=? AND profile_id=? AND revision=? AND ' + connected)
            .bind(revision, encrypted, user, characterId, id, previous.revision, ...guard)
          : db.prepare('INSERT INTO eve_supply_profiles (user_id,character_id,profile_id,revision,encrypted) SELECT ?,?,?,?,? WHERE ' + connected +
            ' AND (SELECT COUNT(*) FROM eve_supply_profiles WHERE user_id=? AND character_id=?) < 8')
            .bind(user, characterId, id, revision, encrypted, ...guard, user, characterId));
      }
      // A stale save cannot change the active selection. Both statements
      // run in the same D1 / desktop transaction.
      writes.push(db.prepare('INSERT INTO eve_supply_selection (user_id,character_id,profile_id) SELECT user_id,character_id,profile_id ' +
        'FROM eve_supply_profiles WHERE user_id=? AND character_id=? AND profile_id=? AND revision=? AND ' + connected +
        ' ON CONFLICT(user_id) DO UPDATE SET character_id=excluded.character_id,profile_id=excluded.profile_id')
        .bind(user, characterId, id, revision, ...guard));
      if ((await db.batch(writes)).some(result => result.meta.changes !== 1)) throw changed();
    }
  }
  const profiles = await Promise.all((await rows()).map(open));
  const after = await getContext(characterId);
  if (!after || after.history_epoch !== context.history_epoch || after.scopes !== context.scopes ||
      after.corporation_id !== context.corporation_id) throw changed();
  if (x.operation === 'delete' && (after.selected === x.id || profiles.some(p => p.id === x.id))) throw changed();
  return { characterId, selected: after.selected, profiles };
}
