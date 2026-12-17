import type { SupplyHaul, SupplyLeg, SupplyPlan, SupplyResult } from './supply-types';
import { loadVolume, supplyLegs } from './supply-planner';

export type DispatchRoute = Pick<SupplyLeg, 'from' | 'to' | 'volumeM3'> & {
  rows: SupplyHaul[];
  back: SupplyLeg | undefined;
  sharedPickupM3?: SupplyLeg['volumeM3'];
};

// Each allocation appears on exactly one physical departure. A return trip
// is a link to the opposite departure, never an additional quantity.
export function dispatchSummary({ selection, evidence }: SupplyResult, plan: SupplyPlan, original = plan) {
  const legs = supplyLegs(selection, plan.hauling);
  const routes: DispatchRoute[] = [], sales: DispatchRoute[] = [];
  const urgent = new Set<number>();
  const holds: string[] = [];
  // Reports can remove a pickup from this view. Only stock that was never
  // assigned in the original snapshot can be awaiting allocation.
  const assigned = new Set(original.hauling.filter(row => row.division)
    .map(row => [row.from, row.division, row.typeId].join('/')));
  for (const leg of legs) {
    if (!leg.available.length) continue;
    const back = legs.find(l => l.from === leg.to && l.to === leg.from && l.available.length);
    const stock: SupplyHaul[] = [], outbound: SupplyHaul[] = [];
    for (const row of leg.available) {
      if (row.urgency === 'Critical' || row.urgency === 'High') urgent.add(row.from);
      (row.priority === 'Surplus' ? outbound : stock).push(row);
    }
    // Both actions open the full pickup, even when this section only
    // describes the supply or sales portion of a mixed departure.
    const route = (rows: SupplyHaul[]): DispatchRoute => ({
      from: leg.from, to: leg.to, rows, back,
      ...(rows.length === leg.available.length ? { volumeM3: leg.volumeM3 }
        : { volumeM3: loadVolume(rows), sharedPickupM3: leg.volumeM3 }),
    });
    if (stock.length) routes.push(route(stock));
    if (outbound.length) sales.push(route(outbound));
  }

  for (const item of evidence.items) {
    for (const site of item.stock) {
      for (const part of site.freight ?? []) {
        if (part.quantity === 0 || assigned.has([site.locationId, part.division, item.typeId].join('/'))) continue;
        const reason = part.quantity === null ? 'quantity unverified' : part.quantity + ' units awaiting allocation';
        holds.push(item.name + ' · Site ' + site.locationId + ' · Division ' + part.division + ' · ' + reason);
      }
    }
  }
  for (const row of plan.surplus) if (row.action === 'Review') holds.push(row.name + ' · ' + row.reason);
  for (const row of plan.finished) if (row.protectedUnits === null) holds.push(row.name + ' · ' + row.reason);

  const departures = legs.flatMap(leg => leg.available);
  return {
    routes, sales, urgent: [...urgent], holds,
    outboxes: departures.filter(row => row.division !== undefined),
    proposed: departures.filter(row => row.division === undefined),
    outboundM3: sales.length === 1 ? sales[0].volumeM3 : loadVolume(sales.flatMap(r => r.rows)),
    funded: plan.shopping.filter(row => row.bidISK && row.fundedQuantity && row.fundedQuantity > 0),
  };
}
