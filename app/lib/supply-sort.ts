import { decimal } from './supply-planner';
import type { SupplyHaul, SupplyMaterial } from './supply-types';

export type HaulColumn = 'priority' | 'name' | 'units' | 'volume' | 'low' | 'density' | 'total';
export type HaulSort = { column: HaulColumn; descending: boolean };

type Ratio = { n: bigint; d: bigint };
type Value = Ratio | null;
const urgencies: SupplyHaul['urgency'][] = ['Critical', 'High', 'Medium', 'Low', 'Storage replenishment'];
const names = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

function quote(s: string | null | undefined): Value {
  // Match the exact, positive cent strings accepted by the supply reader.
  if (typeof s !== 'string' || !/^(0|[1-9]\d{0,12})\.\d{2}$/.test(s)) return null;
  const n = BigInt(s.replace('.', ''));
  return n > 0n && n <= 100_000_000_000_000n ? { n, d: 100n } : null;
}

function unitSize(value: number | null | undefined): Value {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1e12) return null;
  const { n, exp } = decimal(value);
  return exp < 0 ? { n, d: 10n ** BigInt(-exp) } : { n: n * 10n ** BigInt(exp), d: 1n };
}

// Group the integer part without converting either side to a floating-point
// number. Only the displayed density can require rounding.
function display(value: Value, money: boolean) {
  if (!value) return 'Unknown';
  const { n, d } = value;
  let places = money ? 2 : String(d).length - 1; // Volume denominators are powers of ten.
  if (money && n > 0n && n * 100n < d) {
    // Keep at least six significant digits for a positive sub-cent rate.
    places = String(d).length - String(n).length + 6;
  }
  const scale = 10n ** BigInt(places);
  const rounded = (n * scale + d / 2n) / d;
  const whole = String(rounded / scale).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  if (!places) return whole;
  const fraction = String(rounded % scale).padStart(places, '0').replace(/0+$/, '').padEnd(money ? 2 : 0, '0');
  return whole + (fraction ? '.' + fraction : '');
}

/** Sort a copy of the displayed rows. Packing decisions and the original
 * planner order are unchanged, including when a partial stack is displayed. */
export function sortHauls(
  rows: { row: SupplyHaul; units: number }[], items: SupplyMaterial[], sort: HaulSort,
) {
  const materials = new Map<number, SupplyMaterial | null>();
  for (const item of items) {
    if (Number.isSafeInteger(item.typeId) && item.typeId > 0)
      materials.set(item.typeId, materials.has(item.typeId) ? null : item);
  }
  const values = rows.map(({ row, units }) => {
    const item = materials.get(row.typeId);
    const price = item?.lowestSell ?? null;
    const low = quote(price), size = unitSize(item?.volumeM3);
    const count = Number.isSafeInteger(units) && units >= 0 && units <= 1e12 ? { n: BigInt(units), d: 1n } : null;
    const volume = size && count && { n: size.n * count.n, d: size.d };
    const total = low && count && { n: low.n * count.n, d: low.d };
    const density = low && size && { n: low.n * size.d, d: low.d * size.n };
    return { row, units, size, price: low ? price : null, keys: { units: count, volume, low, density, total } };
  });
  const { column, descending } = sort;
  const direction = descending ? -1 : 1;
  // Priority ascending restores the planner's full ordering, including all
  // purpose and route tie breakers. Reverse just the urgency buckets.
  if (column !== 'priority' || descending) values.sort((a, b) => {
    if (column === 'priority') {
      return urgencies.indexOf(b.row.urgency) - urgencies.indexOf(a.row.urgency);
    }
    if (column === 'name') return direction * names.compare(a.row.name, b.row.name);
    const left = a.keys[column], right = b.keys[column];
    if (!left || !right) return Number(!left) - Number(!right);
    const difference = left.n * right.d - right.n * left.d;
    return difference === 0n ? 0 : difference > 0n ? direction : -direction;
  });
  return values.map(({ row, units, size, price, keys }) => ({
    row, units, price, unitVolume: display(size, false), volume: display(keys.volume, false), low: display(keys.low, true),
    density: display(keys.density, true), total: display(keys.total, true),
  }));
}
