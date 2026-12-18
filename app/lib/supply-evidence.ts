import { EveError, listConnections, readCharacterData, readCorporationData, readEve } from './eve';
import {
  createManufacturingEvaluationClock, createManufacturingRequest, manufacturingAbortable, manufacturingExpiryTime,
  manufacturingPrivateExpiry, manufacturingSourceFreshness, type ManufacturingAssessmentDependencies,
} from './manufacturing-assessment';
import { findPublishedManufacturingItem, lookupManufacturingRecipes, readManufacturingCatalogStatus } from './manufacturing-catalog';
import { createManufacturingMarketReader } from './manufacturing-market';
import { projectStockByFacility } from './manufacturing-stock';
import { estimateSupplyHold, supplyHoldSkill } from './supply-hold';
import { supplyAccess, type SupplyContext } from './supply-settings';
import type { SupplyEvidence, SupplyItem, SupplyMaterial, SupplyOwner, SupplyRequest, SupplyRule } from './supply-types';

type Dependencies = Pick<ManufacturingAssessmentDependencies, 'character' | 'corporation' | 'legacy' | 'catalogStatus' | 'market' | 'now'> & {
  connections: (user: string) => Promise<SupplyContext[]>;
};
type Row = Record<string, unknown>;

function consistentPage(p: Row, page: number, pages: number) {
  const more = page < pages;
  return (p.nextPage === undefined || p.nextPage === (more ? page + 1 : null)) &&
    (p.morePagesAvailable === undefined || p.morePagesAvailable === more) &&
    (p.pageLimitReached === undefined || p.pageLimitReached === false) &&
    (p.pageLimit === undefined || integer(p.pageLimit, pages, 500)) &&
    [p.after, p.before, p.nextFromId, p.nextBeforeId, p.nextFromEvent].every(cursor => cursor == null);
}

function singleResponse(p: Row) {
  return (p.page == null || p.page === 1) && (p.pages == null || p.pages === 1) && consistentPage(p, 1, 1);
}
type Stamp = { retrievedAt?: string; checkedAt?: string; cacheExpires: string | null; observedAt?: number | null };
type Snapshot<T> = { label: string; data: T | null; stamps: Stamp[] };
type Navigation = NonNullable<SupplyEvidence['navigation']>;
export type SupplyRefreshSource = 'wallet' | 'location' | 'ship';
export type SupplyRefresh = {
  selection: SupplyRequest;
  binding: string;
  checkedAt: string;
  wallet?: { walletISK: string; expires: string };
  location?: Pick<Navigation, 'status' | 'dockId' | 'locationExpires'>;
  ship?: Pick<Navigation, 'shipId' | 'shipTypeId' | 'shipExpires'>;
};
const navigationScopes = { location: 'esi-location.read_location.v1', ship: 'esi-location.read_ship_type.v1', skills: 'esi-skills.read_skills.v1' };
type Quote = Awaited<ReturnType<ReturnType<typeof createManufacturingMarketReader>['quote']>>;
const record = (v: unknown): v is Row => v !== null && typeof v === 'object' && !Array.isArray(v);
const integer = (v: unknown, min = 1, max = Number.MAX_SAFE_INTEGER): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const limit = 1_000_000_000_000;
const iso = (at: number) => new Date(at).toISOString();
const earliest = (deadlines: (number | null)[]) => deadlines.length && deadlines.every(v => v !== null) ? iso(Math.min(...deadlines)) : null;

// Use the oldest supported evidence for the contents, even if a cached
// response was just retrieved. Invalid age headers cannot authorize autofill.
function assetObservation(value: Row, retrieved: number) {
  const modified = value.lastModified == null ? retrieved : manufacturingExpiryTime(value.lastModified);
  const response = value.responseDate == null ? retrieved : manufacturingExpiryTime(value.responseDate);
  const age = value.cacheAge == null ? 0 : typeof value.cacheAge === 'string' && /^\d+$/.test(value.cacheAge) ? Number(value.cacheAge) : NaN;
  // Match the cache deadline's conservative Age calculation. Parsing a
  // large inventory after the headers arrived cannot make its cargo newer.
  const sent = value.cacheTiming === undefined ? retrieved : record(value.cacheTiming) ? value.cacheTiming.requestedAt : null;
  if (modified === null || response === null || modified > retrieved || !integer(age, 0, 604800) ||
      !integer(sent, 0, retrieved)) return null;
  return Math.min(modified, response, sent - age * 1000);
}

// Quote sources include station geography. Date the sell book itself,
// conservatively taking the oldest observed time across all of its pages.
function sellObservation(quote: Quote) {
  const { pagesRead, totalPages } = quote.pagination;
  if (!integer(pagesRead, 1, quote.sources.length) || pagesRead !== totalPages) return null;
  const path = '/markets/' + quote.regionId + '/orders?type_id=' + quote.typeId + '&order_type=sell&page=';
  return earliest(quote.sources.slice(-pagesRead).map((page, index) => {
    if (typeof page.url !== 'string' || !page.url.endsWith(path + (index + 1))) return null;
    const retrieved = manufacturingExpiryTime(page.retrievedAt);
    const observed = page.lastModified == null ? retrieved : manufacturingExpiryTime(page.lastModified);
    return observed !== null && retrieved !== null && observed <= retrieved ? observed : null;
  }));
}

function balance(data: unknown, division?: number): string | null {
  if (division !== undefined) {
    if (!Array.isArray(data) || !integer(division, 1, 7) || !data.every(row => record(row) && integer(row.division, 1, 7))) return null;
    const matches = data.filter(row => row.division === division);
    if (matches.length !== 1) return null;
    data = matches[0].balance;
  }
  if (typeof data !== 'number' || !Number.isFinite(data) || data < 0 || data > limit) return null;
  if (data < 0.01) return '0.00';
  // This bounded range prints without exponents. Truncate any sub-cent funds.
  const [whole, fraction = ''] = String(data).split('.');
  return whole + '.' + (fraction + '00').slice(0, 2);
}

function validOrder(row: Row, character: boolean, at: number) {
  const issued = manufacturingExpiryTime(row.issued);
  return (!character || typeof row.is_corporation === 'boolean') && integer(row.type_id) && integer(row.location_id) &&
    integer(row.volume_total) && integer(row.volume_remain, 0, row.volume_total) && integer(row.duration, 1, 36500) &&
    issued !== null && issued <= at && (row.is_buy_order === undefined || typeof row.is_buy_order === 'boolean');
}
const orderExpiry = (row: Row) => Date.parse(String(row.issued)) + Number(row.duration) * 86400000;
const activeOrder = (row: Row, at: number) => Number(row.volume_remain) > 0 && orderExpiry(row) > at;
const openJob = (row: Row) => row.status === 'active' || row.status === 'paused' || row.status === 'ready';

// Output reported by the selected owner's factory jobs is context only.
// Neither a delivered job nor an open listing proves any stock remains.
function factoryOutput(item: SupplyItem, jobs: Row[] | null, factoryId: number, delivered: boolean) {
  if (!jobs || !item.recipe || !integer(item.recipe.output)) return null;
  let total = 0;
  for (const job of jobs) {
    if (job.facility_id !== factoryId || job.activity_id !== 1) continue;
    if (delivered ? job.status !== 'delivered' : job.status !== 'active' && job.status !== 'ready') continue;
    if (!integer(job.product_type_id)) return null;
    const matches = job.blueprint_type_id === item.recipe.blueprintTypeId;
    if (matches !== (job.product_type_id === item.typeId)) return null;
    if (!matches) continue;
    if (!integer(job.runs, 1, limit) || (job.successful_runs !== undefined && job.successful_runs !== job.runs)) return null;
    total += item.recipe.output * job.runs;
    if (!integer(total, 1, limit)) return null;
  }
  return total;
}

// Start exclusively at blueprints of open manufacturing jobs. Only descend
// through unambiguous production recipes. Expensive or uncertain graphs can
// establish positive matches but cannot establish absence.
function productionInputs(jobs: Row[]) {
  const used = new Set<number>(), visiting = new Set<number>(), checked = new Set<string>();
  let uncertain = false;
  function visit(typeId: number, depth: number) {
    if (visiting.has(typeId)) { uncertain = true; return; }
    if (used.has(typeId)) return;
    if (depth > 16 || used.size >= 512) { uncertain = true; return; }
    used.add(typeId);
    const { recipes } = lookupManufacturingRecipes({ productTypeId: typeId });
    if (recipes.length > 1) { uncertain = true; return; }
    visiting.add(typeId);
    for (const input of recipes[0]?.materials ?? []) visit(input.typeId, depth + 1);
    visiting.delete(typeId);
  }
  for (const job of jobs) {
    if (job.activity_id !== 1) continue;
    if (!integer(job.blueprint_type_id) || !integer(job.product_type_id)) { uncertain = true; continue; }
    const key = job.blueprint_type_id + '/' + job.product_type_id;
    if (checked.has(key)) continue;
    if (checked.size >= 256) { uncertain = true; break; }
    checked.add(key);
    const { recipes } = lookupManufacturingRecipes({ blueprintTypeId: job.blueprint_type_id });
    const [recipe] = recipes;
    if (recipes.length !== 1 || !recipe.products.some(product => product.typeId === job.product_type_id)) {
      uncertain = true;
      continue;
    }
    for (const input of recipe.materials) visit(input.typeId, 1);
  }
  return (typeId: number) => used.has(typeId) ? true : uncertain ? null : false;
}

type Usage = NonNullable<SupplyMaterial['usage']>;

// Each read replaces the whole observation window. Only direct materials
// enter at installation. Neither an output nor a second sighting of the
// same long-running job consumes the ingredients again.
function factoryUsage(jobs: Row[] | null, library: Row[] | null, catalog: boolean, factoryId: number,
  wanted: Set<number>, windowDays: number, asOf: number, retrieved: number) {
  const unavailable = (reason: string): Usage => ({ units: null, starts: 0, basis: 'unknown', reason });
  if (!catalog) return () => unavailable('Current recipes are unavailable.');
  if (!jobs || !Number.isFinite(retrieved)) return () => unavailable('Job history is incomplete or expired.');
  const since = asOf - windowDays * 86400000;
  const blueprints = new Map(library?.map(bp => [bp.item_id, bp]));
  const inputs = new Map<number, { product: number; materials: { typeId: number; quantity: number }[] }>();
  const totals = new Map<number, { units: number; starts: number; adjusted: number }>();
  const uncertain = new Set<number>();
  for (const job of jobs) {
    if (job.facility_id !== factoryId || job.activity_id !== 1) continue;
    const start = manufacturingExpiryTime(job.start_date);
    if (start === null || start > retrieved || start > asOf) return () => unavailable('Check factory job start times.');
    if (start < since) continue;
    const typeId = job.blueprint_type_id;
    if (!integer(typeId) || !integer(job.product_type_id) || !integer(job.runs, 1, 1000000))
      return () => unavailable('A manufacturing start lacks a valid product, blueprint or run count.');
    let recipe = inputs.get(typeId);
    if (!recipe) {
      if (inputs.size >= 256) return () => unavailable('More than 256 factory recipes. Choose a shorter window.');
      const { recipes } = lookupManufacturingRecipes({ blueprintTypeId: typeId });
      const [row] = recipes;
      if (recipes.length !== 1 || row.products.length !== 1 || !row.materials.length ||
          new Set(row.materials.map(m => m.typeId)).size !== row.materials.length ||
          row.materials.some(m => !integer(m.typeId) || !integer(m.quantity, 1, limit)))
        return () => unavailable('A factory job lacks a unique, complete recipe.');
      recipe = { product: row.products[0].typeId, materials: row.materials.filter(m => wanted.has(m.typeId)) };
      inputs.set(typeId, recipe);
    }
    if (recipe.product !== job.product_type_id) return () => unavailable('A job product does not match its blueprint.');
    // Research can change after delivery. Use only a matching, installed
    // blueprint from an already available complete library. No facility
    // multiplier is inferred from a job, its duration or its cost.
    const bp = openJob(job) && blueprints.get(job.blueprint_id);
    const me = bp && bp.type_id === typeId && integer(bp.material_efficiency, 0, 10) &&
      (bp.quantity === -2 ? integer(bp.runs, 0) : (bp.quantity === -1 || bp.quantity === 1) && bp.runs === -1)
      ? bp.material_efficiency : null;
    for (const input of recipe.materials) {
      const id = input.typeId;
      if (!openJob(job) && job.status !== 'delivered') { uncertain.add(id); continue; }
      const total = totals.get(id) ?? { units: 0, starts: 0, adjusted: 0 };
      const runs = BigInt(job.runs);
      const wholeJob = (BigInt(input.quantity) * runs * BigInt(100 - (me ?? 0)) + 99n) / 100n;
      const units = wholeJob < runs ? runs : wholeJob;
      if (units > BigInt(limit - total.units)) { uncertain.add(id); continue; }
      total.units += Number(units);
      total.starts++;
      if (me !== null) total.adjusted++;
      totals.set(id, total);
    }
  }
  return (id: number): Usage => {
    if (uncertain.has(id)) return unavailable('Cancelled or reverted starts or excessive quantities make usage uncertain.');
    const total = totals.get(id);
    if (!total) return unavailable('No matching manufacturing starts in this window.');
    return { units: total.units, starts: total.starts, basis: total.adjusted ? 'adjusted' : 'base',
      reason: 'Factory-wide estimate. Matched blueprint efficiency for ' + total.adjusted + ' of ' + total.starts +
        (total.starts === 1 ? ' start.' : ' starts.') + ' Unmatched jobs use base quantities. Facility bonuses are unknown.' };
  };
}

function pending(item: SupplyItem, sites: number[], orders: Row[] | null): number | null {
  if (!orders) return null;
  let quantity = 0;
  for (const order of orders) {
    if (order.type_id !== item.typeId || !order.is_buy_order || !sites.includes(Number(order.location_id))) continue;
    if (order.range !== 'station') return null; // Could fill outside the selected sites.
    quantity += Number(order.volume_remain);
  }
  return quantity <= limit ? quantity : null;
}

function indexOpenJobs(rows: Row[] | null, sites: number[], typeIds: number[]) {
  if (!rows) return null;
  const busy = new Set<unknown>();
  const bySite = new Map<number, Map<number, Row[]>>();
  const invalidated = new Set<number>();
  const siteSet = new Set(sites);
  const typeIdSet = new Set(typeIds);
  for (const job of rows) {
    busy.add(job.blueprint_id);
    const facility = job.facility_id, typeId = job.product_type_id;
    if (!integer(facility) || !siteSet.has(facility)) continue;
    if (!integer(typeId)) {
      if (job.activity_id === 1 || job.activity_id === 11) invalidated.add(facility);
      continue;
    }
    if (!typeIdSet.has(typeId)) continue;
    let inner = bySite.get(facility);
    if (!inner) { inner = new Map(); bySite.set(facility, inner); }
    let bucket = inner.get(typeId);
    if (!bucket) { bucket = []; inner.set(typeId, bucket); }
    bucket.push(job);
  }
  return { busy, bySite, invalidated };
}

function incoming(item: SupplyItem, locationId: number, jobs: ReturnType<typeof indexOpenJobs>, offices: Set<number>, args: SupplyRequest) {
  if (!jobs) return null;
  if (jobs.invalidated.has(locationId)) return null;
  const relevant = jobs.bySite.get(locationId)?.get(item.typeId);
  if (!relevant) return 0;
  let quantity = 0;
  for (const job of relevant) {
    // The job record has no corporation hangar division. Do not promise
    // output to a subset of hangars or guess a container's destination.
    if (!item.recipe || job.activity_id !== 1 || job.blueprint_type_id !== item.recipe.blueprintTypeId ||
        !integer(job.runs) || (job.status !== 'active' && job.status !== 'ready') ||
        !integer(job.output_location_id) || (job.output_location_id !== locationId && !offices.has(job.output_location_id)) ||
        (args.inventory === 'corporation' && args.hangarDivisions?.length !== 7)) return null;
    quantity += item.recipe.output * job.runs;
  }
  return integer(quantity, 0, limit) ? quantity : null;
}

function blueprintAtFactory(item: SupplyItem, library: Row[] | null, jobs: ReturnType<typeof indexOpenJobs>,
    offices: Set<number>, args: SupplyRequest, limited: boolean, knownLocations: Set<number>): Pick<SupplyMaterial, 'blueprint' | 'copyRuns'> {
  const unknown = { blueprint: 'unknown', copyRuns: null } as const;
  if (!library || !jobs || !item.recipe) return unknown;
  const busy = jobs.busy;
  let runs = 0, incomplete = false;
  for (const row of library) {
    if (!integer(row.type_id)) { incomplete = true; continue; }
    if (row.type_id !== item.recipe.blueprintTypeId || busy.has(row.item_id)) continue;
    if (!integer(row.location_id) || typeof row.location_flag !== 'string') { incomplete = true; continue; }
    const division = /^CorpSAG([1-7])$/.exec(row.location_flag);
    const personal = args.inventory === 'character';
    if (personal ? row.location_flag !== 'Hangar' : !division) { incomplete = true; continue; }
    if (division && !args.hangarDivisions?.includes(Number(division[1]))) continue;
    if (row.location_id !== args.factoryId && !offices.has(row.location_id)) {
      // An unresolved corporate office might still be at the factory.
      if (!personal && !knownLocations.has(row.location_id)) incomplete = true;
      continue;
    }
    if (row.runs === -1 && (row.quantity === -1 || integer(row.quantity))) return { blueprint: 'original', copyRuns: null };
    if (row.quantity === -2 && integer(row.runs, 0)) runs += row.runs;
    else incomplete = true;
  }
  // At the provider cutoff only a lower bound is claimed. An unmatched
  // office elsewhere cannot invalidate known runs in this factory.
  if (!Number.isSafeInteger(runs) || (limited ? !runs : incomplete)) return unknown;
  return runs ? { blueprint: 'copy', copyRuns: runs } : { blueprint: 'missing', copyRuns: null };
}

// Loaded stacks and anything inside a loaded container are separate from
// hangar inventory. Never subtract their quantities from the hangar ledger.
function withoutLoadedCargo(rows: Row[], shipId: number | null) {
  if (!rows.some(r => r.location_flag === 'Cargo')) return rows;
  // An explicit Cargo child of an observed singleton is outside selected
  // hangars even if the ship endpoint is unavailable or the pilot switched.
  const containers = new Set(rows.filter(r => r.is_singleton === true && r.quantity === 1).map(r => r.item_id));
  const children = new Map<number, number[]>(), loaded = new Set<number>();
  for (const row of rows) {
    if (row.location_type !== 'item' || !integer(row.location_id) || !integer(row.item_id)) continue;
    if (row.location_flag === 'Cargo' && (row.location_id === shipId || containers.has(row.location_id))) loaded.add(row.item_id);
    else {
      const nested = children.get(row.location_id) ?? [];
      nested.push(row.item_id);
      children.set(row.location_id, nested);
    }
  }
  for (const id of loaded) for (const child of children.get(id) ?? []) loaded.add(child);
  return shipId !== null && loaded.has(shipId) ? rows : rows.filter(row => !loaded.has(Number(row.item_id)));
}

const changed = () => new EveError('The selected connection changed. Refresh your connection before planning.', 409);

async function requireAccess(deps: Dependencies, user: string, args: SupplyRequest, signal: AbortSignal) {
  if (!user) throw new EveError('Sign in before checking supply.', 401);
  const connections = await manufacturingAbortable(() => deps.connections(user), signal);
  const connection = connections.find(c => c.characterId === args.characterId);
  if (!connection) throw new EveError('Select one of your connected characters.', 404);
  if (!integer(args.corporationId) || connection.corporationId !== args.corporationId) throw changed();
  if (!supplyAccess(args, connection)) throw new EveError('Access to the selected inventory or wallet is unavailable.', 403);
  return connections;
}

// Compare the active view's exact selection and grants, including every
// connected order owner for surplus. This digest grants no access and is
// never accepted from the client. A missing digest requires a full read.
async function viewBinding(user: string, args: SupplyRequest, connections: SupplyContext[]) {
  if (!globalThis.crypto?.subtle) return null;
  const roster = connections.filter(c => args.surplus || c.characterId === args.characterId)
    .sort((a, b) => a.characterId - b.characterId)
    .map(c => [c.characterId, c.corporationId, [...c.scopes].sort()]);
  const bytes = new TextEncoder().encode(JSON.stringify(['supply-view:v1', user, args, roster]));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

/** Recheck independent short-lived readings. No prior data crosses the
 * request boundary and no asset, skill, order or market read is implied. */
export function createSupplyRefreshReader(deps: Dependencies) {
  return async function refresh(user: string, selection: SupplyRequest, requested: SupplyRefreshSource[],
    options: { signal?: AbortSignal } = {}): Promise<SupplyRefresh> {
    const { characterId, corporationId, wallet } = selection;
    const { signal } = createManufacturingRequest(options.signal);
    const clock = createManufacturingEvaluationClock(deps.now);
    const before = await requireAccess(deps, user, selection, signal);
    const grants = before.find(c => c.characterId === characterId)!.scopes;
    if (requested.some(k => k !== 'wallet' && !grants.includes(navigationScopes[k])))
      throw new EveError('Check access to the selected readings.', 403);
    const binding = await viewBinding(user, selection, before);
    const unavailable = () => new EveError('Could not verify the refreshed supply readings.', 502);
    if (!binding) throw unavailable();
    const updates: SupplyRefresh = { selection, binding, checkedAt: '' };
    const stamps: Stamp[] = [];
    for (const part of requested) {
      const owner = part === 'wallet' ? wallet : 'character';
      const dataset = part !== 'wallet' ? part : wallet === 'corporation' ? 'wallet_balances' : 'wallet_balance';
      const active = part === 'wallet' ? signal : AbortSignal.any([signal, AbortSignal.timeout(4000)]);
      const value: unknown = await manufacturingAbortable(() =>
        deps[owner](user, { characterId, dataset }, active, { includeCacheTiming: true }), active);
      if (!record(value) || value.dataset !== dataset || value.characterId !== characterId ||
          ((value.entity !== undefined || owner === 'corporation') && value.entity !== owner) ||
          (value.pagination !== undefined && (!record(value.pagination) || value.pagination.kind !== 'none'))) throw unavailable();
      if (owner === 'corporation' ? value.corporationId !== corporationId : value.corporationId != null) throw changed();
      const observed = manufacturingExpiryTime(value.retrievedAt);
      if (observed === null || observed > clock.now()) throw unavailable();
      const expires = manufacturingPrivateExpiry(value, observed);
      if (!expires) throw unavailable();
      stamps.push({ retrievedAt: iso(observed), cacheExpires: expires });
      if (part === 'wallet') {
        const walletISK = balance(value.data, wallet === 'corporation' ? selection.walletDivision : undefined);
        if (walletISK === null) throw unavailable();
        updates.wallet = { walletISK, expires };
      } else if (part === 'location') {
        if (!record(value.data) || !integer(value.data.solar_system_id)) throw unavailable();
        const { station_id: station, structure_id: structure } = value.data;
        if (station !== undefined && structure !== undefined) throw unavailable();
        const dockId = station === undefined ? structure : station;
        if (dockId !== undefined && !integer(dockId)) throw unavailable();
        updates.location = { status: dockId === undefined ? 'undocked' : 'docked', dockId: dockId ?? null, locationExpires: expires };
      } else {
        if (!record(value.data) || !integer(value.data.ship_item_id) || !integer(value.data.ship_type_id)) throw unavailable();
        updates.ship = { shipId: value.data.ship_item_id, shipTypeId: value.data.ship_type_id, shipExpires: expires };
      }
      const after = await requireAccess(deps, user, selection, signal);
      if (binding !== await viewBinding(user, selection, after)) throw changed();
    }
    signal.throwIfAborted();
    const completed = clock.now();
    if (manufacturingSourceFreshness(stamps, completed, clock.latestObservedAt) !== 'fresh') throw unavailable();
    updates.checkedAt = iso(completed);
    return updates;
  };
}

/** All raw rows, page state and market caches die with this invocation. */
export function createSupplyReader(deps: Dependencies) {
  return async function read(user: string, args: SupplyRequest, items: SupplyItem[], options: { signal?: AbortSignal } = {}): Promise<SupplyEvidence> {
    if (!user) throw new EveError('Sign in before checking supply.', 401);
    const { characterId, corporationId, inventory, wallet, surplus } = args;
    const saleStation = surplus?.saleStationId ?? args.factoryId;
    const rules = new Map<number, SupplyRule>();
    for (const rule of args.rules) for (const typeId of rule.typeIds)
      if (!rules.has(typeId) || rule.typeIds.length === 1) rules.set(typeId, rule);
    const products = new Set([...rules].filter(([, rule]) => rule.policy === 'make' &&
      (rule.purpose === 'finished' || rule.purpose === 'dual')).map(([id]) => id));
    const includeCompleted = products.size > 0 || !!args.forecast;
    const sites = [...new Set([args.factoryId, ...args.reserveIds, ...args.pickupIds, ...args.deliveryIds,
      args.marketStationId, ...(args.stagingId ? [args.stagingId] : [])])];
    if (items.length < 1 || items.length > 24 || sites.length > 8) throw new EveError('Select up to 24 types and eight physical locations.');
    const { signal, checkFailure } = createManufacturingRequest(options.signal);
    const clock = createManufacturingEvaluationClock(deps.now), now = clock.now;
    const market = (deps.market ?? createManufacturingMarketReader)({ now, retainBooks: false, firstLevelOnly: true });
    const useCorp = inventory === 'corporation' || wallet === 'corporation';
    const connections = await requireAccess(deps, user, args, signal);
    const binding = await viewBinding(user, args, connections);
    const granted = (id: number, scope: string) => connections.find(c => c.characterId === id)?.scopes.includes(scope);
    // Extra owner reads belong only to an explicit surplus request. Recheck
    // both membership and order grants before exposing any conclusions.
    function orderRoster(list: SupplyContext[]) {
      if (list.length > 8 || new Set(list.map(c => c.characterId)).size !== list.length ||
          list.some(c => !integer(c.characterId) || !Array.isArray(c.scopes) || !c.scopes.includes('esi-markets.read_character_orders.v1') ||
            (useCorp && c.characterId === characterId && !c.scopes.includes('esi-markets.read_corporation_orders.v1')))) return null;
      const structures = list.find(c => c.characterId === characterId)?.scopes.includes('esi-universe.read_structures.v1');
      return JSON.stringify([list.map(c => c.characterId).sort((a, b) => a - b), structures]);
    }
    const roster = surplus ? orderRoster(connections) : null;
    const issues = new Set<string>(), sources: SupplyEvidence['sources'] = [];
    async function attempt<T>(work: () => Promise<T>): Promise<T | null> {
      try { return await manufacturingAbortable(work, signal); }
      catch (error) { checkFailure(error); return null; }
    }
    async function fetchPrivate(owner: SupplyOwner, dataset: string, parameters?: Row, requestedId = characterId, optional?: AbortSignal) {
      const timing = { includeCacheTiming: true };
      const read = () => dataset === 'orders' ?
        deps.legacy(user, { entity: owner, dataset, characterId: requestedId, ...(owner === 'corporation' ? { page: Number(parameters?.page) } : {}) }, signal, timing) :
        deps[owner](user, { characterId, dataset, ...(parameters ? { parameters } : {}) }, optional ?? signal, timing);
      const value: unknown = optional ? await manufacturingAbortable(read, optional) : await attempt(read);
      if (value === null) return null;
      if (!record(value) || value.dataset !== dataset || value.characterId !== requestedId ||
          ((value.entity !== undefined || owner === 'corporation' || dataset === 'orders') && value.entity !== owner) ||
          (owner === 'character' && value.corporationId != null)) {
        throw new EveError('Supply data did not match the requested owner.', 502);
      }
      if (owner === 'corporation' && value.corporationId !== corporationId) throw changed();
      const received = now(), observed = manufacturingExpiryTime(value.retrievedAt);
      if (observed === null || observed > received) return null;
      return { value, stamp: { retrievedAt: iso(observed), cacheExpires: manufacturingPrivateExpiry(value, observed) } };
    }
    async function rows(owner: SupplyOwner, dataset: 'orders' | 'assets' | 'industry_jobs' | 'blueprints', requestedId = characterId, optional?: AbortSignal): Promise<Snapshot<Row[]>> {
      const paged = owner === 'corporation' || dataset === 'assets' || dataset === 'blueprints';
      const key = dataset === 'orders' ? 'order_id' : dataset === 'industry_jobs' ? 'job_id' : 'item_id';
      const result: Snapshot<Row[]> = { label: owner + ' ' + dataset.replace('_', ' '), data: null, stamps: [] };
      if (surplus && dataset === 'orders' && !granted(requestedId, 'esi-markets.read_' + owner + '_orders.v1')) return result;
      const data: Row[] = [], seen = new Set<number>();
      const inventoryFeed = dataset === 'assets' || dataset === 'blueprints';
      const pageLimit = inventoryFeed ? 50 : 5;
      let total: number | null = null, modified: number | null = null;
      for (let page = 1; page <= pageLimit; page++) {
        const parameters = { ...(paged ? { page } : {}), ...(dataset === 'industry_jobs' ? { includeCompleted } : {}) };
        const response = await fetchPrivate(owner, dataset, parameters, requestedId, optional);
        if (!response) return result;
        const { value, stamp } = response;
        result.stamps.push(dataset === 'assets' ? { ...stamp, observedAt: assetObservation(value, Date.parse(stamp.retrievedAt)) } : stamp);
        if (!Array.isArray(value.data) || value.data.length > (inventoryFeed ? 1000 : 10000)) return result;
        if (!paged && (!singleResponse(value) || (record(value.pagination) &&
            (value.pagination.kind !== 'none' || !singleResponse(value.pagination))))) return result;
        const updated = manufacturingExpiryTime(value.lastModified);
        if (page > 1 && updated !== modified) return result;
        modified = updated;
        for (const row of value.data) {
          if (!record(row) || !integer(row[key]) || seen.has(row[key]) ||
              (dataset === 'orders' && !validOrder(row, owner === 'character', Date.parse(stamp.retrievedAt))) ||
              (dataset === 'industry_jobs' && (!integer(row.facility_id) || !integer(row.blueprint_id) || !integer(row.activity_id) ||
                (!openJob(row) && !(includeCompleted && ['delivered', 'cancelled', 'reverted'].includes(row.status as string)))))) return result;
          seen.add(row[key]);
          data.push(row);
        }
        if (!paged) return { ...result, data };
        const p = dataset === 'orders' ? value : value.pagination;
        if (!record(p) || (dataset !== 'orders' && p.kind !== 'page') || p.page !== page || !integer(p.pages, page, pageLimit) ||
            (total !== null && total !== p.pages) || !consistentPage(p, page, p.pages)) return result;
        // A missing slice can hide a listing or a busy blueprint just as easily as a stack.
        if (p.pages > 1 && (!value.data.length || modified === null || modified > Date.parse(stamp.retrievedAt))) return result;
        total = p.pages;
        if (page === total) return { ...result, data };
      }
      return result;
    }

    const assets = await rows(inventory, 'assets');
    const jobs = await rows(inventory, 'industry_jobs');
    const library = items.some(item => item.recipe) ? await rows(inventory, 'blueprints') : null;
    const walletRead = await fetchPrivate(wallet, wallet === 'corporation' ? 'wallet_balances' : 'wallet_balance');
    const personalOrders = await rows('character', 'orders');
    const corpOrders = useCorp ? await rows('corporation', 'orders') : null;
    const orderReads = [personalOrders, ...(corpOrders ? [corpOrders] : [])];
    if (surplus && roster) {
      for (const c of connections) {
        if (orderReads.some(read => !read.data || read.data.length > 2000)) break;
        if (c.characterId !== characterId) orderReads.push(await rows('character', 'orders', c.characterId));
      }
    }
    const ownerStamps = orderReads.flatMap(read => read.stamps);
    const excluded = [...new Set(orderReads.flatMap(read => read.data?.map(row => Number(row.order_id)) ?? []))];
    const complete = (!surplus || (!!roster && orderReads.length === connections.length + Number(useCorp))) &&
      orderReads.every(read => read.data !== null) && excluded.length <= 2000;
    if (surplus && connections.length > 8) issues.add('Owner order coverage is limited to eight connected characters.');
    if (excluded.length > 2000) issues.add('Over 2,000 owned orders exceed the quote exclusion limit.');
    const systems = new Map<number, Snapshot<number>>();
    async function resolveSystem(id: number) {
      const cached = systems.get(id);
      if (cached) return cached;
      const label = 'Location ' + id;
      let site: Snapshot<number>;
      if (id >= 1e12) {
        const structure = !surplus || granted(characterId, 'esi-universe.read_structures.v1')
          ? await fetchPrivate('character', 'structure', { structureId: id }) : null;
        const data = structure?.value.data;
        const system = record(data) && (data.structure_id === undefined || data.structure_id === id) &&
          integer(data.solar_system_id) ? data.solar_system_id : null;
        site = { label, data: system, stamps: structure ? [structure.stamp] : [] };
      } else {
        const station = await attempt(() => market.stockStation(id, { signal }));
        site = { label, data: station?.solarSystemId ?? null, stamps: station ? [station] : [] };
      }
      systems.set(id, site);
      return site;
    }
    const facilityChecks = new Map<number, Snapshot<number>>();
    for (const id of sites) {
      // An observed station root is already authoritative when assets are
      // complete. Empty sites and structure IDs require explicit confirmation.
      if (assets.data?.some(row => row.location_id === id && row.location_type === 'station')) continue;
      facilityChecks.set(id, await resolveSystem(id));
    }
    const catalog = await attempt(() => (deps.catalogStatus ?? readManufacturingCatalogStatus)({ signal }));
    const quotes = new Map<number, { sell: Quote | null; buy: Quote | null }>();
    const localQuotes = new Map<number, Quote | null>();
    const listings = new Map<number, Snapshot<boolean> & { deadlines: number[] }>();
    const canQuote = complete && args.otherOwnedOrdersReviewed;
    if (canQuote) {
      const quote = (typeId: number, side: 'buy_materials' | 'sell_output', stationId = args.marketStationId, regionId = args.marketRegionId) => attempt(() => market.quote({
        stationId, regionId, typeId, side, excludeOrderIds: excluded,
        ownOrdersComplete: true, quantity: limit, maxPages: 2,
      }, { signal }));
      // Do not request prices for ingredients that a known stale recipe
      // cannot establish. Recheck the catalog at completion as well.
      const requested = catalog?.status === 'current' ? items : items.filter(item => rules.has(item.typeId));
      // Four requests at a time share one station check.
      for (let i = 0; i < requested.length; i += 2) {
        await Promise.all(requested.slice(i, i + 2).map(async ({ typeId }) => {
          const [sell, buy] = await Promise.all([quote(typeId, 'buy_materials'), quote(typeId, 'sell_output')]);
          quotes.set(typeId, { sell, buy });
        }));
      }
      if (surplus && catalog?.status === 'current') {
        // A character may also see orders placed on behalf of a corporation.
        // Count only personal sells and the selected corporation's own feed.
        const sells = orderReads.flatMap(read => (read.data ?? []).filter(row =>
          (read === corpOrders || !row.is_corporation) && !row.is_buy_order && activeOrder(row, clock.latestObservedAt)));
        let remaining = 12;
        for (const item of items) {
          if (!item.recipe || rules.get(item.typeId)?.policy !== 'make' || products.has(item.typeId)) continue;
          const factory = await resolveSystem(args.factoryId);
          const stamps = [...ownerStamps, ...factory.stamps], deadlines: number[] = [];
          let known = factory.data === surplus.factorySystemId, listed = false;
          if (!known) issues.add('Confirm the factory site and solar system before checking local listings.');
          if (known && saleStation !== args.factoryId) {
            const station = saleStation < 1e12 ? await resolveSystem(saleStation) : null;
            if (station) stamps.push(...station.stamps);
            known = station?.data === surplus.factorySystemId;
            if (!known) issues.add('Confirm the selected sale station is in the factory system.');
          }
          for (const row of sells) {
            if (row.type_id !== item.typeId || !known) continue;
            const id = Number(row.location_id);
            if (!systems.has(id) && remaining <= 0) {
              issues.add('Listing checks are limited to twelve additional locations.');
              known = false;
              break;
            }
            if (!systems.has(id)) remaining--;
            const location = await resolveSystem(id);
            stamps.push(...location.stamps);
            if (location.data === null) known = false;
            if (location.data === surplus.factorySystemId) {
              listed = true;
              deadlines.push(orderExpiry(row));
            }
          }
          const typeId = item.typeId;
          listings.set(typeId, { label: 'Type ' + typeId + ' factory listings', data: known ? listed : null, stamps, deadlines });
          if (known && !listed && saleStation < 1e12) {
            const same = saleStation === args.marketStationId && surplus.factoryRegionId === args.marketRegionId;
            localQuotes.set(typeId, same ? quotes.get(typeId)?.sell ?? null :
              await quote(typeId, 'buy_materials', saleStation, surplus.factoryRegionId));
          }
        }
      }
    } else issues.add('Review your other orders and confirm complete owner order coverage before using competitive prices.');

    // These optional readings expire much faster than the plan. Read them
    // last, with a separate deadline, and do not retain ship names or fits.
    async function readNavigation(dataset: keyof typeof navigationScopes) {
      if (!granted(characterId, navigationScopes[dataset])) return null;
      const active = AbortSignal.any([signal, AbortSignal.timeout(4000)]);
      const value: unknown = await manufacturingAbortable(() =>
        deps.character(user, { characterId, dataset }, active, { includeCacheTiming: true }), active
      ).catch(() => { signal.throwIfAborted(); return null; });
      if (!record(value) || value.characterId !== characterId || value.dataset !== dataset || value.corporationId != null ||
          (value.entity !== undefined && value.entity !== 'character') || !record(value.data) ||
          (value.pagination !== undefined && (!record(value.pagination) || value.pagination.kind !== 'none'))) return null;
      const observed = manufacturingExpiryTime(value.retrievedAt);
      if (observed === null || observed > now()) return null;
      const expires = manufacturingPrivateExpiry(value, observed);
      return expires ? { data: value.data, retrievedAt: iso(observed), cacheExpires: expires,
        observedAt: assetObservation(value, observed) } : null;
    }
    const [location, ship] = await Promise.all([readNavigation('location'), readNavigation('ship')]);
    // Corporation stock cannot establish the pilot's cargo. Reuse an existing
    // personal snapshot when possible and keep the optional read isolated.
    const assetScope = 'esi-assets.read_assets.v1';
    const station = location?.data.station_id, structure = location?.data.structure_id;
    const observedDock = integer(station) && structure === undefined ? station :
      integer(structure) && station === undefined ? structure : null;
    const dockSystem = observedDock && systems.get(observedDock)?.data;
    const canCheckHold = catalog?.status === 'current' && location && ship && granted(characterId, assetScope) &&
      integer(location.data.solar_system_id) && integer(ship.data.ship_item_id) && integer(ship.data.ship_type_id) &&
      observedDock !== null && observedDock !== ship.data.ship_item_id && !sites.includes(ship.data.ship_item_id) &&
      (dockSystem == null || dockSystem === location.data.solar_system_id) &&
      manufacturingSourceFreshness([location, ship, catalog], now(), clock.latestObservedAt) === 'fresh';
    const needsSkill = canCheckHold && ship ? supplyHoldSkill(Number(ship.data.ship_type_id)) : null;
    const [pilotAssets, skillRead] = await Promise.all([
      inventory === 'character' ? assets : canCheckHold
        ? rows('character', 'assets', characterId, AbortSignal.any([signal, AbortSignal.timeout(4000)]))
          .catch(() => { signal.throwIfAborted(); return null; })
        : null,
      needsSkill !== null ? readNavigation('skills') : null,
    ]);
    // The character may have lost access while paginating.
    const current = await requireAccess(deps, user, args, signal);
    const stable = binding && binding === await viewBinding(user, args, current);
    signal.throwIfAborted();
    const completed = now(), latest = clock.latestObservedAt;
    function usable<T>({ label, data, stamps }: Snapshot<T>, deadlines: number[] = []): T | null {
      const freshness = manufacturingSourceFreshness(stamps, completed, latest);
      const status = freshness === 'stale' || deadlines.some(t => t <= latest) ? 'stale' : data === null ? 'unknown' : freshness;
      sources.push({ label, status, expires: earliest([...stamps.map(s => manufacturingExpiryTime(s.cacheExpires)), ...deadlines]) });
      if (status === 'fresh') return data;
      issues.add(label + (status === 'stale' ? ' expired during the snapshot.' : ' is unavailable, incomplete or unconfirmed.'));
      return null;
    }
    const currentCatalog = usable({ label: 'Industry catalog', data: catalog?.status === 'current' ? true : null, stamps: catalog ? [catalog] : [] });
    if (catalog?.status === 'update_required')
      issues.add('Industry catalog update required. Refresh the catalog before relying on recipes or cargo volumes.');
    const assetsRead = usable(assets), allJobs = usable(jobs);
    // Validate every advertised page before retaining even a positive
    // match. A possibly truncated library cannot prove absence or ME.
    const limited = (library?.data?.length ?? 0) >= 25000;
    const matches = library && usable(limited ? { ...library, label: inventory + ' blueprint matches' } : library);
    if (limited && library) {
      sources.push({ label: library.label, status: 'unknown', expires: earliest(library.stamps.map(s => manufacturingExpiryTime(s.cacheExpires))) });
      issues.add('Blueprint coverage may be truncated at 25,000 records. Only verified factory matches count. Copy runs are a lower bound. Check unmatched blueprints manually.');
    }
    const jobRows = allJobs?.filter(openJob) ?? null;
    const activeInput = products.size && currentCatalog && jobRows ? productionInputs(jobRows) : null;
    const navigation: Navigation = { status: 'unknown', dockId: null, shipId: null, shipTypeId: null, locationExpires: null, shipExpires: null };
    const scopes = current.find(c => c.characterId === characterId)?.scopes;
    if (location && scopes?.includes(navigationScopes.location) && manufacturingSourceFreshness([location], completed, latest) === 'fresh') {
      const { solar_system_id: system } = location.data;
      if (integer(system)) {
        if (station === undefined && structure === undefined) navigation.status = 'undocked';
        else if (observedDock !== null && (dockSystem == null || dockSystem === system)) {
          navigation.status = 'docked';
          navigation.dockId = observedDock;
        }
        if (navigation.status !== 'unknown') navigation.locationExpires = location.cacheExpires;
      }
    }
    if (ship && scopes?.includes(navigationScopes.ship) && manufacturingSourceFreshness([ship], completed, latest) === 'fresh') {
      const { ship_item_id: id, ship_type_id: type } = ship.data;
      const asset = assetsRead?.find(row => row.item_id === id);
      // A newer location can select the origin. A discrepant older asset
      // page can never establish free space or put a stack at that origin.
      const locationNewer = location?.observedAt != null && assets.stamps.length > 0 &&
        assets.stamps.every(s => s.observedAt != null && s.observedAt < location.observedAt!);
      if (integer(id) && (id === navigation.dockId || (!locationNewer && navigation.status === 'docked' &&
          asset?.location_type === 'station' && asset.location_id !== navigation.dockId))) {
        issues.add('The active ship and dock records disagree. Check the pickup and free space manually.');
        navigation.status = 'unknown';
        navigation.dockId = null;
        navigation.locationExpires = null;
      } else if (integer(id) && integer(type) && !sites.includes(id) &&
          (!asset || (asset.type_id === type && asset.is_singleton === true))) {
        navigation.shipId = id;
        navigation.shipTypeId = type;
        navigation.shipExpires = ship.cacheExpires;
      }
    }
    if (currentCatalog && navigation.shipTypeId !== null) {
      const hull = findPublishedManufacturingItem(navigation.shipTypeId);
      if (hull?.categoryId === 6) navigation.shipName = hull.name;
    }
    const assetRows = assetsRead && withoutLoadedCargo(assetsRead, navigation.shipId);
    // The asset endpoint can be older than the active ship reading. Only
    // report positively observed direct stacks with their own snapshot date.
    const cargo = new Map<number, number | null>();
    const asOf = earliest(assets.stamps.map(s => s.observedAt ?? null));
    if (inventory === 'character' && navigation.shipId && assetsRead && asOf) {
      for (const row of assetsRead) {
        if (row.location_id !== navigation.shipId || row.location_flag !== 'Cargo' || !integer(row.type_id)) continue;
        const valid = row.location_type === 'item' && row.item_id !== navigation.shipId &&
          typeof row.is_singleton === 'boolean' && (!row.is_singleton || row.quantity === 1);
        const previous = cargo.get(row.type_id);
        const total = valid && previous !== null && integer(row.quantity, 1, limit)
          ? (previous ?? 0) + row.quantity : null;
        cargo.set(row.type_id, integer(total, 1, limit) ? total : null);
      }
    }
    const walletISK = usable({ label: wallet + ' wallet', stamps: walletRead ? [walletRead.stamp] : [],
      data: balance(walletRead?.value.data, wallet === 'corporation' ? args.walletDivision : undefined) });
    const verified = sites.filter(id => facilityChecks.has(id) ? usable(facilityChecks.get(id)!) : !!assetRows);
    if (verified.length !== sites.length) issues.add('Could not confirm stock locations ' + sites.filter(id => !verified.includes(id)).join(', ') + '.');
    if (canQuote && ![...quotes.values()].some(q => q.sell || q.buy))
      issues.add('Market service and region could not be confirmed at ' + args.marketStationId + '.');
    // A stale catalog cannot establish recipe links. Do not retain orphaned
    // implicit ingredients after withdrawing the recipes that requested them.
    const visible = currentCatalog ? items : items.filter(item => rules.has(item.typeId));
    const typeIds = visible.map(item => item.typeId);
    // An order can end before the provider cache expires. Only orders
    // contributing to a current bid or a hub listing shorten its lifetime.
    // Local factory sales have their own per-type deadlines above.
    const wanted = new Set(typeIds), bids = new Set<number>();
    const byType = new Map<number, Row[]>(), deadlines = new Map<Snapshot<Row[]>, number[]>();
    const inventoryOrders = inventory === 'character' ? personalOrders : corpOrders;
    for (const read of orderReads) {
      let next = Infinity;
      for (const row of read.data ?? []) {
        const typeId = Number(row.type_id);
        if (!wanted.has(typeId) || !row.volume_remain) continue;
        const selected = read === inventoryOrders && (read === corpOrders || !row.is_corporation);
        if (!row.is_buy_order && !(selected && products.has(typeId) && row.location_id === args.marketStationId)) continue;
        const end = orderExpiry(row);
        if (end <= latest) continue;
        next = Math.min(next, end);
        if (row.is_buy_order) bids.add(typeId);
        if (selected) {
          let bucket = byType.get(typeId);
          if (!bucket) { bucket = []; byType.set(typeId, bucket); }
          bucket.push(row);
        }
      }
      if (Number.isFinite(next)) deadlines.set(read, [next]);
    }
    const personal = usable(personalOrders, deadlines.get(personalOrders));
    const corp = corpOrders && usable(corpOrders, deadlines.get(corpOrders));
    const connected = !surplus || usable({ label: 'Connected owner orders', stamps: ownerStamps,
      data: complete && roster === orderRoster(current) ? true : null }, [...deadlines.values()].flat());
    const selectedOrders = inventory === 'character' ? personal : corp;
    const ordersConfirmed = !!connected && !!personal && (!useCorp || !!corp);
    const jobIndex = indexOpenJobs(jobRows, sites, typeIds);
    const usage = args.forecast && factoryUsage(allJobs, limited ? null : matches, !!currentCatalog, args.factoryId, wanted,
      args.forecast.windowDays, completed, Date.parse(jobs.stamps[0]?.retrievedAt ?? ''));
    const working = inventory === 'corporation' ? args.hangarDivisions : undefined;
    const freight = (siteId: number) => args.freight?.filter(r => r.siteId === siteId).map(r => r.division) ?? [];
    // Reuse only fresh, independent facility lookups made for listing
    // checks. An order address by itself cannot locate an office.
    const outside = inventory === 'corporation' && assetRows && surplus && ordersConfirmed
      ? [...systems].filter(([id, site]) => !sites.includes(id) && integer(site.data) &&
          manufacturingSourceFreshness(site.stamps, completed, latest) === 'fresh').slice(0, 16)
      : [];
    const verifiedOutsideFacilityIds = outside.length ? usable({
      label: 'Outside stock locations', stamps: outside.flatMap(([, site]) => site.stamps), data: outside.map(([id]) => id),
    }) ?? [] : [];
    const stock = projectStockByFacility({ rows: assetRows ?? [], resourceEntity: inventory, verifiedFacilityIds: verified, verifiedOutsideFacilityIds,
      materialTypeIds: typeIds, providerComplete: assetRows !== null, separateDeliveries: true },
      id => working?.concat(freight(id)), true);
    for (const [id, projection] of stock) {
      for (const issue of projection.issues) issues.add('Location ' + id + ' — ' + issue);
    }
    const offices = new Map(sites.map(id => [id, new Set<number>()]));
    const knownLocations = new Set([...verified, ...verifiedOutsideFacilityIds]);
    if (inventory === 'corporation' && assetRows) for (const row of assetRows) {
      if (row.location_flag !== 'OfficeFolder' || !integer(row.type_id) || row.quantity !== 1 || row.is_singleton !== true ||
          (row.is_blueprint_copy !== undefined && row.is_blueprint_copy !== false) || !integer(row.item_id) ||
          !integer(row.location_id) || !['station', 'item', 'other'].includes(row.location_type as string) ||
          sites.includes(row.item_id) || verifiedOutsideFacilityIds.includes(row.item_id)) continue;
      if (verified.includes(row.location_id)) offices.get(row.location_id)?.add(row.item_id);
      if (verified.includes(row.location_id) || verifiedOutsideFacilityIds.includes(row.location_id) || row.location_type === 'station')
        knownLocations.add(row.item_id);
    }
    function price(typeId: number, side: 'buy' | 'sell' | 'factory sell') {
      const local = side === 'factory sell';
      const q = local ? localQuotes.get(typeId) : quotes.get(typeId)?.[side];
      const stationId = local ? saleStation : args.marketStationId;
      if (!q) {
        if (quotes.size) issues.add('Market ' + stationId + ' has unconfirmed ' + side + ' prices for type ' + typeId + '.');
        return null;
      }
      const deadline = manufacturingExpiryTime(q.validUntil);
      const first = q.priceLevels[0];
      const verifiedQuote = ordersConfirmed && q.typeId === typeId && q.stationId === stationId &&
        (local ? surplus && q.regionId === surplus.factoryRegionId && q.solarSystemId === surplus.factorySystemId : q.regionId === args.marketRegionId) &&
        q.side === (side === 'buy' ? 'sell_output' : 'buy_materials') && q.exclusionsVerified && q.completePages &&
        !q.pagination.changedDuringRead && q.sourceFreshness === 'fresh' && (!first || deadline !== null);
      const stamps = [...q.sources, ...ownerStamps];
      const value = usable({ label: 'Type ' + typeId + ' ' + side + ' book', stamps, data: verifiedQuote ? q : null },
        deadline === null ? [] : [deadline]);
      if (value && !first) issues.add('No competing ' + side + ' order at ' + stationId + ' for type ' + typeId + '.');
      if (!value || !first) return null;
      return { price: first.priceISK, expires: sources[sources.length - 1].expires,
        asOf: side === 'sell' ? sellObservation(value) : null };
    }
    const workingSites = sites.filter(id => id !== args.marketStationId || id === args.factoryId);
    const byLocation = args.reserveBands?.length || args.rules.some(rule => rule.reserveBands?.length || rule.factoryMax !== undefined);
    const materials = visible.map((original): SupplyMaterial => {
      const item = currentCatalog ? original : { ...original, recipe: null, volumeM3: null };
      const sell = price(item.typeId, 'sell'), buy = price(item.typeId, 'buy');
      const listing = listings.get(item.typeId);
      const ownLocalSell = currentCatalog && connected && listing ? usable(listing, listing.deadlines) : null;
      const localSellISK = ownLocalSell === false ? price(item.typeId, 'factory sell')?.price ?? null : null;
      const orders = selectedOrders ? byType.get(item.typeId) ?? [] : null;
      // Hub purchases for sale products stay at the hub even if a new plan
      // also needs one of those products as an ingredient.
      const eligible = products.has(item.typeId) ? workingSites : sites;
      const pendingBuy = pending(item, eligible, orders);
      if (pendingBuy === null && orders) issues.add('Type ' + item.typeId + ' has uncertain buy-order delivery coverage.');
      const positions = sites.map(locationId => {
        const projection = stock.get(locationId);
        const known = projection?.quantities.find(q => q.typeId === item.typeId);
        const split = (divisions: number[]) => divisions.map(division => ({
          division, quantity: projection && known ? projection.byDivision[division]?.[item.typeId] ?? 0 : null,
        }));
        const work = working && split(working);
        const routed = split(freight(locationId));
        // The union is used for one projection only. Never feed an outbound
        // division back into production, surplus or reserve calculations.
        const available = !known ? null : work
          ? work.reduce((total, row) => total + row.quantity!, 0)
          : known.quantity;
        const output = verified.includes(locationId) ? incoming(item, locationId, jobIndex, offices.get(locationId)!, args) : null;
        if (output === null && jobRows) issues.add('Type ' + item.typeId + ' has unconfirmed job output at ' + locationId + '. Check its recipe, output location and division.');
        // A separate sale hub still needs space for its own purchases.
        // Only the working-supply total above excludes these receipts.
        const receipts = byLocation ? pending(item, [locationId], orders) : undefined;
        if (receipts === null && orders && !eligible.includes(locationId))
          issues.add('Type ' + item.typeId + ' has uncertain buy-order delivery coverage at sale hub ' + locationId + '.');
        return {
          locationId, incoming: output, available,
          ...(receipts === undefined ? {} : { pendingBuy: receipts }),
          ...(work ? { working: work } : {}), ...(routed.length ? { freight: routed } : {}),
          deliveries: args.deliveryIds.includes(locationId) ? projection?.deliveries?.find(q => q.typeId === item.typeId)?.quantity ?? null : null,
        };
      });
      const quantity = cargo.get(item.typeId);
      let product: SupplyMaterial['product'];
      if (products.has(item.typeId)) {
        const listed = orders?.reduce((total, row) => !row.is_buy_order && row.type_id === item.typeId &&
          row.location_id === args.marketStationId ? total + Number(row.volume_remain) : total, 0);
        product = {
          delivered: factoryOutput(item, allJobs, args.factoryId, true),
          pending: factoryOutput(item, allJobs, args.factoryId, false),
          activeInput: activeInput?.(item.typeId) ?? null,
          hubListed: integer(listed, 0, limit) ? listed : null,
        };
        if (Object.values(product).includes(null)) issues.add('Check production or listing coverage for type ' + item.typeId + '.');
      }
      return { ...item, stock: positions, pendingBuy, ...(usage ? { usage: usage(item.typeId) } : {}),
        ...(surplus ? { ownLocalSell, localSellISK } : {}),
        ...(product ? { product } : {}),
        ...(asOf && integer(quantity, 1, limit) ? { cargo: { quantity, asOf } } : {}),
        ownBid: ordersConfirmed ? bids.has(item.typeId) : null,
        ...blueprintAtFactory(item, verified.includes(args.factoryId) ? matches : null, jobIndex, offices.get(args.factoryId)!, args, limited, knownLocations),
        lowestSell: sell?.price ?? null, highestBuy: buy?.price ?? null,
        ...(sell?.asOf ? { sellAsOf: sell.asOf } : {}),
        marketExpires: earliest([sell, buy].flatMap(level => level ? [manufacturingExpiryTime(level.expires)] : [])),
      };
    });
    const { shipId, shipTypeId, dockId, locationExpires, shipExpires } = navigation;
    if (shipId && shipTypeId && dockId && locationExpires && shipExpires) {
      const asOf = earliest(pilotAssets?.stamps.map(s => s.observedAt ?? null) ?? []);
      const supported = currentCatalog && canCheckHold && scopes?.includes(assetScope) && pilotAssets?.data &&
        manufacturingSourceFreshness(pilotAssets.stamps, completed, latest) === 'fresh';
      if (supported && pilotAssets?.data && asOf && catalog) {
        const skills = skillRead && scopes?.includes(navigationScopes.skills) &&
          manufacturingSourceFreshness([skillRead], completed, latest) === 'fresh' && Array.isArray(skillRead.data.skills)
          ? skillRead.data.skills : null;
        const cutoff = Date.parse(asOf) + 60000, older = cutoff <= latest;
        const priced = args.cargoLimitISK !== undefined && !older
          ? materials.filter(item => item.sellAsOf && item.lowestSell && item.marketExpires) : undefined;
        const estimate = estimateSupplyHold({ shipId, shipTypeId, dockId, profileCapacityM3: args.capacityM3,
          assets: pilotAssets.data, skills, sellPrices: priced && new Map(priced.map(item => [item.typeId, item.lowestSell!])) });
        const expires = earliest([
          Date.parse(locationExpires), Date.parse(shipExpires), manufacturingExpiryTime(catalog.cacheExpires),
          ...pilotAssets.stamps.map(s => manufacturingExpiryTime(s.cacheExpires)),
          ...(skills && skillRead && estimate.basis === 'hull' ? [Date.parse(skillRead.cacheExpires)] : []),
          ...(older ? [] : [cutoff]),
          ...(priced && estimate.aboardISK && estimate.aboardISK !== '0.00'
            ? priced.map(item => manufacturingExpiryTime(item.marketExpires)) : []),
        ]);
        navigation.hold = { ...estimate, asOf, expires,
          ...(older ? { older: true, reason: 'Cargo snapshot is at least one minute old. Confirm on board. ' + estimate.reason } : {}) };
      } else {
        navigation.hold = { capacityM3: null, usedM3: null, freeM3: null, basis: 'unknown', asOf: null, expires: null,
          reason: 'Current cargo requires complete, dated personal assets and a current item catalog. Enter free space manually.' };
      }
    }
    if (args.cargoLimitISK !== undefined && navigation.hold) navigation.hold.aboardISK ??= null;
    return { items: materials, walletISK, generatedAt: iso(completed), sources, issues: [...issues], navigation,
      ...(stable ? { binding } : {}) };
  };
}

const readers = {
  connections: listConnections, character: readCharacterData, corporation: readCorporationData, legacy: readEve,
};
export const readSupplyEvidence = createSupplyReader(readers);
export const readSupplyRefresh = createSupplyRefreshReader(readers);
