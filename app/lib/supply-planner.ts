import type {
  SupplyCoverage, SupplyEvidence, SupplyHaul, SupplyLeg, SupplyMaterial, SupplyPlan,
  SupplyPriority, SupplyPurchase, SupplyRequest, SupplyRule, SupplySurplus, SupplyUrgency,
} from './supply-types';

const priorities: SupplyPriority[] = ['Production', 'Upcoming', 'Factory', 'Reserve'];
const purposes: SupplyPriority[] = [...priorities, 'Surplus'];
const emptyNeeds = () => priorities.map(() => 0);
const priorityOf = (needs: number[]) => priorities[needs.findIndex(q => q > 0)];
const urgencies: SupplyHaul['urgency'][] = ['Critical', 'High', 'Medium', 'Low', 'Storage replenishment'];
type Ranked = Pick<SupplyHaul, 'priority' | 'urgency'>;
const rank = (a: Ranked, b: Ranked) => urgencies.indexOf(a.urgency) - urgencies.indexOf(b.urgency) ||
  purposes.indexOf(a.priority) - purposes.indexOf(b.priority);

// Both comparisons use local coverage before transfers, jobs or orders. The
// factory target is the desired balance after consumption. A demand-only item
// instead measures progress toward satisfying its outstanding requirements.
function coveragePercent(free: number, demand: number, target: number) {
  if (target) return 100 * Math.max(0, free - demand) / target;
  return demand ? 100 * free / demand : null;
}
function factoryUrgency(percent: number | null): SupplyUrgency {
  if (percent === null || percent >= 80) return 'Low';
  return percent < 25 ? 'Critical' : percent < 50 ? 'High' : 'Medium';
}
function replenishUrgency(percent: number | null): SupplyUrgency {
  if (percent === null || percent >= 100) return 'Low';
  return percent < 25 ? 'High' : 'Medium';
}

function units(n: number) {
  if (!Number.isSafeInteger(n) || n < 0 || n > 1e12) throw new RangeError('Quantity outside supported planning range.');
  return n;
}

const sum = (values: number[]) => units(values.reduce((a, b) => a + b, 0));
function cents(value: string) {
  if (!/^\d{1,30}(?:\.\d{1,2})?$/.test(value)) throw new RangeError('Invalid ISK amount.');
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

const isk = (n: bigint) => `${n / 100n}.${String(n % 100n).padStart(2, '0')}`;
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
function target(value: string, rule: SupplyRule, sell: bigint | null) {
  if (rule.unit === 'units') return units(Number(value));
  const amount = cents(value);
  return !amount ? 0 : sell ? units(Number(ceilDiv(amount, sell))) : null;
}

// Visit parents before their inputs. A shared component sees all requests
// before any stock, job output or rounded production run is committed to it.
function dependencies(items: Map<number, SupplyMaterial>, rules: Map<number, SupplyRule>) {
  const ordered: SupplyMaterial[] = [];
  const visiting = new Set<number>(), done = new Set<number>();
  function visit(item: SupplyMaterial) {
    if (done.has(item.typeId)) return;
    if (visiting.has(item.typeId)) throw new RangeError('Circular manufacturing dependency.');
    visiting.add(item.typeId);
    if (rules.get(item.typeId)?.policy === 'make') {
      for (const input of item.recipe?.inputs ?? []) {
        const child = items.get(input.typeId);
        if (child) visit(child);
      }
    }
    visiting.delete(item.typeId);
    done.add(item.typeId);
    ordered.push(item);
  }
  for (const item of [...items.values()].sort((a, b) => b.typeId - a.typeId)) visit(item);
  return ordered.reverse();
}

function bidFor(request: SupplyRequest, item: SupplyMaterial, sell: bigint | null) {
  if (item.ownBid) return { bid: null, reason: 'Existing buy order. Review its remaining quantity and price.' };
  if (item.ownBid !== false || !request.otherOwnedOrdersReviewed)
    return { bid: null, reason: 'Check all owned orders before bidding.' };
  if (!sell || !item.highestBuy || !cents(item.highestBuy))
    return { bid: null, reason: 'A current competing bid and sell quote are needed.' };
  const best = cents(item.highestBuy);
  // Next valid four-significant-figure market price, with a one-cent floor.
  const tick = 10n ** BigInt(Math.max(0, String(best).length - 4));
  const bid = (best / tick + 1n) * tick;
  return bid < sell
    ? { bid, reason: 'One tick above the best competing bid.' }
    : { bid: null, reason: 'The next bid would match or cross the lowest sell.' };
}

type Purchase = { line: SupplyPurchase; needs: number[]; factoryGap: number; bid: bigint | null };
function fundOrders(request: SupplyRequest, wallet: string | null, purchases: Purchase[], plan: SupplyPlan) {
  const start = wallet === null ? null : cents(wallet);
  let balance = start;
  const minimum = cents(request.minimumFeeISK);
  function cost(bid: bigint, quantity: number) {
    const gross = bid * BigInt(quantity);
    const fee = ceilDiv(gross * BigInt(request.feeBps), 10000n);
    return gross + (quantity && fee < minimum ? minimum : fee);
  }
  // Fund each tier across all materials before topping up the next tier.
  // Reuse surplus units in a lot and charge the minimum only once per order.
  for (let tier = 0; tier < priorities.length; tier++) {
    // Ingredients for a reserve build and extra storage stock can share a
    // tier. Keep the whole last factory lot critical, then rank the rest
    // alongside other storage purchases without expanding every lot.
    const queue = purchases.flatMap(({ line, needs, factoryGap, bid }) => {
      if (!needs[tier]) return [];
      const cumulative = sum(needs.slice(0, tier + 1));
      // Earlier lots may have paid for part or all of this tier. Rank only
      // its unpaid units, without counting earlier tiers' shortfalls again.
      const need = Math.min(needs[tier], cumulative - (line.fundedQuantity ?? 0));
      if (need <= 0) return [];
      const limit = Math.ceil(cumulative / line.lot);
      const order = { line, bid, need, limit, urgency: line.urgency, first: true };
      if (!factoryGap || cumulative <= factoryGap) return [order];
      // The final factory lot can contain reserve units. Its cost still
      // covers the full lot, but only the factory shortfall sets its rank.
      const critical = Math.max(0, need - (cumulative - factoryGap));
      const factory = { ...order, need: critical, limit: line.factoryLots };
      if (!line.reserveUrgency || limit <= line.factoryLots) return [factory];
      const extra = Math.min(need, cumulative - line.factoryLots * line.lot);
      return [
        factory,
        { ...order, need: extra, urgency: line.reserveUrgency, first: false },
      ];
    });
    queue.sort((a, b) => urgencies.indexOf(a.urgency) - urgencies.indexOf(b.urgency) ||
      b.need - a.need || a.line.typeId - b.line.typeId);
    for (const { line, bid, limit, first } of queue) {
      if (first && line.priority === priorities[tier]) {
        plan.shopping.push(line);
        if (bid) {
          const total = cost(bid, line.quantity);
          line.feeISK = isk(total - bid * BigInt(line.quantity));
          line.totalISK = isk(total);
        }
      }
      if (!bid || balance === null) continue;
      const paid = cost(bid, line.fundedQuantity ?? 0);
      let low = line.affordableLots ?? 0;
      let high = limit;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (cost(bid, mid * line.lot) - paid <= balance) low = mid;
        else high = mid - 1;
      }
      line.affordableLots = low;
      line.fundedQuantity = low * line.lot;
      const funded = cost(bid, line.fundedQuantity);
      line.fundedISK = isk(funded);
      balance -= funded - paid;
    }
  }
  if (balance !== null && start !== null) {
    plan.allocatedISK = isk(start - balance);
    plan.remainingISK = isk(balance);
  } else plan.issues.push('Wallet unavailable. Affordable quantities are unknown.');
}

type Site = { id: number; free: number; deliveries: number; keep: number };
export function decimal(value: number | string) {
  const [digits, power = '0'] = String(value).split('e');
  const [whole, fraction = ''] = digits.split('.');
  return { n: BigInt(whole + fraction), exp: Number(power) - fraction.length };
}

export function volumeDecimal(n: bigint, places: number) {
  const text = String(n).padStart(places + 1, '0');
  if (!places) return text;
  const fraction = text.slice(-places).replace(/0+$/, '');
  return text.slice(0, -places) + (fraction ? '.' + fraction : '');
}

// Preserve the same significant digits for a stack, its leg and the space
// left in the hold. Older rows with only rounded totals can contain noise.
function measuredVolume(n: bigint, exp: number, exact = true) {
  const value = Number(String(n) + 'e' + exp);
  if (!Number.isFinite(value)) return null;
  if (!exact || (exp === 0 && Number.isSafeInteger(value))) return value;
  const converted = decimal(value);
  if (converted.exp >= exp && converted.n * 10n ** BigInt(converted.exp - exp) === n) return value;
  return exp > 0 ? String(n * 10n ** BigInt(exp)) : volumeDecimal(n, -exp);
}

// Divide the decimal inputs as written. Floating-point floor(0.3 / 0.1)
// drops a unit, and a tolerance can round a smaller cargo hold up unsafely.
function cargoTrips(quantity: number, capacity: number, volume: number) {
  const hold = decimal(capacity), unit = decimal(volume);
  const delta = hold.exp - unit.exp;
  const perTrip = (hold.n * 10n ** BigInt(Math.max(0, delta))) / (unit.n * 10n ** BigInt(Math.max(0, -delta)));
  return perTrip ? Number(ceilDiv(BigInt(quantity), perTrip)) : null;
}

type Freight = { from: number; to: number; division: number; quantity: number };
function assignedFreight(request: SupplyRequest, item: SupplyMaterial): Freight[] | null {
  const rows: Freight[] = [], seen = new Set<string>();
  for (const { siteId: from, division, to } of request.freight ?? []) {
    const key = from + '/' + division;
    const site = item.stock.find(s => s.locationId === from);
    const matches = site?.freight?.filter(f => f.division === division);
    if (request.inventory !== 'corporation' || request.hangarDivisions?.includes(division) ||
        site?.working?.some(s => s.division === division) || seen.has(key) || from === to ||
        ![request.factoryId, request.marketStationId, ...request.reserveIds].includes(to) ||
        matches?.length !== 1 || matches[0].quantity == null) return null;
    seen.add(key);
    const quantity = units(matches[0].quantity);
    if (quantity) rows.push({ from, to, division, quantity });
  }
  return rows;
}

// The lower target drives replenishment. The upper threshold protects stock
// already present and never creates additional demand. Keep a whole unit when
// the threshold falls inside a unit's value, then protect committed inputs once.
function excess(onHand: number, price: bigint, threshold: bigint, coverage: SupplyCoverage) {
  const upper = ceilDiv(threshold, price);
  if (upper >= BigInt(onHand) || coverage.factoryTarget === null) return 0;
  const keep = Math.max(Number(upper), coverage.factoryTarget);
  return Math.max(0, onHand - keep - coverage.reserved - coverage.demand - coverage.upcoming - coverage.ingredients);
}

function explicitPolicy(request: SupplyRequest, typeId: number) {
  const matches = request.rules.filter(r => r.typeIds.includes(typeId));
  const overrides = matches.filter(r => r.typeIds.length === 1);
  const selected = overrides.length ? overrides : matches;
  return selected.length === 1 ? selected[0].policy : null;
}

export function measureHaul(line: SupplyHaul, item: SupplyMaterial, capacity: number | null, plan: SupplyPlan) {
  const volume = item.volumeM3;
  if (!volume || volume <= 0 || !Number.isFinite(volume * line.quantity)) {
    plan.issues.push('Unit volume unavailable for ' + item.name + '.');
    return;
  }
  const { n, exp } = decimal(volume);
  line.unitVolumeM3 = volume;
  line.volumeM3 = measuredVolume(n * BigInt(units(line.quantity)), exp);
  if (capacity) {
    line.trips = cargoTrips(line.quantity, capacity, volume);
    if (line.trips === null) plan.issues.push(item.name + ' exceeds the selected cargo capacity per unit.');
  }
}

function allocatePhysical(
  item: SupplyMaterial, sites: Site[], needs: number[], coverage: SupplyCoverage,
  factoryPercent: number | null, freight: Freight[], transferLimit: number | null, plan: SupplyPlan, hub?: number,
) {
  const [factory, ...sources] = sites;
  const moves = new Map<string, SupplyHaul>();
  const inbound = new Map<number, number>();
  // The hub restriction applies to working stock only. Dedicated freight
  // divisions are separate and already have an explicit destination.
  for (const row of freight) {
    const toFactory = row.to === factory.id;
    const toReserve = coverage.reserves.some(r => r.locationId === row.to);
    inbound.set(row.to, units((inbound.get(row.to) ?? 0) + row.quantity));
    plan.hauling.push({
      ...row, typeId: item.typeId, name: item.name, factoryPercent,
      priority: toFactory ? priorityOf(needs) ?? 'Factory' : toReserve ? 'Reserve' : 'Surplus',
      urgency: toFactory ? factoryUrgency(factoryPercent) : toReserve ? 'Storage replenishment' : 'Low',
      deliveries: 0, volumeM3: null, trips: null,
    });
  }
  function transfer(from: Site, to: Site, need: number, priority: SupplyPriority, keep = from.keep) {
    if (from.id === hub || freight.some(row => row.from === to.id && row.to === from.id)) return 0;
    const take = Math.min(need, Math.max(from.free - keep, 0));
    if (!take) return 0;
    const key = from.id + '/' + to.id;
    const line: SupplyHaul = moves.get(key) ?? {
      typeId: item.typeId, name: item.name, priority, from: from.id, to: to.id,
      factoryPercent, urgency: to === factory ? factoryUrgency(factoryPercent) : 'Storage replenishment',
      quantity: 0, deliveries: 0, volumeM3: null, trips: null,
    };
    from.free -= take;
    // Consume regular stock first. Deliveries are a subset of this load.
    const delivered = Math.max(0, from.deliveries - from.free);
    from.deliveries -= delivered;
    line.quantity += take;
    line.deliveries += delivered;
    moves.set(key, line);
    return take;
  }

  // Keep the entire designated load visible, but only credit its destination
  // once. Unused freight never becomes a source of further transfers.
  let assigned = inbound.get(factory.id) ?? 0;
  for (const [tier, quantity] of needs.entries()) {
    const local = Math.min(factory.free, quantity);
    factory.free -= local;
    factory.deliveries = Math.min(factory.deliveries, factory.free);
    needs[tier] -= local;
    const applied = Math.min(needs[tier], assigned);
    assigned -= applied;
    needs[tier] -= applied;
    for (const source of sources) needs[tier] -= transfer(source, factory, needs[tier], priorities[tier]);
    if (needs[tier]) for (const source of sources) needs[tier] -= transfer(source, factory, needs[tier], priorities[tier], 0);
  }
  const factoryShort = coverage.factoryShort = sum(needs);
  if (transferLimit !== null) factory.keep = Math.max(0, factory.free - transferLimit);
  for (const reserve of coverage.reserves) {
    const site = sources.find(s => s.id === reserve.locationId)!;
    let gap = Math.max(0, site.keep - site.free - (inbound.get(site.id) ?? 0));
    for (const source of sites) {
      if (source !== site) gap -= transfer(source, site, gap, 'Reserve');
    }
    reserve.short = gap;
    needs[3] = units(needs[3] + gap);
  }
  plan.hauling.push(...moves.values());
  return factoryShort;
}

// Builds on hold did not consume ingredients. Mark all their potential inputs
// before processing the component, including nested manufacturing dependencies.
function deferredProduction(items: Map<number, SupplyMaterial>, rules: Map<number, SupplyRule>, incomplete = false) {
  const uncertain = new Set<number>();
  function markInputs(typeId: number) {
    const recipe = items.get(typeId)?.recipe;
    if (!recipe?.inputs.length) { incomplete = true; return; }
    for (const input of recipe.inputs) {
      if (uncertain.has(input.typeId)) continue;
      uncertain.add(input.typeId);
      if (rules.get(input.typeId)?.policy === 'make') markInputs(input.typeId);
    }
  }
  return { add: markInputs, has: (id: number) => incomplete || uncertain.has(id), all: () => incomplete };
}

// Disposition is the last consumer of the same ledger. No anticipated output,
// delivery bay, storage site or shipment can raise the factory trigger.
function allocateSurplus(
  request: SupplyRequest, plan: SupplyPlan, items: Map<number, SupplyMaterial>,
  prices: Map<number, bigint | null>, deferred: ReturnType<typeof deferredProduction>, rules: Map<number, SupplyRule>,
) {
  if (!request.surplus) return;
  const { factoryId, marketStationId } = request;
  const { saleStationId = factoryId } = request.surplus;
  const threshold = cents(request.surplus.thresholdISK), cap = cents(request.surplus.orderCapISK);
  for (const coverage of plan.coverage) {
    const { typeId, name, policy, demand, upcoming, ingredients, factoryTarget } = coverage;
    if (rules.get(typeId)?.purpose) continue;
    const item = items.get(typeId)!;
    const onHand = item.stock.find(s => s.locationId === factoryId)?.available ?? null;
    if (onHand === 0) continue;
    const price = prices.get(typeId);
    const value = onHand !== null && price ? BigInt(units(onHand)) * price : null;
    if (value !== null && value <= threshold) continue;
    const row: SupplySurplus = {
      typeId, name, onHand, valueISK: value === null ? null : isk(value),
      protectedUnits: null, available: null, action: 'Review', quantity: 0, grossISK: null, remaining: null,
      reason: onHand === null ? 'Confirm factory inventory before checking the threshold.' : 'A current market price is required to value factory stock.',
    };
    plan.surplus.push(row);
    if (value === null || onHand === null || !price) continue;
    if (deferred.has(typeId)) {
      row.reason = 'Deferred production may require these inputs. Confirm the full recipe and commitments first.';
      continue;
    }
    if (!explicitPolicy(request, typeId) || policy === 'ignore') {
      row.reason = 'Choose one explicit buy or make policy before moving excess stock.';
      continue;
    }
    if (policy === 'buy' && (coverage.reserves.length !== 1 || coverage.reserves[0].available === null)) {
      row.reason = 'Select one verified reserve storage location for purchased overflow.';
      continue;
    }
    if (coverage.shortage === null || factoryTarget === null) {
      row.reason = 'Factory targets, stock or pending supply are incomplete.';
      continue;
    }
    const workingHauls = plan.hauling.filter(h => h.typeId === typeId && h.division === undefined && h.from === factoryId);
    // Purchased overflow extends the ordinary storage load. Manufactured
    // stock already sent to satisfy reserve minima cannot also be sold.
    const committed = policy === 'buy' ? 0 : workingHauls.reduce((n, h) => n + h.quantity - h.deliveries, 0);
    const available = Math.max(0, excess(onHand, price, threshold, coverage) - committed);
    row.protectedUnits = onHand - available;
    row.remaining = row.available = available;
    if (!available) { row.reason = 'The upper stock limit, commitments and planned transfers protect all on-hand stock.'; continue; }

    const send = (to: number, quantity: number, purpose?: SupplyHaul['purpose']) => {
      if (plan.hauling.some(h => h.typeId === typeId && h.from === to && h.to === factoryId)) {
        row.reason = 'Resolve the opposing factory shipment before moving more stock.';
        return false;
      }
      const existing = workingHauls.find(h => h.to === to && h.priority === 'Reserve');
      if (!purpose && existing) {
        existing.quantity = quantity;
        return true;
      }
      if (!item.volumeM3 || item.volumeM3 <= 0 || !Number.isFinite(item.volumeM3 * quantity)) {
        row.reason = 'Confirm a usable unit volume before hauling surplus.';
        return false;
      }
      plan.hauling.push({
        typeId, name, from: factoryId, to, quantity, deliveries: 0,
        ...(purpose ? { purpose } : {}), priority: purpose ? 'Surplus' : 'Reserve',
        urgency: purpose ? 'Low' : 'Storage replenishment',
        factoryPercent: coveragePercent(coverage.factoryAvailable!, demand + upcoming + ingredients, factoryTarget),
        volumeM3: null, trips: null,
      });
      return true;
    };
    if (policy === 'buy') {
      const storageId = coverage.reserves[0].locationId;
      if (!send(storageId, available)) continue;
      row.storageId = storageId;
      row.action = 'Haul to storage';
      row.quantity = available;
      row.remaining = 0;
      row.reason = 'Return purchased overflow to reserve storage. This includes any minimum replenishment from the factory.';
      continue;
    }
    if (!item.recipe?.inputs.length || !(item.blueprint === 'original' || item.blueprint === 'copy' && (item.copyRuns ?? 0) > 0)) {
      row.reason = 'Confirm the manufacturing recipe and access to a usable blueprint.';
      continue;
    }
    if (typeof item.ownLocalSell !== 'boolean') { row.reason = 'Local sell listings could not be verified.'; continue; }
    if (!item.ownLocalSell) {
      const local = item.localSellISK ? cents(item.localSellISK) : null;
      if (!local) { row.reason = 'A current competitive local sell price is required.'; continue; }
      const quantity = Math.min(available, Number(cap / local));
      if (!quantity) { row.reason = 'One whole unit would exceed the local order cap.'; continue; }
      if (saleStationId !== factoryId && !send(saleStationId, quantity, 'local sale')) continue;
      row.action = 'Sell locally';
      row.quantity = quantity;
      row.grossISK = isk(BigInt(quantity) * local);
      row.remaining = available - quantity;
      row.reason = 'One local order at the competing sell price. Reassess any remainder after the order fills.';
      continue;
    }
    if (factoryId === marketStationId) { row.reason = 'The factory is the market. Preserve the existing local order.'; continue; }
    if (!send(marketStationId, available, 'surplus')) continue;
    row.action = 'Haul to market';
    row.quantity = available;
    row.remaining = 0;
    row.reason = 'Preserve the existing local sell order. Move only uncommitted factory stock to market.';
  }
  plan.surplus.sort(rankSurplus);
}

export function rankSurplus(a: SupplySurplus, b: SupplySurplus) {
  // isk() always emits nonnegative amounts with exactly two decimal places.
  // Compare digits without losing cents on large inventories. Unknown goes last.
  const left = a.valueISK ?? '', right = b.valueISK ?? '';
  return Number(a.action === 'Review') - Number(b.action === 'Review') ||
    right.length - left.length || (left < right ? 1 : left > right ? -1 : a.typeId - b.typeId);
}

type Finished = SupplyPlan['finished'][number];
export const rankFinished = (a: Finished, b: Finished) => b.quantity - a.quantity || a.typeId - b.typeId;

// Completed jobs establish that the selected owner makes this product.
// Fulfilment still uses physical stock only. Counts cannot identify a stack.
function allocateFinished(
  request: SupplyRequest, plan: SupplyPlan, items: Map<number, SupplyMaterial>,
  rules: Map<number, SupplyRule>, deferred: ReturnType<typeof deferredProduction>,
) {
  const { factoryId, stagingId, marketStationId: hub } = request;
  const planned = deferredProduction(items, rules);
  for (const build of plan.manufacturing) planned.add(build.typeId);
  for (const coverage of plan.coverage) {
    const { typeId, name, factoryTarget, demand, upcoming, ingredients, reserved } = coverage;
    const purpose = rules.get(typeId)?.purpose;
    if (!purpose) continue;
    const item = items.get(typeId)!, product = item.product;
    const working = (id: number) => item.stock.find(s => s.locationId === id)?.available ?? null;
    const atHub = working(hub), factory = working(factoryId);
    const stage = stagingId === undefined || stagingId === factoryId || stagingId === hub ? 0 : working(stagingId);
    const row: Finished = {
      typeId, name, protectedUnits: null, quantity: 0, atHub,
      reason: 'Confirm the manufacturing recipe, production evidence, job status and hub listings before export.',
    };
    plan.finished.push(row);
    if (explicitPolicy(request, typeId) !== 'make' || !item.recipe?.inputs.length ||
        !product?.delivered || product.pending == null || product.hubListed == null || typeof product.activeInput !== 'boolean') continue;
    if (deferred.has(typeId)) {
      row.reason = 'Deferred production may require this input. Confirm its commitments before export.';
      continue;
    }
    if (purpose === 'finished' && (product.activeInput || planned.has(typeId) || ingredients || demand || upcoming)) {
      row.reason = 'This product may also be a production input. Confirm dual use and the working target before export.';
      continue;
    }
    if (coverage.shortage === null || factoryTarget === null || factory === null || stage === null || atHub === null) {
      row.reason = 'Confirm working stock, selected locations and supply before export.';
      continue;
    }
    const outgoing = plan.hauling.filter(h => h.typeId === typeId && h.division === undefined);
    const sent = (from: number) => outgoing.filter(h => h.from === from).reduce((n, h) => n + h.quantity - h.deliveries, 0);
    row.protectedUnits = Math.min(factory, factoryTarget + demand + upcoming + ingredients + reserved + sent(factoryId));
    const remaining = factory - row.protectedUnits;
    const shipments = [{ from: factoryId, quantity: remaining }];
    if (stagingId !== undefined && stage) {
      const keep = request.reserveIds.includes(stagingId) ? coverage.reserveTarget ?? 0 : 0;
      shipments.push({ from: stagingId, quantity: Math.max(0, stage - sent(stagingId) - keep) });
    }
    for (const { from, quantity } of shipments) {
      if (!quantity || from === hub) continue;
      plan.hauling.push({
        typeId, name, from, to: hub, quantity, deliveries: 0, purpose: 'finished', priority: 'Surplus', urgency: 'Low',
        factoryPercent: coveragePercent(coverage.factoryAvailable!, demand + upcoming + ingredients, factoryTarget),
        volumeM3: null, trips: null,
      });
      row.quantity += quantity;
    }
    row.reason = row.quantity ? 'Send only uncommitted physical stock to the hub.' : 'No uncommitted working stock remains to send.';
    if (factory + stage > product.delivered) row.reason += ' Observed units exceed delivered job output. Verify the stacks before pickup.';
  }
  plan.finished.sort(rankFinished);
}

export function planSupply(request: SupplyRequest, evidence: SupplyEvidence): SupplyPlan {
  return allocateSupply(request, evidence, false);
}

function allocateSupply(request: SupplyRequest, evidence: SupplyEvidence, protectAll: boolean): SupplyPlan {
  const plan: SupplyPlan = {
    shopping: [], hauling: [], manufacturing: [], surplus: [], finished: [], coverage: [], issues: [...evidence.issues],
    allocatedISK: null, remainingISK: null,
  };
  const purchases: Purchase[] = [];
  const reserves = [...new Set(request.reserveIds)].filter(id => id !== request.factoryId);
  // Use freight already staged before suggesting another market pickup.
  const staged = request.stagingId === undefined ? [] : [request.stagingId];
  const locations = [...new Set([request.factoryId, ...staged, ...request.pickupIds, ...request.deliveryIds,
    request.marketStationId, ...reserves, ...(request.freight ?? []).map(f => f.siteId)])];
  const items = new Map(evidence.items.map(item => [item.typeId, item]));
  if (items.size !== evidence.items.length) throw new RangeError('Duplicate material evidence.');
  const rules = new Map<number, SupplyRule>();
  for (const rule of request.rules) {
    for (const id of rule.typeIds) {
      if (!rules.has(id) || rule.typeIds.length === 1) rules.set(id, rule);
      if (!items.has(id)) plan.issues.push('Missing evidence for type ' + id + '.');
    }
  }
  const inputs = new Map(evidence.items.map(item => [item.typeId, emptyNeeds()]));
  const prices = new Map<number, bigint | null>(), deferred = deferredProduction(items, rules, protectAll);
  for (const [id, rule] of rules) if (rule.policy === 'make' && !items.has(id)) deferred.add(id);
  for (const item of dependencies(items, rules)) {
    const { typeId, name, recipe, pendingBuy } = item;
    const rule: SupplyRule = rules.get(typeId) ?? {
      typeIds: [typeId], policy: 'buy', unit: 'units', factory: '0', reserve: '0',
      demand: 0, upcoming: 0, reserved: 0, lot: 1,
    };
    const { policy, demand, upcoming, reserved, lot } = rule;
    const fresh = request.otherOwnedOrdersReviewed && item.ownBid !== null && !!item.marketExpires &&
      Date.parse(item.marketExpires) > Date.parse(evidence.generatedAt);
    const sell = fresh && item.lowestSell ? cents(item.lowestSell) : null;
    prices.set(typeId, sell);
    const finished = rule.purpose === 'finished';
    const saleHub = rule.purpose ? request.marketStationId : undefined;
    const factoryTarget = finished ? 0 : target(rule.factory, rule, sell);
    const reserveTarget = !finished && reserves.length ? target(rule.reserve, rule, sell) : 0;
    const stock = new Map(item.stock.map(s => [s.locationId, s]));
    if (stock.size !== item.stock.length) throw new RangeError('Duplicate stock location.');
    let incoming: number | null = 0;
    const sites: Site[] = [];
    for (const id of locations) {
      const row = stock.get(id);
      const deliveries = request.deliveryIds.includes(id) ? row?.deliveries : 0;
      // Output delivered to the sale hub will stay there. Explicit return
      // freight is counted separately when it is physically available.
      if (id !== saleHub || id === request.factoryId) {
        if (row?.incoming == null || incoming === null) incoming = null;
        else incoming = units(incoming + units(row.incoming));
      }
      if (row?.available == null || deliveries == null) continue;
      const physical = units(units(row.available) + units(deliveries));
      const held = id === request.factoryId ? reserved : 0;
      if (held > physical) {
        plan.issues.push(name + ' has more reserved units than factory stock.');
        continue;
      }
      const free = physical - held;
      sites.push({ id, free, deliveries: Math.min(free, deliveries), keep: reserves.includes(id) ? reserveTarget ?? 0 : 0 });
    }
    const freight = assignedFreight(request, item);
    const unknownStock = sites.length !== locations.length || !freight;
    const needs = inputs.get(typeId)!;
    const coverage: SupplyCoverage = {
      typeId, name, policy, demand, upcoming, reserved, ingredients: sum(needs),
      factoryTarget, reserveTarget, factoryAvailable: sites.find(s => s.id === request.factoryId)?.free ?? null, factoryShort: null,
      reserves: reserves.map(locationId => ({
        locationId, available: sites.find(s => s.id === locationId)?.free ?? null, short: null,
      })),
      pendingBuy, incoming, shortage: null,
    };
    plan.coverage.push(coverage);
    if (policy === 'ignore') {
      if (coverage.ingredients) plan.issues.push(name + ' is an ignored ingredient. Verify its supply manually.');
      continue;
    }
    if (unknownStock) plan.issues.push('Selected stock is incomplete for ' + name + '. Allocation held.');
    if (!freight) plan.issues.push('Confirm the freight divisions and quantities for ' + name + '.');
    if (factoryTarget === null || reserveTarget === null)
      plan.issues.push('A fresh lowest sell is required for the ISK target for ' + name + '.');
    if (incoming === null || pendingBuy === null)
      plan.issues.push('Pending orders or job output incomplete for ' + name + '. Net shortage unknown.');
    if (policy === 'make' && (unknownStock || factoryTarget === null || reserveTarget === null ||
        incoming === null || pendingBuy === null)) deferred.add(typeId);
    if (unknownStock || !freight || factoryTarget === null || reserveTarget === null) continue;
    needs[0] = units(needs[0] + demand);
    needs[1] = units(needs[1] + upcoming);
    const factoryPercent = coveragePercent(sites[0].free, sum(needs), factoryTarget);
    needs[2] = units(needs[2] + factoryTarget);
    let transferLimit: number | null = null;
    if (request.surplus && !rule.purpose) {
      // Protect the upper band before the regular replenishment pass too.
      // Otherwise a reserve minimum could consume the factory's working stock.
      const onHand = stock.get(request.factoryId)!.available!;
      transferLimit = sell && explicitPolicy(request, typeId) && !deferred.has(typeId) &&
        (policy !== 'buy' || reserves.length === 1) && incoming !== null && pendingBuy !== null
        ? excess(onHand, sell, cents(request.surplus.thresholdISK), coverage) : 0;
    }
    const factoryShort = allocatePhysical(item, sites, needs, coverage, factoryPercent, freight, transferLimit, plan, saleHub);
    if (incoming === null || pendingBuy === null) continue;
    // Pending supply reduces procurement only. Installed job inputs are
    // already absent from stock and never become new demand.
    let pending = units(incoming + units(pendingBuy));
    const factoryGap = Math.max(0, factoryShort - pending);
    for (const [tier, quantity] of needs.entries()) {
      const used = Math.min(pending, quantity);
      needs[tier] -= used;
      pending -= used;
    }
    const shortage = coverage.shortage = sum(needs);
    if (!shortage) continue;
    const priority = priorityOf(needs);
    if (policy === 'buy') {
      const { bid, reason } = bidFor(request, item, sell);
      const quantity = units(Math.ceil(shortage / units(lot)) * lot);
      const factoryLots = Math.ceil(factoryGap / lot);
      const reserveLots = quantity / lot - factoryLots;
      const urgency = factoryLots ? 'Critical' : replenishUrgency(factoryPercent);
      purchases.push({ needs, factoryGap, bid, line: {
        typeId, name, priority, shortage, quantity, lot, reason,
        factoryPercent, urgency, nextLotUrgency: urgency, factoryLots, reserveLots,
        reserveUrgency: reserveLots ? replenishUrgency(factoryPercent) : null,
        lowestSell: fresh ? item.lowestSell : null, highestBuy: fresh ? item.highestBuy : null,
        bidISK: bid ? isk(bid) : null, feeISK: null, totalISK: null,
        affordableLots: null, fundedQuantity: null, fundedISK: null,
      } });
      continue;
    }
    if (!recipe || !units(recipe.output) || !recipe.inputs.length) {
      deferred.add(typeId);
      plan.issues.push('Manufacturing recipe unavailable for ' + name + '.');
      continue;
    }
    const runs = units(Math.ceil(shortage / recipe.output));
    const { blueprint, copyRuns } = item;
    const missing = recipe.inputs.some(input => !items.has(input.typeId));
    const hold = missing ? 'Ingredient evidence unavailable.'
      : blueprint === 'unknown' ? 'Blueprint access unknown.'
      : blueprint === 'missing' ? 'Blueprint missing.'
      : blueprint === 'copy' && (copyRuns === null || copyRuns < runs) ? 'Insufficient or unknown copy runs.' : '';
    const reason = hold || 'Base recipe quantities. Verify efficiency and facility access.';
    plan.manufacturing.push({
      typeId, name, priority, shortage, blueprintTypeId: recipe.blueprintTypeId, blueprint, copyRuns,
      factoryPercent, urgency: factoryGap ? factoryUrgency(factoryPercent) : 'Low',
      runs, output: units(runs * recipe.output), incoming, reason,
      inputs: recipe.inputs.map(input => ({
        typeId: input.typeId, name: items.get(input.typeId)?.name ?? 'Type ' + input.typeId,
        quantity: units(runs * units(input.quantity)),
      })),
    });
    if (hold) {
      deferred.add(typeId);
      plan.issues.push(name + ' — ' + hold + ' Input allocation held.');
      continue;
    }
    // Earlier runs can cover later tiers. Only incremental runs contribute
    // ingredient demand, even if several products use the same component.
    let cumulative = 0, previousRuns = 0;
    for (const [tier, quantity] of needs.entries()) {
      cumulative += quantity;
      const throughTier = Math.ceil(cumulative / recipe.output);
      for (const input of recipe.inputs) {
        const child = inputs.get(input.typeId)!;
        child[tier] = units(child[tier] + (throughTier - previousRuns) * input.quantity);
      }
      previousRuns = throughTier;
    }
  }
  // An absent recipe has no dependency edges. If that uncertainty arrived
  // after a factory transfer, recompute the affected balances and demand
  // once with factory stock protected from the start.
  if (request.surplus && !protectAll && deferred.all() &&
      plan.hauling.some(h => h.from === request.factoryId && !h.division))
    return allocateSupply(request, evidence, true);
  fundOrders(request, evidence.walletISK, purchases, plan);
  allocateSurplus(request, plan, items, prices, deferred, rules);
  allocateFinished(request, plan, items, rules, deferred);
  for (const line of plan.hauling) measureHaul(line, items.get(line.typeId)!, request.capacityM3, plan);
  plan.shopping.sort(rank);
  plan.hauling.sort((a, b) => rank(a, b) || a.from - b.from || a.to - b.to || a.typeId - b.typeId);
  plan.manufacturing.reverse().sort(rank); // prerequisites first for matching urgency and purpose
  plan.issues = [...new Set(plan.issues)];
  return plan;
}

// Use the original unit size for each pickup, as in Calculate load.
// A row total alone can contribute to volume but cannot establish a fit.
// A later segment is a preview and consumes no capacity until stock arrives.
function measureLoad(available: SupplyHaul[], capacity: number | null) {
  if (available.some(row => {
    const total = typeof row.volumeM3 === 'string' && row.unitVolumeM3 !== undefined
      ? Number(row.volumeM3) : row.volumeM3;
    return typeof total !== 'number' || !Number.isFinite(total) || total <= 0 ||
      (row.unitVolumeM3 !== undefined && (!Number.isFinite(row.unitVolumeM3) || row.unitVolumeM3 <= 0));
  })) return null;
  const unitVolumes = available.map(row => decimal(row.unitVolumeM3 ?? row.volumeM3!));
  const knownUnits = available.every(row => row.unitVolumeM3 !== undefined);
  const hold = decimal(capacity ?? 0);
  const exp = Math.min(0, hold.exp, ...unitVolumes.map(v => v.exp));
  const scale = (v: typeof hold) => v.n * 10n ** BigInt(v.exp - exp);
  const measured = (n: bigint) => measuredVolume(n, exp, knownUnits);
  const remaining = available.map(row => BigInt(units(row.quantity)));
  const sizes = unitVolumes.map(scale);
  const total = measured(sizes.reduce((n, size, i) =>
    n + size * (available[i].unitVolumeM3 === undefined ? 1n : remaining[i]), 0n));
  return total === null ? null : { total, remaining, sizes, full: scale(hold), measured };
}

export function loadVolume(rows: SupplyHaul[]) {
  return rows.length ? measureLoad(rows, null)?.total ?? null : 0;
}

function loadLeg(leg: SupplyLeg, capacity: number | null) {
  const { available } = leg;
  if (!available.length) return;
  const load = measureLoad(available, capacity);
  leg.volumeM3 = load?.total ?? null;
  if (!capacity || !load) return;
  const { remaining, sizes, full, measured } = load;
  if (sizes.some((size, i) => !available[i].unitVolumeM3 || size > full ||
      Number(ceilDiv(remaining[i], full / size)) !== available[i].trips)) return;

  // Repeat the same greedy load until a stack can no longer supply it.
  // This skips identical trips even for a trillion-unit bulk pickup.
  let trips = 0n;
  let spare = full;
  const smallSet = new Set<number>();
  while (remaining.some(r => r > 0n)) {
    let space = full;
    let batch: bigint | undefined;
    const takes = remaining.map((count, i) => {
      const fit = space / sizes[i];
      const take = count < fit ? count : fit;
      if (take) {
        if (space !== full) smallSet.add(i);
        space -= take * sizes[i];
        const repeats = count / take;
        if (batch === undefined || repeats < batch) batch = repeats;
      }
      return take;
    });
    if (batch === undefined) return;
    trips += batch;
    for (let i = 0; i < remaining.length; i++) remaining[i] -= takes[i] * batch;
    spare = space;
  }
  leg.trips = Number(trips);
  leg.spareM3 = measured(spare);
  leg.small = available.filter((_, i) => smallSet.has(i));
}

/** Preserve the origin and final destination of each allocation. Only its
 * first leg can show it as physically present at the departure site. */
export function supplyLegs(request: SupplyRequest, hauls: SupplyHaul[], directToHub = false): SupplyLeg[] {
  const { marketStationId: market, stagingId: stage, factoryId: factory, reserveIds } = request;
  const routes = new Map<string, SupplyLeg>();
  function direction(from: number, to: number) {
    const key = from + '/' + to;
    const existing = routes.get(key);
    if (existing) return existing;
    const leg: SupplyLeg = { from, to, available: [], onward: [], volumeM3: 0, trips: null, spareM3: null, small: [] };
    routes.set(key, leg);
    return leg;
  }
  function pair(from: number, to: number) {
    const leg = direction(from, to);
    direction(to, from);
    return leg;
  }
  const local = new Set([factory, ...reserveIds]);
  if (stage !== undefined) pair(market, stage);
  for (const id of local) {
    if (id !== market && id !== (stage ?? market)) pair(stage ?? market, id);
    if (id !== factory && id !== market) pair(id, factory);
  }
  for (const row of hauls) {
    const { from, to } = row;
    if (from === to) continue;
    const crossesMarket = (from === market && local.has(to)) || (to === market && local.has(from));
    const direct = row.purpose === 'local sale' || (directToHub && from === factory && to === market);
    if (!direct && stage !== undefined && market !== factory && from !== stage && to !== stage && crossesMarket) {
      pair(from, stage).available.push(row);
      pair(stage, to).onward.push(row);
    } else pair(from, to).available.push(row);
  }
  for (const leg of routes.values()) {
    leg.available.sort(rank);
    leg.onward.sort(rank);
    loadLeg(leg, request.capacityM3);
  }
  // Keep the most urgent confirmed pickup first. An onward preview cannot
  // outrank physical cargo or use any of the current trip's capacity.
  const phase = (leg: SupplyLeg) => leg.available.length ? 0 : leg.onward.length ? 1 : 2;
  return [...routes.values()].sort((a, b) => phase(a) - phase(b) ||
    (phase(a) === 2 ? 0 : rank(a.available[0] ?? a.onward[0], b.available[0] ?? b.onward[0])));
}
