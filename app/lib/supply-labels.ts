import type { SupplyHaul, SupplyResult, SupplyVolume } from './supply-types';

const quantityFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 12 });
export const quantity = (v: number | null) => v == null ? 'Unknown' : quantityFormat.format(v);
export const money = (s: string | null) => s == null ? 'Unknown' : s.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + ' ISK';
export function siteName(s: SupplyResult['selection'], id: number) {
  const roles = [
    id === s.factoryId && 'Factory', id === s.marketStationId && 'Market',
    s.reserveIds.includes(id) && 'Storage', id === s.stagingId && 'Staging',
    id === s.surplus?.saleStationId && id !== s.factoryId && 'Local sale',
  ].filter(Boolean);
  return (roles.join(' / ') || 'Site') + ' ' + id;
}
export function volume(v: SupplyVolume) {
  if (v === null) return 'Volume unknown';
  if (typeof v === 'string') {
    const [whole, fraction] = v.split('.');
    return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction ? '.' + fraction : '') + ' m³';
  }
  return v > 0 && v < 1e-12 ? '<0.000000000001 m³' : quantity(v) + ' m³';
}
export const keyOf = (row: SupplyHaul) => [row.from, row.to, row.typeId, row.division, row.purpose].join('/');
export const unitCount = (n: number) => quantity(n) + (n === 1 ? ' unit' : ' units');
function hangar(row: SupplyHaul, { selection: s, evidence }: SupplyResult) {
  if (row.division) return (row.to === s.factoryId ? 'Inbound' : 'Outbound') + ' · Division ' + row.division;
  if (s.inventory === 'character') return 'Item hangar';
  const working = evidence.items.find(i => i.typeId === row.typeId)?.stock.find(v => v.locationId === row.from)?.working;
  const divisions = working?.filter(p => p.quantity).map(p => p.division) ?? s.hangarDivisions;
  return divisions?.length ? 'Working · Division ' + divisions.join(', ') : 'Working hangar';
}

export function sourceOf(row: SupplyHaul, result: SupplyResult, units = row.quantity, deliveries = row.deliveries) {
  if (!deliveries) return hangar(row, result);
  const delivered = quantity(deliveries) + ' from deliveries';
  return units === deliveries ? delivered : hangar(row, result) + ' + ' + delivered;
}
