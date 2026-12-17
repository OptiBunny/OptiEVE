import type { SupplyHaul, SupplyLeg, SupplyPlan, SupplyResult } from './supply-types';
import type { packLeg } from './supply-packing';
import { measureHaul, rankFinished, rankSurplus, supplyLegs } from './supply-planner';
import { keyOf } from './supply-labels';

type Shipped = { key: string; typeId: number; name: string; to: number; division?: number; quantity: number; deliveries: number };
export type Departure = {
  snapshot: number;
  from: number;
  to: number;
  ships: number;
  limit?: string;
  // Possible destinations only. Missing manifests have no inferred contents.
  destinations: number[];
  manifest?: { entries: Shipped[]; used: string; loadISK?: string };
};
export type Transit = {
  snapshot: number;
  reports: (Departure & { id: string })[];
  report: (entry: Departure) => void;
  clear: (entry: Departure) => void;
};

export function maximumValue(limit: string, ships: number) {
  const [whole, fraction = ''] = limit.split('.');
  const amount = BigInt(whole + fraction.padEnd(2, '0')) * BigInt(ships);
  return String(amount / 100n) + '.' + String(amount % 100n).padStart(2, '0');
}

export function departure(snapshot: number, leg: SupplyLeg, limit: string | undefined, info: number | ReturnType<typeof packLeg>): Departure {
  const destinations = [...new Set(leg.available.map(row => row.to))];
  const base = { snapshot, from: leg.from, to: leg.to, limit, destinations };
  if (typeof info === 'number') {
    if (!Number.isSafeInteger(info) || info <= 0) throw new RangeError('Check the ship count.');
    return { ...base, ships: info };
  }
  const entries = info.lines.filter(line => line.load > 0).map(({ row, load, deliveries }) => ({
    key: keyOf(row), typeId: row.typeId, name: row.name, quantity: load, to: row.to, division: row.division, deliveries,
  }));
  if (!entries.length) throw new RangeError('A manifest needs a confirmed load.');
  return { ...base, ships: 1, manifest: { entries, used: info.used, loadISK: info.budget?.loadISK } };
}

export function reportDeparture(transit: Transit, expires: number, leg: SupplyLeg, limit: string | undefined,
  info: number | ReturnType<typeof packLeg>) {
  if (Date.now() < expires) transit.report(departure(transit.snapshot, leg, limit, info));
}

// Deduct exact allocations only from the snapshot that produced the load.
// Refreshed inventory may already reflect a departure or an arrival. Hold
// affected stacks for reconciliation instead of applying an old debit again.
export function remainingPlan(result: SupplyResult, original: SupplyPlan, { snapshot, reports }: Pick<Transit, 'snapshot' | 'reports'>) {
  if (!reports.length) return original;
  const { selection, evidence } = result;
  const plan: SupplyPlan = { ...original, hauling: [], issues: [...original.issues] };
  const current = reports.filter(r => r.snapshot === snapshot);
  const pending = reports.filter(r => r.snapshot !== snapshot);
  // Routes can change between snapshots. A count alone cannot identify
  // which stack left, so hold both stops even if the new route differs.
  // Only a named outbound division can rule out other source divisions.
  const held = (site: number, typeId: number, division?: number) => pending.some(report => {
    if (site !== report.from && site !== report.to) return false;
    if (!report.manifest) return true;
    return report.manifest.entries.some(item => {
      if (item.typeId !== typeId) return false;
      if (site === report.to || item.division === undefined) return true;
      if (division !== undefined) return item.division === division;
      return selection.hangarDivisions?.includes(item.division) ?? true;
    });
  });
  const affected = new Set<number>();
  const firstStops = new Map<SupplyHaul, number>();
  if (current.some(r => !r.manifest)) {
    for (const leg of supplyLegs(selection, original.hauling))
      for (const row of leg.available) firstStops.set(row, leg.to);
  }
  for (const row of original.hauling) {
    if (held(row.from, row.typeId, row.division)) continue;
    const key = keyOf(row);
    let quantity = row.quantity, deliveries = row.deliveries;
    for (const report of current) {
      if (report.from !== row.from) continue;
      if (!report.manifest) {
        if (report.to === row.to || firstStops.get(row) === report.to || report.destinations.includes(row.to)) quantity = 0;
      } else {
        for (const item of report.manifest.entries) if (item.key === key) {
          quantity -= item.quantity;
          deliveries -= item.deliveries;
        }
      }
    }
    if (quantity === row.quantity) { plan.hauling.push(row); continue; }
    if (row.from === selection.factoryId && !row.division) affected.add(row.typeId);
    if (quantity <= 0 || deliveries < 0 || deliveries > quantity) continue;
    const rest = { ...row, quantity, deliveries, trips: null, volumeM3: null };
    const item = evidence.items.find(m => m.typeId === row.typeId);
    if (item) measureHaul(rest, item, selection.capacityM3, plan);
    plan.hauling.push(rest);
  }
  // Rank new finished exports by the working stock still available for
  // pickup. Dedicated freight and observed hub inventory stay separate.
  if (original.finished.length) {
    const remaining = new Map<number, number>();
    for (const row of plan.hauling) {
      if (row.purpose !== 'finished' || row.division !== undefined) continue;
      remaining.set(row.typeId, (remaining.get(row.typeId) ?? 0) + row.quantity);
    }
    plan.finished = original.finished.map(row => {
      const quantity = remaining.get(row.typeId) ?? 0;
      if (quantity === row.quantity) return row;
      return { ...row, quantity, reason: quantity ? row.reason :
        'Departure reported. No new working stock is confirmed for pickup. Reconcile the trip after refreshing.' };
    }).sort(rankFinished);
  }
  // When a local listing ends, the same working stock can become a sale
  // without any haul in the new plan. Check the factory independently.
  plan.surplus = original.surplus.map(row => {
    if (!affected.has(row.typeId) && !held(selection.factoryId, row.typeId)) return row;
    // Keep the observed factory value but withdraw both the possible sale
    // and its projected balance until the departure can be reconciled.
    return { ...row, action: 'Review' as const, available: null, remaining: null, quantity: 0, grossISK: null,
      reason: 'Departure reported. Check remaining pickups in Hauling and reconcile after refresh.' };
  }).sort(rankSurplus);
  return plan;
}
