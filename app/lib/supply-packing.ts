import { decimal, volumeDecimal } from './supply-planner';
import type { SupplyEvidence, SupplyLeg, SupplyItem, SupplyMaterial } from './supply-types';

export function navigationAt(n: SupplyEvidence['navigation'], now: number) {
  const validUntil = (stamp: string | null | undefined) => {
    const time = stamp ? Date.parse(stamp) : 0;
    return time > now ? time : null;
  };
  const location = validUntil(n?.locationExpires), ship = validUntil(n?.shipExpires);
  const hold = location && ship && n?.status === 'docked' ? validUntil(n.hold?.expires) : null;
  return {
    status: location && n ? n.status : 'unknown',
    dock: location && n?.status === 'docked' ? n.dockId : null,
    ship: ship && n ? n.shipId : null,
    locationExpires: location,
    shipExpires: ship,
    hold: hold ? n?.hold : undefined,
    expires: Math.min(location ?? Infinity, ship ?? Infinity, hold ?? Infinity),
  };
}

// Read the typed decimal directly. Converting to a floating-point number
// first can round a hold just below an exact fit up to the next unit.
export function validFreeSpace(value: string) {
  if (typeof value !== 'string' || !/^(?:\d{1,13}(?:\.\d{1,12})?|\.\d{1,12})$/.test(value)) return false;
  const { n, exp } = decimal(value);
  return n <= 10n ** BigInt(12 - exp);
}

type PackingItem = SupplyItem & Partial<Pick<SupplyMaterial, 'lowestSell' | 'sellAsOf' | 'marketExpires'>>;
type CargoBudget = { limitISK: string; aboardISK: string };

function cargoCents(text: string) {
  if (typeof text !== 'string' || !/^(?:\d{1,13}(?:\.\d{1,2})?|\.\d{1,2})$/.test(text)) return null;
  const { n, exp } = decimal(text);
  const cents = n * 10n ** BigInt(2 + exp);
  return cents <= 100_000_000_000_000n ? cents : null;
}

export function validCargoValue(text: string) {
  return cargoCents(text) !== null;
}

function isk(cents: bigint) {
  return String(cents / 100n) + '.' + String(cents % 100n).padStart(2, '0');
}

function timestamp(stamp?: string | null) {
  if (typeof stamp !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(stamp)) return NaN;
  const parsed = Date.parse(stamp);
  const canonical = stamp.length === 20 ? stamp.slice(0, -1) + '.000Z' : stamp;
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === canonical ? parsed : NaN;
}

// The view checks freshness against its clock. Here the observation must
// have a valid interval and the exact positive quote supplied by that view.
function sellCents(item: PackingItem) {
  const price = item.lowestSell;
  if (typeof price !== 'string' || !/^(?:0|[1-9]\d{0,12})\.\d{2}$/.test(price) ||
      !(timestamp(item.sellAsOf) < timestamp(item.marketExpires))) return null;
  return cargoCents(price) || null;
}

/** The planner already ranks and divides physical stacks by final destination.
 * Never reload an onward preview, a return pickup, or a separately shown surplus. */
export function packLeg(leg: SupplyLeg, items: PackingItem[], free: string, budget?: CargoBudget) {
  if (!validFreeSpace(free)) throw new RangeError('Check the free cargo space.');
  let allowance = 0n, overLimit = false;
  if (budget !== undefined) {
    const limit = cargoCents(budget?.limitISK), aboard = cargoCents(budget?.aboardISK);
    if (!limit || aboard === null) throw new RangeError('Check the cargo value limit and value already aboard.');
    overLimit = aboard > limit;
    allowance = overLimit ? 0n : limit - aboard;
  }
  let unspent = allowance;
  const hold = decimal(free);
  const materials = new Map(items.map(item => [item.typeId, item.volumeM3]));
  const prices = new Map<number, bigint | null>();
  if (budget) for (const item of items) {
    // Conflicting records for a type cannot establish a trusted quote.
    prices.set(item.typeId, prices.has(item.typeId) ? null : sellCents(item));
  }
  const units = leg.available.map(row => {
    const volume = materials.get(row.typeId);
    return volume && Number.isFinite(volume) && volume > 0 ? decimal(volume) : null;
  });
  const places = -Math.min(0, hold.exp, ...units.map(unit => unit?.exp ?? 0));
  const scale = (value: typeof hold) => value.n * 10n ** BigInt(value.exp + places);
  const initial = scale(hold);
  let remaining = initial;
  const totals = new Map<string, number>();
  const lines = leg.available.map((row, i) => {
    const unit = units[i], size = unit && scale(unit);
    if (!Number.isSafeInteger(row.quantity) || row.quantity < 0 || row.quantity > 1e12) throw new RangeError('Check the pickup quantity.');
    const count = BigInt(row.quantity);
    const fit = size ? remaining / size : 0n;
    let take = fit < count ? fit : count;
    const price = prices.get(row.typeId);
    let valueLimited = false;
    if (budget) {
      const affordable = price ? unspent / price : 0n;
      if (take > affordable) {
        valueLimited = !!price;
        take = affordable;
      }
      unspent -= take * (price ?? 0n);
    }
    const volume = take * (size ?? 0n);
    remaining -= volume;
    if (take) totals.set(row.name, (totals.get(row.name) ?? 0) + Number(take));
    return {
      row, load: Number(take), left: row.quantity - Number(take),
      volume: size ? volumeDecimal(volume, places) : null,
      deliveries: Math.max(0, Number(take) - (row.quantity - row.deliveries)),
      ...(budget && !price ? { unpriced: true as const } : {}),
      ...(valueLimited ? { valueLimited: true as const } : {}),
    };
  });
  return {
    lines, used: volumeDecimal(initial - remaining, places), free: volumeDecimal(remaining, places),
    ...(budget ? { budget: { loadISK: isk(allowance - unspent), remainingISK: isk(unspent), overLimit } } : {}),
    clipboard: [...totals].map(([name, count]) => name + '\t' + count).join('\n'),
  };
}
