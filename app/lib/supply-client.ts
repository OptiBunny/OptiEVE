import { checkSupplySettings, supplyLocations, type SupplyAction, type SupplyProfiles } from './supply-settings';
import type { SupplyRequest, SupplyResult } from './supply-types';
import type { SupplyRefresh, SupplyRefreshSource } from './supply-evidence';
import { matchesTrips, parseTripAction, type TripAction, type TripList } from './supply-trip-data';
import { isOverviewText } from './overview-summary';

export class SupplyClientError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}

function check(condition: unknown): asserts condition {
  if (!condition) throw new SupplyClientError('The response did not match this selection. Reload Supply Manager.');
}
function fields(value: unknown, names: string) {
  const keys = names.split(' ');
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k)));
}
const text = (value: string, max = 256) => typeof value === 'string' && value.trim() && value.length <= max && isOverviewText(value);
const id = (value: number) => Number.isSafeInteger(value) && value > 0;
const quantity = (n: number | null) => n === null || (Number.isSafeInteger(n) && n >= 0 && n <= 1e12);
const money = (s: string) => typeof s === 'string' && /^(0|[1-9]\d{0,12})\.\d{2}$/.test(s) && Number(s) <= 1e12;
const stamp = (s: string) => typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 19) === s.slice(0, 19);
function same(actual: unknown, expected: unknown): boolean {
  if (actual === expected) return true;
  if (!actual || !expected || typeof actual !== 'object' || typeof expected !== 'object' ||
      Array.isArray(actual) !== Array.isArray(expected)) return false;
  const entries = Object.entries(expected).filter(([, value]) => value !== undefined);
  return Object.keys(actual).length === entries.length && entries.every(([key, value]) =>
    Object.hasOwn(actual, key) && same((actual as Record<string, unknown>)[key], value));
}

function supply(value: unknown, request: SupplyRequest, previousBinding?: string) {
  const result = value as SupplyResult;
  fields(result, 'selection evidence');
  check(same(result.selection, request));
  const e = result.evidence;
  fields(e, 'items walletISK generatedAt sources issues' + (e?.navigation === undefined ? '' : ' navigation') +
    (e?.binding === undefined ? '' : ' binding'));
  if (e.binding !== undefined) check(typeof e.binding === 'string' && /^[a-f0-9]{64}$/.test(e.binding));
  check(stamp(e.generatedAt) && Array.isArray(e.sources) && e.sources.length > 0 && e.sources.length <= 128);
  if (e.navigation !== undefined) {
    const n = e.navigation;
    fields(n, 'status dockId shipId shipTypeId locationExpires shipExpires' +
      (n?.shipName === undefined ? '' : ' shipName') + (n?.hold === undefined ? '' : ' hold'));
    const deadline = (v: string | null) => !!v && stamp(v) && Date.parse(v) > Date.parse(e.generatedAt);
    check(['docked', 'undocked', 'unknown'].includes(n.status));
    check(n.status === 'docked' ? n.dockId !== null && id(n.dockId) : n.dockId === null);
    check(n.status === 'unknown' ? n.locationExpires === null : deadline(n.locationExpires));
    check(n.shipExpires === null ? n.shipId === null && n.shipTypeId === null :
      deadline(n.shipExpires) && n.shipId !== null && id(n.shipId) && n.shipTypeId !== null && id(n.shipTypeId));
    if (n.shipName !== undefined) check(n.shipId && text(n.shipName, 256));
    if (n.hold !== undefined) {
      const h = n.hold;
      fields(h, 'capacityM3 usedM3 freeM3 basis asOf expires reason' +
        (h?.aboardISK === undefined ? '' : ' aboardISK') +
        (h?.older === undefined ? '' : ' older') + (h?.assumedOnline === undefined ? '' : ' assumedOnline'));
      check(n.shipId && n.dockId && n.locationExpires && n.shipExpires && text(h.reason, 512));
      if (h.aboardISK !== undefined) {
        check(request.cargoLimitISK !== undefined);
        check(h.aboardISK === null || (money(h.aboardISK) && h.basis !== 'unknown' && !h.older &&
          (h.aboardISK === '0.00') === (Number(h.usedM3) === 0)));
      }
      check(h.older === undefined || h.older === true);
      check(h.assumedOnline === undefined || h.assumedOnline === true && h.basis === 'hull');
      check(h.asOf === null || stamp(h.asOf) && Date.parse(h.asOf) <= Date.parse(e.generatedAt));
      check(h.expires === null || stamp(h.expires));
      if (h.basis === 'unknown') check(h.capacityM3 === null && h.usedM3 === null && h.freeM3 === null);
      else {
        check(h.basis === 'hull' || h.basis === 'profile' && request.capacityM3 !== null &&
          Number(h.capacityM3) === request.capacityM3);
        check(h.asOf && h.expires && deadline(h.expires) &&
          Date.parse(h.expires) <= Math.min(Date.parse(n.locationExpires), Date.parse(n.shipExpires)) &&
          (h.older || Date.parse(h.expires) <= Date.parse(h.asOf) + 60000));
        const scaled = (v: string | null) => {
          check(typeof v === 'string' && /^(0|[1-9]\d{0,12})(\.\d{1,12})?$/.test(v));
          const [whole, fraction = ''] = v.split('.');
          return BigInt(whole + fraction.padEnd(12, '0'));
        };
        const capacity = scaled(h.capacityM3);
        check(capacity > 0n && capacity <= 10n ** 24n && capacity === scaled(h.usedM3) + scaled(h.freeM3));
      }
    }
  }
  check(Array.isArray(e.issues) && e.issues.length <= 512 && e.issues.every(msg => text(msg, 2048)));
  // Validate the entire report at its generation time first. Only a
  // well-formed response can be classified as expired during delivery.
  const generated = Date.parse(e.generatedAt);
  const seen = new Set<string>(), fresh = new Map<string, number>();
  for (const source of e.sources) {
    fields(source, 'label status expires');
    check(text(source.label, 128) && !seen.has(source.label) && ['fresh', 'stale', 'unknown'].includes(source.status));
    seen.add(source.label);
    check(source.expires === null || stamp(source.expires));
    if (source.status === 'fresh') {
      check(source.expires && Date.parse(source.expires) > generated);
      fresh.set(source.label, Date.parse(source.expires));
    }
  }
  const owner = request.inventory;
  const matchExpiry = fresh.get(owner + ' blueprint matches');
  if (matchExpiry !== undefined) check(e.sources.some(s => s.label === owner + ' blueprints' &&
    s.status === 'unknown' && s.expires && Date.parse(s.expires) === matchExpiry));
  const allOrders = fresh.has('character orders') &&
    (owner === 'character' && request.wallet === 'character' || fresh.has('corporation orders'));
  check(e.walletISK === null || (money(e.walletISK) && fresh.has(request.wallet + ' wallet')));
  const policies = new Map<number, string>();
  for (const rule of request.rules) for (const typeId of rule.typeIds)
    if (!policies.has(typeId) || rule.typeIds.length === 1) policies.set(typeId, rule.policy);
  const locations = supplyLocations(request);
  const byLocation = request.reserveBands?.length || request.rules.some(rule => rule.reserveBands?.length || rule.factoryMax !== undefined);
  check(Array.isArray(e.items) && e.items.length <= 24);
  const materials = new Map<number, number[]>();
  for (const item of e.items) {
    fields(item, 'typeId name volumeM3 recipe stock pendingBuy ownBid blueprint copyRuns lowestSell highestBuy marketExpires' +
      (request.forecast ? ' usage' : '') +
      (item?.sellAsOf === undefined ? '' : ' sellAsOf') +
      (request.surplus ? ' localSellISK ownLocalSell' : '') + (item?.cargo === undefined ? '' : ' cargo') +
      (item?.product === undefined ? '' : ' product'));
    const rule = request.rules.find(r => r.typeIds.length === 1 && r.typeIds[0] === item.typeId)
      ?? request.rules.find(r => r.typeIds.includes(item.typeId));
    check(!!rule?.purpose === (item.product !== undefined));
    if (item.usage !== undefined) {
      fields(item.usage, 'units starts basis reason');
      const { units, starts, basis, reason } = item.usage;
      check(text(reason) && quantity(units));
      if (units === null) check(basis === 'unknown' && starts === 0);
      else check(id(starts) && starts <= 50000 && units >= starts && fresh.has('Industry catalog') &&
        fresh.has(owner + ' industry jobs') && (basis === 'base' || (basis === 'adjusted' && fresh.has(owner + ' blueprints'))));
    }
    if (item.product !== undefined) {
      fields(item.product, 'delivered pending activeInput hubListed');
      const { delivered, pending, activeInput, hubListed } = item.product;
      const jobs = fresh.has('Industry catalog') && fresh.has(owner + ' industry jobs');
      check(quantity(delivered) && quantity(pending) && quantity(hubListed));
      check(delivered === null && pending === null || (jobs && item.recipe));
      check(activeInput === null || (jobs && typeof activeInput === 'boolean'));
      check(hubListed === null || fresh.has(owner + ' orders'));
    }
    if (item.cargo !== undefined) {
      fields(item.cargo, 'quantity asOf');
      check(owner === 'character' && fresh.has('character assets') && e.navigation?.shipId &&
        quantity(item.cargo.quantity) && item.cargo.quantity > 0 && stamp(item.cargo.asOf) &&
        Date.parse(item.cargo.asOf) <= Date.parse(e.generatedAt));
    }
    const { typeId, recipe, volumeM3, stock } = item;
    check(id(typeId) && !materials.has(typeId) && text(item.name));
    check(volumeM3 === null || (fresh.has('Industry catalog') && Number.isFinite(volumeM3) && volumeM3 >= 0 && volumeM3 <= 1e12));
    const inputs = new Set<number>();
    if (recipe !== null) {
      fields(recipe, 'blueprintTypeId output inputs');
      check(policies.get(typeId) === 'make' && fresh.has('Industry catalog') && id(recipe.blueprintTypeId) &&
        id(recipe.output) && quantity(recipe.output) && Array.isArray(recipe.inputs) && recipe.inputs.length > 0 && recipe.inputs.length < 24);
      for (const input of recipe.inputs) {
        fields(input, 'typeId quantity');
        check(id(input.typeId) && !inputs.has(input.typeId) && id(input.quantity) && quantity(input.quantity));
        inputs.add(input.typeId);
      }
    }
    materials.set(typeId, [...inputs]);
    check(['unknown', 'missing', 'original', 'copy'].includes(item.blueprint));
    check(item.blueprint === 'unknown' || (recipe && fresh.has(owner + ' industry jobs') &&
      (fresh.has(owner + ' blueprints') || (matchExpiry !== undefined && item.blueprint !== 'missing'))));
    check(item.blueprint === 'copy' ? item.copyRuns !== null && id(item.copyRuns) : item.copyRuns === null);
    check(Array.isArray(stock) && stock.length === locations.size);
    const required = new Set(locations);
    let orderTotal: number | null = 0;
    for (const row of stock) {
      fields(row, 'locationId available deliveries incoming' + (row?.working === undefined ? '' : ' working') +
        (byLocation ? ' pendingBuy' : '') +
        (row?.freight === undefined ? '' : ' freight'));
      check(required.delete(row.locationId) && quantity(row.available) && quantity(row.deliveries) && quantity(row.incoming));
      if (byLocation) {
        const n = row.pendingBuy;
        check(n !== undefined && quantity(n) && (n === null || fresh.has(owner + ' orders')));
        if (n) check(item.ownBid !== false);
        const saleOnly = rule?.purpose && row.locationId === request.marketStationId && row.locationId !== request.factoryId;
        if (!saleOnly) orderTotal = orderTotal === null || n === null ? null : orderTotal + n;
      }
      const routes = request.freight?.filter(r => r.siteId === row.locationId) ?? [];
      for (const key of ['working', 'freight'] as const) {
        const parts = row[key];
        if (parts === undefined) { check(key !== 'freight' || !routes.length); continue; }
        const divisions = new Set(key === 'working' ? request.hangarDivisions : routes.map(r => r.division));
        check(owner === 'corporation' && divisions.size > 0 && Array.isArray(parts) && parts.length === divisions.size);
        let total: number | null = 0;
        for (const part of parts) {
          fields(part, 'division quantity');
          check(divisions.delete(part.division) && quantity(part.quantity) &&
            (part.quantity === null || fresh.has('corporation assets')));
          total = total === null || part.quantity === null ? null : total + part.quantity;
        }
        if (key === 'working') check(total === row.available);
      }
      check(row.available === null || fresh.has(owner + ' assets'));
      check(row.deliveries === null || (fresh.has(owner + ' assets') && request.deliveryIds.includes(row.locationId)));
      check(row.incoming === null || (fresh.has(owner + ' industry jobs') && (!row.incoming || recipe)));
    }
    check(item.pendingBuy === null || (quantity(item.pendingBuy) && fresh.has(owner + ' orders')));
    if (byLocation) check(item.pendingBuy === (quantity(orderTotal) ? orderTotal : null));
    check(item.ownBid === null || (typeof item.ownBid === 'boolean' && allOrders && (!item.pendingBuy || item.ownBid)));
    const deadlines: number[] = [];
    for (const [side, price] of [['sell', item.lowestSell], ['buy', item.highestBuy]] as const) {
      if (price === null) continue;
      const expiry = fresh.get('Type ' + typeId + ' ' + side + ' book');
      check(expiry && request.otherOwnedOrdersReviewed && item.ownBid !== null && money(price) && price !== '0.00');
      deadlines.push(expiry);
    }
    check(deadlines.length ? item.marketExpires && stamp(item.marketExpires) &&
      Date.parse(item.marketExpires) === Math.min(...deadlines) : item.marketExpires === null);
    if (item.sellAsOf !== undefined) check(item.lowestSell && stamp(item.sellAsOf) && item.sellAsOf.length === 24 &&
      Date.parse(item.sellAsOf) <= Date.parse(e.generatedAt));
    if (request.surplus) {
      if (deadlines.length || item.ownLocalSell !== null) check(fresh.has('Connected owner orders'));
      check(item.ownLocalSell === null || (typeof item.ownLocalSell === 'boolean' && recipe &&
        fresh.has('Type ' + typeId + ' factory listings')));
      check(item.localSellISK === null || (item.ownLocalSell === false && item.localSellISK && money(item.localSellISK) &&
        item.localSellISK !== '0.00' && request.otherOwnedOrdersReviewed && fresh.has('Type ' + typeId + ' factory sell book')));
    }
  }
  const hold = e.navigation?.hold;
  if (hold?.aboardISK != null) {
    check(hold.expires && Date.parse(hold.expires) > generated && fresh.has('Industry catalog'));
    if (hold.aboardISK !== '0.00') {
      const prices = e.items.filter(item => item.sellAsOf);
      check(prices.length && prices.every(item => item.marketExpires && Date.parse(item.marketExpires) >= Date.parse(hold.expires!)));
    }
    // Corporate selections expose only the aggregate. For personal inventory
    // independently reconcile it with the observed, dated cargo quantities.
    if (owner === 'character') {
      check(fresh.has('character assets'));
      let cents = 0n;
      for (const item of e.items) if (item.cargo) {
        check(item.cargo.asOf === hold.asOf && item.sellAsOf && item.lowestSell);
        cents += BigInt(item.lowestSell.replace('.', '')) * BigInt(item.cargo.quantity);
      }
      check(cents === BigInt(hold.aboardISK.replace('.', '')));
    }
  }
  // Every additional type must be a reachable ingredient of a requested build.
  const visited = new Set<number>(), visiting = new Set<number>();
  function visit(typeId: number) {
    if (visited.has(typeId)) return;
    const inputs = materials.get(typeId);
    check(inputs && !visiting.has(typeId));
    visiting.add(typeId);
    inputs.forEach(visit);
    visiting.delete(typeId);
    visited.add(typeId);
  }
  for (const typeId of policies.keys()) visit(typeId);
  check(visited.size === materials.size);
  const received = Date.now();
  if ([...fresh.values()].some(t => t <= received) ||
      (hold?.aboardISK != null && hold.expires && Date.parse(hold.expires) <= received)) {
    check(e.binding && (!previousBinding || previousBinding === e.binding));
    throw new SupplyClientError('The snapshot expired in transit. Refresh the plan to retry.', 408);
  }
  return result;
}

const uuid = (s: string) => typeof s === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
const profileName = (s: string) => text(s, 48) && /^[\p{L}\p{M}\p{N} ()_.-]+$/u.test(s);
function profiles(value: unknown, action: SupplyAction) {
  const result = value as SupplyProfiles;
  fields(result, result?.names === undefined ? 'characterId selected profiles' : 'characterId selected profiles names');
  check(id(result.characterId) && (action.characterId === undefined || result.characterId === action.characterId));
  check(Array.isArray(result.profiles) && result.profiles.length <= 8);
  const ids = new Set<string>();
  let corporationId: number | undefined;
  for (const profile of result.profiles) {
    fields(profile, 'id revision name settings');
    const { id, revision, name, settings } = profile;
    check(uuid(id) && uuid(revision) && !ids.has(id) && profileName(name));
    ids.add(id);
    if (settings === null) check(name === 'Unavailable profile');
    else {
      check(!checkSupplySettings(settings) && settings.characterId === result.characterId && !settings.otherOwnedOrdersReviewed);
      corporationId ??= settings.corporationId;
      check(settings.corporationId === corporationId);
    }
  }
  const selected = result.profiles.find(p => p.id === result.selected);
  check(result.selected === null || selected);
  if (result.names !== undefined) {
    const materials = new Set(selected?.settings?.rules.flatMap(rule => rule.typeIds).map(String));
    check(selected?.settings && result.names && typeof result.names === 'object' && !Array.isArray(result.names) &&
      Object.entries(result.names).every(([key, name]) => materials.has(key) && text(name)));
  }
  if (action.operation === 'delete') check(!ids.has(action.id));
  if (action.operation === 'select') check(selected?.settings && selected.id === action.id && selected.revision === action.revision);
  if (action.operation === 'save') {
    check(selected && (!action.id || selected.id === action.id) && selected.revision !== action.revision &&
      selected.name === action.name.trim() && same(selected.settings, { ...action.settings, otherOwnedOrdersReviewed: false }));
  }
  return result;
}

const limit = 512 * 1024;
function failure(status: number) {
  const messages: Record<number, string> = {
    400: 'Check the material IDs, recipe inputs and settings. Use up to 24 types including ingredients.',
    401: 'Sign in before using Supply Manager.',
    403: 'Check the selected character’s inventory and wallet access.',
    404: 'Select a connected character and refresh.',
    409: 'The connection or profile changed. Reload Supply Manager before continuing.',
    413: 'Reduce the selection and try again.',
    422: 'This plan exceeds 24 types including Make ingredients. Remove a material or change a Make rule to Buy.',
    429: 'Too many requests. Wait before refreshing.',
  };
  return new SupplyClientError(messages[status] ?? 'Supply Manager is unavailable. Try again later.', status);
}

async function post<T>(path: string, request: unknown, signal: AbortSignal, parse: (value: unknown) => T): Promise<T> {
  const cancelled = () => signal.aborted ? new SupplyClientError('Supply request cancelled.')
    : new SupplyClientError('Supply Manager timed out. Reload before retrying.', 408);
  if (signal.aborted) throw cancelled();
  const controller = new AbortController();
  let cancel!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    cancel = () => { controller.abort(); reject(cancelled()); };
  });
  signal.addEventListener('abort', cancel, { once: true });
  const timeout = setTimeout(cancel, 65000);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, complete = false;
  // Only interrupted transfers are transient. Keep malformed payloads,
  // response bindings and access failures on the existing manual path.
  async function transport<V>(read: () => Promise<V>): Promise<V> {
    try { return await read(); } catch { throw failure(503); }
  }
  async function load() {
    const payload = JSON.stringify(request);
    if (new TextEncoder().encode(payload).byteLength > (path === 'supply-items' ? 4096 : path === 'supply-trips' ? 65536 : 16384)) throw failure(413);
    const response = await transport(() => fetch('/api/eve/' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload,
      ...(path === 'supply-trips' && (request as TripAction).operation !== 'list' ? { keepalive: true } : {}),
      mode: 'same-origin', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: controller.signal,
    }));
    const oversized = Number(response.headers.get('content-length')) > limit;
    if (controller.signal.aborted || response.status !== 200 || response.redirected || oversized ||
        !/^application\/json(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
      try { void response.body?.cancel().catch(() => {}); } catch {}
      throw failure(response.status === 200 && oversized ? 413 : response.status);
    }
    const stream = response.body?.getReader();
    check(stream);
    reader = stream;
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0, body = '';
    while (true) {
      const part = await transport(() => stream.read());
      controller.signal.throwIfAborted();
      if (part.done) { complete = true; break; }
      bytes += part.value.byteLength;
      if (bytes > limit) throw failure(413);
      body += decoder.decode(part.value, { stream: true });
    }
    return parse(JSON.parse(body + decoder.decode()));
  }
  try {
    const result = await Promise.race([load(), interrupted]);
    controller.signal.throwIfAborted();
    return result;
  } catch (error) {
    if (controller.signal.aborted) throw cancelled();
    if (error instanceof SupplyClientError) throw error;
    throw new SupplyClientError('Could not load a valid response. Reload Supply Manager.');
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', cancel);
    if (reader) {
      if (!complete) { try { void reader.cancel().catch(() => {}); } catch {} }
      try { reader.releaseLock(); } catch {}
    }
  }
}

export async function fetchSupply(request: SupplyRequest, signal: AbortSignal, previousBinding?: string): Promise<SupplyResult> {
  const issue = checkSupplySettings(request);
  if (issue) throw new SupplyClientError(issue);
  const snapshot = structuredClone(request);
  return post('supply-manager', snapshot, signal, value => supply(value, snapshot, previousBinding));
}

// Only projections already accepted by this view can be reused. The server
// receives the selection and due source names, never a previous observation.
export async function fetchSupplyRefresh(prior: SupplyResult, signal: AbortSignal):
    Promise<{ result: SupplyResult; inventoryRead: boolean }> {
  const { selection, evidence } = structuredClone(prior);
  const issue = checkSupplySettings(selection);
  if (issue) throw new SupplyClientError(issue);
  const full = async () => {
    const result = await fetchSupply(selection, signal, evidence.binding);
    const inventoryRead = result.evidence.sources.some(source =>
      source.label === selection.inventory + ' assets' && source.status === 'fresh');
    return { result, inventoryRead };
  };
  const { binding } = evidence;
  const nav = evidence.navigation;
  const wallet = evidence.sources.find(s => s.label === selection.wallet + ' wallet');
  const generated = Date.parse(evidence.generatedAt);
  // Keep unavailable values unknown until their next dated opportunity
  // to recover. Undated gaps must not reload the books on every ship read.
  const current = (at: number) => at < generated + 300000 && evidence.sources.every(s =>
    s.status === 'unknown' ? s.label !== 'Industry catalog' && (!s.expires || Date.parse(s.expires) > at) :
      s.status === 'fresh' && !!s.expires && (s === wallet || Date.parse(s.expires) > at));
  const start = Date.now();
  if (!binding || !wallet || !current(start)) return full();
  const knownWallet = wallet.status === 'fresh';
  const refresh: SupplyRefreshSource[] = [];
  if (knownWallet && wallet.expires && Date.parse(wallet.expires) <= start) refresh.push('wallet');
  if (nav?.locationExpires && Date.parse(nav.locationExpires) <= start) refresh.push('location');
  if (nav?.shipExpires && Date.parse(nav.shipExpires) <= start) refresh.push('ship');
  const request = { selection, refresh };
  if (!refresh.length || new TextEncoder().encode(JSON.stringify(request)).byteLength > 16384) return full();
  const patch = await post('supply-manager', request, signal, value => {
    const data = value as SupplyRefresh;
    fields(data, 'selection binding checkedAt ' + refresh.join(' '));
    check(same(data.selection, selection) && typeof data.binding === 'string' && /^[a-f0-9]{64}$/.test(data.binding));
    check(stamp(data.checkedAt) && Date.parse(data.checkedAt) >= generated);
    const checkedAt = Date.parse(data.checkedAt);
    const fresh = (date: string | null) => !!date && stamp(date) && Date.parse(date) > checkedAt;
    if (refresh.includes('wallet')) {
      fields(data.wallet, 'walletISK expires');
      check(data.wallet && money(data.wallet.walletISK) && fresh(data.wallet.expires));
    }
    if (refresh.includes('location')) {
      fields(data.location, 'status dockId locationExpires');
      const location = data.location;
      check(location && fresh(location.locationExpires) &&
        (location.status === 'docked' ? location.dockId !== null && id(location.dockId)
          : location.status === 'undocked' && location.dockId === null));
    }
    if (refresh.includes('ship')) {
      fields(data.ship, 'shipId shipTypeId shipExpires');
      check(data.ship && fresh(data.ship.shipExpires) && data.ship.shipId !== null && id(data.ship.shipId) &&
        data.ship.shipTypeId !== null && id(data.ship.shipTypeId));
    }
    return data;
  });
  const completed = Math.max(start, Date.now(), Date.parse(patch.checkedAt));
  // Validate all requested parts before checking delivery time. An early
  // wallet expiry must never hide an invalid ship or a changed connection.
  if ([patch.wallet?.expires, patch.location?.locationExpires, patch.ship?.shipExpires]
    .some(date => date && Date.parse(date) <= completed)) {
    check(patch.binding === binding);
    throw new SupplyClientError('The update expired in transit. Refresh the plan to retry.', 408);
  }
  // Only a full read can reconcile a changed hull or dock with the assets,
  // cargo and factory evidence. Never redate or transfer the old estimate.
  if (patch.binding !== binding) {
    // A replacement may succeed, but a transient failure here must never
    // leave the preceding owner's plan available for reference.
    try { return await full(); } catch (error) {
      if (signal.aborted) throw error;
      check(false);
    }
  }
  if (!current(completed) ||
      (patch.location && (patch.location.status !== nav?.status || patch.location.dockId !== nav.dockId)) ||
      (patch.ship && (patch.ship.shipId !== nav?.shipId || patch.ship.shipTypeId !== nav.shipTypeId))) return full();
  if (patch.wallet) {
    evidence.walletISK = patch.wallet.walletISK;
    wallet.expires = patch.wallet.expires;
  }
  if (nav) {
    Object.assign(nav, patch.location, patch.ship);
    if (nav.hold?.expires && Date.parse(nav.hold.expires) <= completed) delete nav.hold;
  }
  if ([knownWallet && wallet.expires, nav?.locationExpires, nav?.shipExpires].some(date => date && Date.parse(date) <= completed)) return full();
  return { result: supply({ selection, evidence }, selection, binding), inventoryRead: false };
}

export async function fetchTrips(request: TripAction, signal: AbortSignal): Promise<TripList> {
  const action = parseTripAction(structuredClone(request));
  check(action);
  return post('supply-trips', action, signal, value => {
    check(matchesTrips(value, action));
    if (action.operation === 'report') check(same(value.trips.find(t => t.id === action.trip.id), action.trip));
    return value;
  });
}

export async function fetchProfiles(request: SupplyAction, signal: AbortSignal): Promise<SupplyProfiles> {
  if (request.operation === 'save') {
    if (!profileName(request.name)) throw new SupplyClientError('Use up to 48 letters, digits, spaces, periods, underscores, hyphens or parentheses.');
    check(request.settings.characterId === request.characterId && !checkSupplySettings(request.settings));
  }
  const snapshot = structuredClone(request);
  return post('supply-profiles', snapshot, signal, value => profiles(value, snapshot));
}

export async function searchSupply(query: string, signal: AbortSignal): Promise<{ typeId: number; name: string }[]> {
  if (!text(query, 100) || query.trim().length < 2) throw new SupplyClientError('Enter between 2 and 100 characters.');
  const term = query.trim().toLocaleLowerCase('en');
  return post('supply-items', { query }, signal, value => {
    fields(value, 'items');
    const { items } = value as { items: { typeId: number; name: string }[] };
    check(Array.isArray(items) && items.length <= 20);
    const seen = new Set<number>();
    for (const item of items) {
      fields(item, 'typeId name');
      check(id(item.typeId) && !seen.has(item.typeId) && text(item.name) && item.name.toLocaleLowerCase('en').includes(term));
      seen.add(item.typeId);
    }
    return items;
  });
}
