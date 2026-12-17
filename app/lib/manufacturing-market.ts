// Public CCP ESI reads only. Each factory is request-scoped; no account data or
// market snapshot is persisted. Reviewed against the dated official ESI schema.
const ESI = 'https://esi.evetech.net';
const COMPATIBILITY = '2026-10-31';
const MAX_QUANTITY = 1_000_000_000_000;
const DAY = 86_400_000;
export class ManufacturingMarketError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}
export class ManufacturingMarketNotFoundError extends ManufacturingMarketError {}
const fail = (message = 'EVE returned public data that could not be validated safely.'): never => { throw new ManufacturingMarketError(message); };
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const integer = (v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
const keys = (v: Record<string, unknown>, allowed: string[]) => Object.keys(v).every(key => allowed.includes(key));
const isoDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
function timestamp(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 64) return false;
  const parts = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(v);
  // Date.parse normalizes invalid dates such as February 30 and permits 24:00.
  // Validate the local calendar/time components before applying a valid offset.
  return !!parts && isoDate(parts[1]) && Number(parts[2]) <= 23 && Number(parts[3]) <= 59 && Number(parts[4]) <= 59 &&
    (parts[5] === undefined || Number(parts[5]) <= 23 && Number(parts[6]) <= 59) && Number.isFinite(Date.parse(v));
}
const ids = (v: unknown, min: number, max: number): v is number[] => Array.isArray(v) && v.length >= min && v.length <= max && v.every(id => integer(id, 1)) && new Set(v).size === v.length;
const idSchema = { type: 'integer', minimum: 1 };
const quantitySchema = { type: 'integer', minimum: 1, maximum: MAX_QUANTITY };
export const manufacturingMarketHistoryInputSchema = { type: 'object', required: ['regionId', 'typeId'], properties: { regionId: idSchema, typeId: idSchema, days: { type: 'integer', minimum: 1, maximum: 90, default: 30 } }, additionalProperties: false };
export const manufacturingIndustryCostsInputSchema = { type: 'object', required: ['solarSystemId', 'typeIds'], properties: { solarSystemId: idSchema, typeIds: { type: 'array', minItems: 1, maxItems: 100, uniqueItems: true, items: idSchema } }, additionalProperties: false };
export const manufacturingStationQuoteInputSchema = { type: 'object', required: ['regionId', 'typeId', 'stationId', 'quantity', 'side', 'excludeOrderIds', 'ownOrdersComplete'], properties: { regionId: idSchema, typeId: idSchema, stationId: idSchema, quantity: quantitySchema, side: { type: 'string', enum: ['buy_materials', 'sell_output'] }, excludeOrderIds: { type: 'array', maxItems: 2000, uniqueItems: true, items: idSchema }, ownOrdersComplete: { type: 'boolean' }, maxPages: { type: 'integer', minimum: 1, maximum: 20, default: 4 } }, additionalProperties: false };
export type ManufacturingQuoteInput = { regionId: number; typeId: number; stationId: number; quantity: number; side: 'buy_materials' | 'sell_output'; excludeOrderIds: number[]; ownOrdersComplete: boolean; maxPages?: number };
export type ManufacturingPublicSource = { url: string; retrievedAt: string; cacheExpires: string | null; lastModified: string | null; cacheControl: string | null };
type Dependencies = { fetch?: typeof fetch; now?: () => number; retainBooks?: boolean; firstLevelOnly?: boolean };
type Options = { signal?: AbortSignal };
type PublicResponse = { data: unknown; source: ManufacturingPublicSource; pages: number | null };
type Order = { id: number; type: number; station: number; system: number; buy: boolean; quantity: number; minimum: number; price: bigint; issued: number; expires: number };
type Book = { orders: Order[]; sources: ManufacturingPublicSource[]; pagesRead: number; pages: number | null; complete: boolean; changed: boolean };
const money = (cents: bigint) => `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
function cents(v: unknown): bigint {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > 1_000_000_000_000) return fail();
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(v));
  if (!match) return fail();
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
}
// Keep adjusted/history prices as decimal strings. They are not necessarily
// cent-aligned market order prices and must not be rounded to zero silently.
function decimal(v: unknown): string {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1e15) return fail();
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(String(v));
  if (!match) return fail();
  const digits = match[1] + (match[2] ?? ''), position = match[1].length + Number(match[3] ?? 0);
  const result = position <= 0 ? '0.' + '0'.repeat(-position) + digits : position >= digits.length ? digits + '0'.repeat(position - digits.length) : digits.slice(0, position) + '.' + digits.slice(position);
  if (result.length > 64) return fail();
  return result;
}
function headerDate(value: string | null, now: number): number | null {
  if (!value || value.length > 100) return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
    const parsed = Date.parse(value), local = Date.parse(value.slice(0, 19) + 'Z');
    return Number.isFinite(parsed) && new Date(parsed).toISOString().length === 24 && Number.isFinite(local) &&
      new Date(local).toISOString().slice(0, 19) === value.slice(0, 19) ? parsed : null;
  }
  // HTTP also permits RFC850 and asctime dates. Decode their fields explicitly:
  // Date.parse alone repairs impossible dates and reads asctime in local time.
  const imf = /^([a-z]{3}), (\d{2}) ([a-z]{3}) (\d{4}) (\d{2}:\d{2}:\d{2}) GMT$/i.exec(value);
  const rfc850 = /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (\d{2})-([a-z]{3})-(\d{2}) (\d{2}:\d{2}:\d{2}) GMT$/i.exec(value);
  const asctime = /^([a-z]{3}) ([a-z]{3}) (\d{2}| \d) (\d{2}:\d{2}:\d{2}) (\d{4})$/i.exec(value);
  const fields = imf ?? rfc850 ?? (asctime && [asctime[0], asctime[1], asctime[3].trim().padStart(2, '0'), asctime[2], asctime[5], asctime[4]]);
  if (!fields) return null;
  const [, weekday, day, monthText, yearText, time] = fields;
  const month = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(monthText.toLowerCase()) + 1;
  if (!month) return null;
  let year = Number(yearText);
  const utcText = () => `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${day}T${time}Z`;
  if (rfc850) {
    const cutoff = new Date(now), currentYear = cutoff.getUTCFullYear();
    year += currentYear - currentYear % 100;
    cutoff.setUTCFullYear(currentYear + 50);
    if (Date.parse(utcText()) > cutoff.getTime()) year -= 100;
  }
  if (!Number.isInteger(year) || year < 0 || year > 9999) return null;
  const expected = utcText(), parsed = Date.parse(expected);
  if (!Number.isFinite(parsed)) return null;
  const date = new Date(parsed);
  return date.toISOString() === expected.slice(0, -1) + '.000Z' &&
    date.toUTCString().slice(0, 3).toLowerCase() === weekday.slice(0, 3).toLowerCase() ? parsed : null;
}
function cacheDirectives(control: string): string[] | null {
  // Commas inside a quoted extension value do not start new directives.
  const parts: string[] = [];
  let start = 0, quoted = false, escaped = false;
  for (let index = 0; index < control.length; index++) {
    const character = control[index];
    if (escaped) { escaped = false; continue; }
    if (quoted && character === '\\') { escaped = true; continue; }
    if (character === '"') quoted = !quoted;
    else if (character === ',' && !quoted) { parts.push(control.slice(start, index)); start = index + 1; }
  }
  if (quoted) return null;
  parts.push(control.slice(start));
  return parts;
}
function sourceHeaders(url: string, headers: Headers, requestedAt: number, receivedAt: number, retrievedAt: number): ManufacturingPublicSource {
  const expires = headerDate(headers.get('expires'), receivedAt), date = headerDate(headers.get('date'), receivedAt);
  const control = headers.get('cache-control');
  // Header values are byte strings. Ignore an unusable directive field as
  // display text and as evidence for a freshness deadline, even with Expires.
  const cleanControl = control && control.length <= 256 && control.trim() && /^[\x20-\x7e\xa0-\xff]+$/.test(control) ? control : null;
  const directives = cacheDirectives(cleanControl ?? '');
  const ageText = headers.get('age'), age = ageText === null ? 0 : /^\d+$/.test(ageText) ? Number(ageText) : NaN;
  const maxAgeDirective = directives?.map(directive => /^\s*max-age(?=\s*(?:=|$))([\s\S]*)$/i.exec(directive)).find(Boolean);
  const maxAgeMatch = maxAgeDirective && /^=(\d+)\s*$/.exec(maxAgeDirective[1]);
  const maxAge = maxAgeMatch ? Number(maxAgeMatch[1]) : null;
  const cacheExpiry = maxAge !== null && integer(maxAge, 0, 604800) && integer(age, 0, 604800) && date !== null && date <= receivedAt + 60_000 ? Math.min(date + maxAge * 1000, requestedAt + (maxAge - age) * 1000) : null;
  // RFC 9111 §§4.2.1, 4.2.3: time in transit consumes the remaining lifetime, including for Expires-only responses.
  const expiry = expires === null ? null : Math.min(expires, requestedAt + (expires - (date ?? receivedAt)) - age * 1000);
  let finalExpiry = expiry === null ? cacheExpiry : cacheExpiry === null ? expiry : Math.min(expiry, cacheExpiry);
  if (directives === null || receivedAt < requestedAt || retrievedAt < receivedAt) finalExpiry = null;
  else if (directives.some(directive => /^\s*(?:no-cache|no-store)\s*$/i.test(directive))) finalExpiry = receivedAt;
  else if (control && cleanControl === null || !integer(age, 0, 604800) || maxAgeDirective && cacheExpiry === null) finalExpiry = null;
  const modified = headerDate(headers.get('last-modified'), receivedAt);
  const normalizedExpiry = finalExpiry === null ? null : new Date(finalExpiry).toISOString();
  return { url, retrievedAt: new Date(retrievedAt).toISOString(), cacheExpires: normalizedExpiry?.length === 24 ? normalizedExpiry : null, lastModified: modified === null ? null : new Date(modified).toISOString(), cacheControl: cleanControl };
}
function quoteInput(input: unknown): ManufacturingQuoteInput & { maxPages: number } {
  if (!record(input) || !keys(input, ['regionId', 'typeId', 'stationId', 'quantity', 'side', 'excludeOrderIds', 'ownOrdersComplete', 'maxPages']) ||
      !integer(input.regionId, 1) || !integer(input.typeId, 1) || !integer(input.stationId, 1) || !integer(input.quantity, 1, MAX_QUANTITY) ||
      !['buy_materials', 'sell_output'].includes(input.side as string) || !ids(input.excludeOrderIds, 0, 2000) || typeof input.ownOrdersComplete !== 'boolean' ||
      input.maxPages !== undefined && !integer(input.maxPages, 1, 20)) return fail('Choose one public NPC station, type, side and bounded quantity, and supply the owned-order exclusions and their completeness.');
  return { ...input, excludeOrderIds: [...input.excludeOrderIds], maxPages: input.maxPages ?? 4 } as ManufacturingQuoteInput & { maxPages: number };
}
export function createManufacturingMarketReader(dependencies: Dependencies = {}) {
  const request = dependencies.fetch ?? fetch, now = dependencies.now ?? Date.now;
  const stationCache = new Map<string, Promise<{ system: number; sources: ManufacturingPublicSource[] }>>();
  const bookCache = new Map<string, Promise<Book>>();
  const pricesCache = new Map<string, Promise<PublicResponse>>();
  // The wall clock dates the actual quote. A retained book or source cannot regain a lifetime already observed to have ended.
  const lastEvaluation = new WeakMap<object, number>();
  function evaluatedThrough(evidence: object, at: number) {
    const latest = Math.max(lastEvaluation.get(evidence) ?? at, at);
    lastEvaluation.set(evidence, latest);
    return latest;
  }
  function freshness(sources: ManufacturingPublicSource[], at: number): 'fresh' | 'stale' | 'unknown' {
    let unknown = sources.length === 0, stale = false;
    for (const source of sources) {
      const latest = evaluatedThrough(source, at);
      if (Date.parse(source.retrievedAt) > at || source.cacheExpires === null) unknown = true;
      else if (Date.parse(source.cacheExpires) <= latest) stale = true;
    }
    return stale ? 'stale' : unknown ? 'unknown' : 'fresh';
  }
  const signalFor = (options: Options) => options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(55000)]) : AbortSignal.timeout(55000);
  // Match the bounded core/MCP reader: one growing buffer and one removable
  // abort listener per pending read. Cleanup never waits on a provider cancel.
  const cancelBody = (response: Response) => { try { void response.body?.cancel().catch(() => {}); } catch {} };
  async function publicBody(response: Response, maxBytes: number, signal: AbortSignal): Promise<unknown> {
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined, done = false, stop = () => {};
    try {
      signal.throwIfAborted();
      const length = response.headers.get('content-length');
      if (length && /^\d+$/.test(length) && Number(length) > maxBytes) return fail('Public EVE data exceeded the safe response limit.');
      if (!response.body) return fail();
      reader = response.body.getReader(); let bytes = new Uint8Array(Math.min(maxBytes, 16384)), size = 0;
      while (true) {
        signal.throwIfAborted();
        const chunk = await new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
          const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason); }; stop = abort;
          signal.addEventListener('abort', abort, { once: true }); if (signal.aborted) { abort(); return; }
          reader!.read().then(value => { signal.removeEventListener('abort', abort); resolve(value); }, error => { signal.removeEventListener('abort', abort); reject(error); });
        });
        signal.throwIfAborted(); if (chunk.done) { done = true; break; }
        if (chunk.value.byteLength > maxBytes - size) return fail('Public EVE data exceeded the safe response limit.');
        const required = size + chunk.value.byteLength;
        if (required > bytes.byteLength) { const expanded = new Uint8Array(Math.min(maxBytes, Math.max(required, bytes.byteLength * 2))); expanded.set(bytes.subarray(0, size)); bytes = expanded; }
        bytes.set(chunk.value, size); size = required;
      }
      signal.throwIfAborted(); const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))); signal.throwIfAborted(); return data;
    } catch (error) { signal.throwIfAborted(); if (error instanceof ManufacturingMarketError) throw error; return fail(); }
    finally {
      signal.removeEventListener('abort', stop);
      if (reader) { if (!done) { try { void reader.cancel().catch(() => {}); } catch {} } try { reader.releaseLock(); } catch {} }
      else cancelBody(response);
    }
  }
  async function get(path: string, signal: AbortSignal, maxBytes = 4 * 1024 * 1024): Promise<PublicResponse> {
    signal.throwIfAborted();
    const requestedAt = now(), url = ESI + path, active = AbortSignal.any([signal, AbortSignal.timeout(15000)]);
    let response: Response;
    try { response = await request(url, { method: 'GET', headers: { Accept: 'application/json', 'X-Compatibility-Date': COMPATIBILITY, 'User-Agent': 'OptiEVE/1.0 (read-only manufacturing)' }, redirect: 'manual', signal: active }); }
    catch { signal.throwIfAborted(); return fail('Public EVE data is temporarily unavailable. No retry was made.'); }
    try {
      if (active.aborted) { cancelBody(response); active.throwIfAborted(); }
      if (response.status !== 200) {
        cancelBody(response);
        if (response.status === 404) throw new ManufacturingMarketNotFoundError('The requested public EVE record was not found. Private structures are not supported as market stations here.');
        if (response.status === 420 || response.status === 429) throw new ManufacturingMarketError('EVE is rate limiting public reads. Retry later; no automatic retry was made.', 429);
        return fail('Public EVE data is temporarily unavailable. No upstream body was retained.');
      }
      const receivedAt = now();
      const data = await publicBody(response, maxBytes, active); active.throwIfAborted();
      const pagesText = response.headers.get('x-pages'), pages = pagesText && /^\d+$/.test(pagesText) && integer(Number(pagesText), 1, 1_000_000) ? Number(pagesText) : null;
      const source = sourceHeaders(url, response.headers, requestedAt, receivedAt, now());
      active.throwIfAborted();
      return { data, source, pages };
    } catch (error) { signal.throwIfAborted(); if (error instanceof ManufacturingMarketError) throw error; return fail(); }
  }
  async function station(region: number, stationId: number, signal: AbortSignal) {
    const key = `${region}:${stationId}`;
    if (!stationCache.has(key)) stationCache.set(key, (async () => {
      const s = await get(`/universe/stations/${stationId}`, signal);
      if (!record(s.data) || s.data.station_id !== stationId || !integer(s.data.system_id, 1) || !Array.isArray(s.data.services) || !s.data.services.includes('market')) return fail('The selected public NPC station does not report a market service.');
      const system = s.data.system_id, sy = await get(`/universe/systems/${system}`, signal);
      if (!record(sy.data) || sy.data.system_id !== system || !integer(sy.data.constellation_id, 1)) return fail();
      const constellation = sy.data.constellation_id, co = await get(`/universe/constellations/${constellation}`, signal);
      if (!record(co.data) || co.data.constellation_id !== constellation || co.data.region_id !== region || !Array.isArray(co.data.systems) || !co.data.systems.includes(system)) return fail('The selected NPC station does not belong to the requested market region.');
      return { system, sources: [s.source, sy.source, co.source] };
    })());
    const result = await stationCache.get(key)!; signal.throwIfAborted(); return result;
  }
  async function book(args: ManufacturingQuoteInput & { maxPages: number }, signal: AbortSignal): Promise<Book> {
    const key = `${args.regionId}:${args.typeId}:${args.side}:${args.maxPages}`;
    if (!bookCache.has(key)) bookCache.set(key, (async () => {
      const orders: Order[] = [], sources: ManufacturingPublicSource[] = [], seen = new Set<number>(); let pages: number | null = null, lastModified: string | null = null, changed = false, pagesRead = 0;
      for (let page = 1; page <= args.maxPages; page++) {
        const response = await get(`/markets/${args.regionId}/orders?type_id=${args.typeId}&order_type=${args.side === 'buy_materials' ? 'sell' : 'buy'}&page=${page}`, signal);
        if (!Array.isArray(response.data) || response.data.length > 10000 || orders.length + response.data.length > 20000) return fail('The selected market book exceeded the safe record limit.');
        if (!response.data.length && response.pages !== null && response.pages > 1)
          return fail('The regional order book returned an empty page in a multi-page result. Refresh the quote.');
        sources.push(response.source); pagesRead++;
        const modified = response.source.lastModified;
        if (modified !== null && lastModified !== null && modified !== lastModified) changed = true;
        lastModified ??= modified;
        if (page === 1) pages = response.pages; else if (pages !== response.pages) changed = true;
        for (const row of response.data) {
          if (!record(row) || !integer(row.order_id, 1) || seen.has(row.order_id) || row.type_id !== args.typeId || row.is_buy_order !== (args.side === 'sell_output') ||
              !integer(row.location_id, 1) || !integer(row.system_id, 1) || !integer(row.volume_total, 1) || !integer(row.volume_remain, 0, row.volume_total) || !integer(row.min_volume, 1) ||
              !integer(row.duration, 1, 365) || !timestamp(row.issued) || typeof row.range !== 'string' || !['station', 'region', 'solarsystem', '1', '2', '3', '4', '5', '10', '20', '30', '40'].includes(row.range)) return fail();
          seen.add(row.order_id);
          const issued = Date.parse(row.issued), expires = issued + row.duration * DAY;
          if (!Number.isSafeInteger(expires) || !Number.isFinite(expires)) return fail();
          orders.push({ id: row.order_id, type: row.type_id as number, station: row.location_id, system: row.system_id, buy: row.is_buy_order as boolean, quantity: row.volume_remain, minimum: Math.min(row.min_volume, row.volume_remain), price: cents(row.price), issued, expires });
        }
        if (pages === null || changed || page >= pages) break;
      }
      return { orders, sources, pagesRead, pages, complete: pages !== null && pagesRead === pages && !changed, changed };
    })());
    // A one-pass supply refresh reads many distinct books. Retain the shared
    // station check without keeping every regional order in memory at once.
    const pending = bookCache.get(key)!;
    if (dependencies.retainBooks === false) bookCache.delete(key);
    const result = await pending; signal.throwIfAborted(); return result;
  }
  async function quote(input: unknown, options: Options = {}) {
    const args = quoteInput(input), signal = signalFor(options);
    const location = await station(args.regionId, args.stationId, signal), snapshot = await book(args, signal); signal.throwIfAborted();
    const completedAt = now(), latestBookEvaluation = evaluatedThrough(snapshot, completedAt), excluded = new Set(args.excludeOrderIds); let excludedOwnedOrders = 0, expiredOrders = 0;
    const compare = (a: Order, b: Order) => a.price === b.price ? a.issued - b.issued || a.id - b.id :
      (a.price < b.price ? -1 : 1) * (args.side === 'buy_materials' ? 1 : -1);
    const candidates: Order[] = [];
    let minimumSkippedOrders = 0, omittedDepth = false;
    for (const order of snapshot.orders) {
      if (order.station !== args.stationId) continue;
      if (order.system !== location.system) return fail();
      if (excluded.has(order.id)) { excludedOwnedOrders++; continue; }
      if (order.expires <= latestBookEvaluation || order.issued > completedAt) { expiredOrders++; continue; }
      if (!order.quantity) continue;
      if (!dependencies.firstLevelOnly) { candidates.push(order); continue; }
      // Supply Manager needs one competitive price. Still check every
      // page and order, but do not allocate depth or inherit its expiry.
      if (order.minimum > args.quantity) { minimumSkippedOrders++; continue; }
      if (candidates.length) {
        omittedDepth = true;
        if (compare(order, candidates[0]) >= 0) continue;
      }
      candidates[0] = order;
    }
    if (!dependencies.firstLevelOnly) candidates.sort(compare);
    let remaining = args.quantity, gross = 0n, allocationLimitReached = false, earliestAllocatedExpiry: number | null = null;
    const priceLevels: { priceISK: string; quantity: number; minimumFill: number }[] = [];
    for (const order of candidates) {
      if (!remaining) break;
      if (priceLevels.length === 1000) { allocationLimitReached = true; break; }
      const quantity = Math.min(remaining, order.quantity);
      if (quantity < order.minimum) { minimumSkippedOrders++; continue; }
      priceLevels.push({ priceISK: money(order.price), quantity, minimumFill: order.minimum });
      earliestAllocatedExpiry = earliestAllocatedExpiry === null ? order.expires : Math.min(earliestAllocatedExpiry, order.expires);
      gross += order.price * BigInt(quantity); remaining -= quantity;
    }
    if (remaining && omittedDepth) allocationLimitReached = true;
    const sources = [...location.sources, ...snapshot.sources];
    const filled = args.quantity - remaining, sourceFreshness = freshness(sources, completedAt), completePages = snapshot.complete;
    const coverage: 'complete' | 'partial' | 'unknown' = completePages && remaining === 0 ? 'complete' : snapshot.pages === null || snapshot.changed ? 'unknown' : 'partial';
    return { regionId: args.regionId, typeId: args.typeId, stationId: args.stationId, solarSystemId: location.system, side: args.side, quantity: args.quantity, filledQuantity: filled, unfilledQuantity: remaining,
      grossISK: money(gross), averageUnitISK: filled ? money((gross + BigInt(Math.floor(filled / 2))) / BigInt(filled)) : null, worstUnitISK: priceLevels.at(-1)?.priceISK ?? null,
      coverage, completePages, exclusionsVerified: args.ownOrdersComplete, estimateReady: coverage === 'complete' && args.ownOrdersComplete && sourceFreshness === 'fresh' && earliestAllocatedExpiry !== null && earliestAllocatedExpiry > completedAt,
      // Consumers assembling longer assessments must recheck both this order
      // deadline and source cache expiries at their own completion timestamp.
      validUntil: earliestAllocatedExpiry === null ? null : new Date(earliestAllocatedExpiry).toISOString(),
      generatedAt: new Date(completedAt).toISOString(), sourceFreshness, sources, pagination: { pagesRead: snapshot.pagesRead, totalPages: snapshot.pages, pageLimit: args.maxPages, changedDuringRead: snapshot.changed },
      priceLevels, excludedOwnedOrders, expiredOrders, minimumSkippedOrders, allocationLimitReached,
      limitations: ['Observed gross order-book allocation, not an executed trade or realized profit. Sales tax, broker charges, hauling and manufacturing costs are separate.', 'Exact selected NPC station only; ranged buy orders based at other locations and private structure books are excluded.', 'Owned-order exclusion covers the supplied IDs and the caller’s completeness declaration; no all-account ownership is inferred.', 'Price-priority allocation honors effective minimum fill min(min_volume, volume_remain). Skipping minimum-volume orders is conservative and may omit alternative feasible allocations.', 'Pages are fetched separately and may change; matching page counts do not prove an atomic snapshot.', 'Public ESI prices can be cached and orders can disappear before execution. Average unit ISK is rounded; grossISK is the exact allocated cent sum.'] };
  }
  async function history(input: unknown, options: Options = {}) {
    if (!record(input) || !keys(input, ['regionId', 'typeId', 'days'])) return fail('Choose a public region, type and 1–90 history days.');
    const regionId = input.regionId, typeId = input.typeId, requestedDays = input.days, days = requestedDays === undefined ? 30 : requestedDays;
    if (!integer(regionId, 1) || !integer(typeId, 1) || !integer(days, 1, 90)) return fail('Choose a public region, type and 1–90 history days.');
    const signal = signalFor(options), response = await get(`/markets/${regionId}/history?type_id=${typeId}`, signal);
    if (!Array.isArray(response.data) || response.data.length > 1000) return fail();
    const seen = new Set<string>();
    const rows = response.data.map(row => {
      if (!record(row) || !isoDate(row.date) || seen.has(row.date) || !integer(row.volume) || !integer(row.order_count)) return fail();
      seen.add(row.date);
      const lowestISK = decimal(row.lowest), highestISK = decimal(row.highest), averageISK = decimal(row.average);
      if ((row.lowest as number) > (row.highest as number) || (row.average as number) < (row.lowest as number) || (row.average as number) > (row.highest as number)) return fail();
      return { date: row.date, volume: row.volume, orderCount: row.order_count, lowestISK, highestISK, averageISK };
    });
    const completedAt = now(), today = new Date(completedAt).toISOString().slice(0, 10), end = Date.parse(today + 'T00:00:00Z'), start = end - days * DAY;
    const selected = rows.filter(row => Date.parse(row.date + 'T00:00:00Z') >= start && row.date < today).sort((a, b) => a.date.localeCompare(b.date));
    const totalVolume = selected.reduce((sum, row) => sum + BigInt(row.volume), 0n), totalOrderCount = selected.reduce((sum, row) => sum + BigInt(row.orderCount), 0n);
    signal.throwIfAborted();
    return { regionId, typeId, generatedAt: new Date(completedAt).toISOString(), window: { days, startUTC: new Date(start).toISOString().slice(0, 10), endExclusiveUTC: today, reportedDays: selected.length, missingDays: days - selected.length },
      rows: selected, totalReportedVolume: String(totalVolume), totalReportedOrderCount: String(totalOrderCount), averageVolumePerReportedDay: selected.length ? money((totalVolume * 100n + BigInt(Math.floor(selected.length / 2))) / BigInt(selected.length)) : null,
      sourceFreshness: freshness([response.source], completedAt), sources: [response.source], limitations: ['Regional history is not station-specific demand, an executable book or a forecast of your sales.', 'Only completed UTC days in the requested window are included. Missing dates are not imputed as zero volume.', 'Reported daily average/high/low prices are historical statistics, not guaranteed listing or execution prices.'] };
  }
  async function costs(input: unknown, options: Options = {}) {
    if (!record(input) || !keys(input, ['solarSystemId', 'typeIds']) || !integer(input.solarSystemId, 1) || !ids(input.typeIds, 1, 100)) return fail('Choose one manufacturing system and 1–100 unique material type IDs.');
    const signal = signalFor(options);
    for (const path of ['/industry/systems', '/markets/prices']) if (!pricesCache.has(path)) pricesCache.set(path, get(path, signal, 12 * 1024 * 1024));
    // Both reads have started. Surface throttling immediately, but do not let
    // an ordinary failure hide a rate limit on the other feed.
    const costFeed = (path: string) => pricesCache.get(path)!.catch((error: unknown) => {
      signal.throwIfAborted();
      if (error instanceof ManufacturingMarketError && error.status !== 429) return error;
      throw error;
    });
    const [systems, prices] = await Promise.all([costFeed('/industry/systems'), costFeed('/markets/prices')]);
    signal.throwIfAborted();
    if (systems instanceof ManufacturingMarketError) throw systems;
    if (prices instanceof ManufacturingMarketError) throw prices;
    if (!Array.isArray(systems.data) || systems.data.length > 20000 || !Array.isArray(prices.data) || prices.data.length > 100000) return fail();
    let manufacturingCostIndex: string | null = null; const seenSystems = new Set<number>();
    for (const system of systems.data) {
      if (!record(system) || !integer(system.solar_system_id, 1) || seenSystems.has(system.solar_system_id)) return fail();
      seenSystems.add(system.solar_system_id);
      if (system.solar_system_id !== input.solarSystemId) continue;
      if (!Array.isArray(system.cost_indices) || system.cost_indices.length > 20) return fail();
      const activities = new Set<string>();
      for (const cost of system.cost_indices) {
        if (!record(cost) || typeof cost.activity !== 'string' || activities.has(cost.activity)) return fail();
        activities.add(cost.activity);
        if (cost.activity === 'manufacturing') { if (typeof cost.cost_index !== 'number' || cost.cost_index < 0 || cost.cost_index > 1) return fail(); manufacturingCostIndex = decimal(cost.cost_index); }
      }
    }
    const wanted = new Set(input.typeIds), found = new Map<number, { typeId: number; adjustedPriceISK: string | null; averagePriceISK: string | null }>(), seenPrices = new Set<number>();
    for (const row of prices.data) {
      if (!record(row) || !integer(row.type_id, 1) || seenPrices.has(row.type_id)) return fail();
      seenPrices.add(row.type_id);
      if (wanted.has(row.type_id)) found.set(row.type_id, { typeId: row.type_id, adjustedPriceISK: row.adjusted_price === undefined ? null : decimal(row.adjusted_price), averagePriceISK: row.average_price === undefined ? null : decimal(row.average_price) });
    }
    const adjustedPrices = input.typeIds.map(typeId => found.get(typeId) ?? { typeId, adjustedPriceISK: null, averagePriceISK: null }), completedAt = now(), sources = [systems.source, prices.source];
    return { solarSystemId: input.solarSystemId, generatedAt: new Date(completedAt).toISOString(), manufacturingCostIndex, adjustedPrices, missingAdjustedTypeIds: adjustedPrices.filter(row => row.adjustedPriceISK === null).map(row => row.typeId),
      complete: manufacturingCostIndex !== null && adjustedPrices.every(row => row.adjustedPriceISK !== null), sourceFreshness: freshness(sources, completedAt), sources,
      limitations: ['Adjusted prices are industry valuation inputs, not executable material purchase prices.', 'The system manufacturing index alone is not the installation fee. Facility modifiers, taxes, surcharges and rounding require explicit assumptions or an in-game job quote.', 'Average market prices are descriptive global inputs, not station prices. Missing prices or indices are not assumed to be zero.'] };
  }
  // A price-only join for owned inventory references; no system or private reads.
  async function referencePrices(input: unknown, options: Options = {}) {
    if (!record(input) || Reflect.ownKeys(input).some(key => key !== 'typeIds') || !Object.hasOwn(input, 'typeIds') || (!ids(input.typeIds, 1, 1000) || !Array.from(input.typeIds).every(id => integer(id, 1)))) return fail('Choose 1–1,000 unique public inventory type IDs.');
    const selected = [...input.typeIds], signal = signalFor(options), path = '/markets/prices';
    if (!pricesCache.has(path)) pricesCache.set(path, get(path, signal, 12 * 1024 * 1024));
    const response = await pricesCache.get(path)!; signal.throwIfAborted();
    if (!Array.isArray(response.data) || response.data.length > 100000) return fail();
    const wanted = new Set(selected), found = new Map<number, number | null>(), seen = new Set<number>();
    for (const row of response.data) {
      if (!record(row) || !integer(row.type_id, 1) || seen.has(row.type_id)) return fail();
      seen.add(row.type_id);
      if (!wanted.has(row.type_id)) continue;
      const average = Object.hasOwn(row, 'average_price') ? row.average_price : null;
      if (average !== null && (typeof average !== 'number' || !Number.isFinite(average) || average < 0 || average > Number.MAX_SAFE_INTEGER) || Object.hasOwn(row, 'average_price') && average === null) return fail();
      found.set(row.type_id, average as number | null);
    }
    signal.throwIfAborted();
    return { prices: selected.map(typeId => ({ typeId, averagePrice: found.get(typeId) ?? null })), returnedTypes: response.data.length, source: response.source };
  }
  // Physical stock sites may be in different regions and need no market.
  async function stockStation(stationId: number, options: Options = {}) {
    if (!integer(stationId, 1)) return fail();
    const response = await get(`/universe/stations/${stationId}`, signalFor(options));
    if (!record(response.data) || response.data.station_id !== stationId || !integer(response.data.system_id, 1)) return fail();
    return { ...response.source, solarSystemId: response.data.system_id };
  }
  return { quote, history, costs, referencePrices, stockStation };
}
export const readManufacturingStationQuote = (input: unknown, options?: Options) => createManufacturingMarketReader().quote(input, options);
export const readManufacturingMarketHistory = (input: unknown, options?: Options) => createManufacturingMarketReader().history(input, options);
export const readManufacturingIndustryCosts = (input: unknown, options?: Options) => createManufacturingMarketReader().costs(input, options);
export const readManufacturingReferencePrices = (input: unknown, options?: Options) => createManufacturingMarketReader().referencePrices(input, options);
