import type { SupplyRequest } from './supply-types';
import type { Departure } from './supply-transit';

// A snapshot number is local to one renderer. It must never cross a restart.
export type TripScope = Pick<SupplyRequest, 'characterId' | 'corporationId' | 'inventory'>;
export type SavedTrip = Omit<Departure, 'snapshot'> & { id: string };
export type TripList = TripScope & { revision: string; trips: SavedTrip[] };
export type TripAction = TripScope & (
  { operation: 'list' } |
  { operation: 'report'; revision: string; trip: SavedTrip } |
  { operation: 'clear'; revision: string; id: string }
);

export function tripScope({ characterId, corporationId, inventory }: TripScope): TripScope {
  return { characterId, corporationId, inventory };
}
const object = (v: unknown, keys: string) => !!v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).every(key => keys.split(' ').includes(key));
const positive = (n: unknown, max = Number.MAX_SAFE_INTEGER): n is number =>
  Number.isSafeInteger(n) && Number(n) > 0 && Number(n) <= max;
const uid = (v: unknown) => typeof v === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const revision = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const amount = (v: unknown) => typeof v === 'string' && /^(0|[1-9]\d{0,12})(\.\d{1,2})?$/.test(v) &&
  Number(v) > 0 && Number(v) <= 1e12;
const validScope = (v: TripScope) => positive(v.characterId) && positive(v.corporationId) &&
  (v.inventory === 'character' || v.inventory === 'corporation');

function validTrip(value: unknown): value is SavedTrip {
  const t = value as SavedTrip;
  if (!object(t, 'id from to ships limit destinations manifest') || !uid(t.id) ||
      !positive(t.from) || !positive(t.to) || t.from === t.to || !positive(t.ships, 999999999) ||
      (t.limit !== undefined && !amount(t.limit)) || !Array.isArray(t.destinations) || t.destinations.length > 10 ||
      !t.destinations.every(id => positive(id) && id !== t.from) ||
      new Set(t.destinations).size !== t.destinations.length) return false;
  const m = t.manifest;
  if (m === undefined) return true;
  if (t.ships !== 1 || !object(m, 'entries used loadISK') || !Array.isArray(m.entries) ||
      !m.entries.length || m.entries.length > 384 || typeof m.used !== 'string' ||
      !/^(0|[1-9]\d{0,12})(\.\d{1,324})?$/.test(m.used) || !(Number(m.used) > 0 && Number(m.used) <= 1e12) ||
      (t.limit === undefined ? m.loadISK !== undefined : !amount(m.loadISK) || Number(m.loadISK) > Number(t.limit))) return false;
  const keys = new Set<string>();
  for (const e of m.entries) {
    if (!object(e, 'key typeId name quantity to division deliveries') || !positive(e.typeId) ||
        typeof e.name !== 'string' || !e.name.trim() || e.name.length > 256 ||
        /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(e.name) || !t.destinations.includes(e.to) ||
        !positive(e.quantity, 1e12) || !Number.isSafeInteger(e.deliveries) || e.deliveries < 0 || e.deliveries > e.quantity ||
        (e.division !== undefined && !positive(e.division, 7)) || typeof e.key !== 'string' || keys.has(e.key)) return false;
    const prefix = [t.from, e.to, e.typeId, e.division, ''].join('/');
    if (!e.key.startsWith(prefix) || !['', 'finished', 'surplus', 'local sale'].includes(e.key.slice(prefix.length))) return false;
    keys.add(e.key);
  }
  return true;
}

export function validTrips(raw: unknown): raw is SavedTrip[] {
  return Array.isArray(raw) && raw.length <= 64 && raw.every(validTrip) && new Set(raw.map(t => t.id)).size === raw.length;
}

export function parseTripAction(raw: unknown): TripAction | null {
  const x = raw as TripAction;
  const base = 'operation characterId corporationId inventory';
  if (!x || !validScope(x)) return null;
  if (x.operation === 'list') return object(x, base) ? x : null;
  if (!revision(x.revision)) return null;
  if (x.operation === 'clear') return object(x, base + ' revision id') && uid(x.id) ? x : null;
  return x.operation === 'report' && object(x, base + ' revision trip') && validTrip(x.trip) ? x : null;
}

export function matchesTrips(raw: unknown, action: TripAction): raw is TripList {
  const list = raw as TripList;
  return object(raw, 'characterId corporationId inventory revision trips') &&
    list.characterId === action.characterId && list.corporationId === action.corporationId &&
    list.inventory === action.inventory && revision(list.revision) && validTrips(list.trips) &&
    (action.operation === 'list' || list.revision !== action.revision &&
      (action.operation === 'clear' ? !list.trips.some(t => t.id === action.id) : list.trips.some(t => t.id === action.trip.id)));
}
