import { z } from 'zod';
import { ConnectionResponseError } from './connection-client';
import { inventoryAnalyticsResponse } from './operations-analytics-client';
import type { InventoryReferenceAnalytics, InventoryReferenceArgs } from './inventory-reference-types';

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), id = count.min(1), rows = count.max(1000), text = z.string().max(2048);
const date = z.string().length(24).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/).refine(value => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);
const states = ['priced', 'missing_price', 'excluded_blueprint', 'excluded_unknown_type', 'price_unavailable'] as const, pattern = /^(?:0|[1-9]\d{0,34})\.\d{2,324}$/;
const canonical = (value: string) => value.length <= 360 && pattern.test(value) && (value.split('.')[1].length === 2 || !value.endsWith('0'));
function decimal(value: string) { if (!canonical(value)) throw new RangeError('Invalid reference amount.'); const [whole, fraction] = value.split('.'); return { units: BigInt(whole + fraction), scale: fraction.length }; }
function format(units: bigint, scale: number) { const digits = units.toString().padStart(scale + 1, '0'); return digits.slice(0, -scale) + '.' + digits.slice(-scale).replace(/0+$/, '').padEnd(2, '0'); }
export function compareReferenceISK(left: string, right: string) { const a = decimal(left), b = decimal(right), scale = Math.max(a.scale, b.scale), first = a.units * 10n ** BigInt(scale - a.scale), second = b.units * 10n ** BigInt(scale - b.scale); return first < second ? -1 : first > second ? 1 : 0; }
function product(price: string, quantity: number) { const value = decimal(price); return format(value.units * BigInt(quantity), value.scale); }
function sum(values: string[]) { let units = 0n, scale = 2; for (const value of values) { const next = decimal(value), target = Math.max(scale, next.scale); units = units * 10n ** BigInt(target - scale) + next.units * 10n ** BigInt(target - next.scale); scale = target; } return format(units, scale); }
const maximum = (1000n * BigInt(Number.MAX_SAFE_INTEGER) ** 2n).toString() + '.00';
const money = z.string().max(360).refine(value => canonical(value) && compareReferenceISK(value, maximum) <= 0);
const freshness = z.strictObject({ state: z.enum(['fresh', 'stale', 'unknown']), retrievedAt: date.nullable(), cacheExpires: date.nullable(), lastModified: date.nullable() });
const schema = z.strictObject({ generatedAt: date, status: z.enum(['ready', 'partial', 'needs_permission', 'unavailable', 'error']), message: text, basis: z.literal('esi_average_price'), inventory: z.unknown(),
  prices: z.strictObject({ status: z.enum(['available', 'not_requested', 'unavailable', 'error']), message: text, sourceUrl: z.literal('https://esi.evetech.net/markets/prices'), returnedTypes: count.max(100000).nullable(), freshness }),
  summary: z.strictObject({ referenceSubtotalISK: money.nullable(), pricedTypes: rows, pricedRecords: rows, zeroAveragePriceTypes: rows, singletonBearingPricedTypes: rows }).nullable(),
  coverage: z.array(z.strictObject({ state: z.enum(states), types: rows, records: rows })).max(5), types: z.array(z.strictObject({ typeId: id, state: z.enum(states), averagePriceISK: money.nullable(), referenceISK: money.nullable() })).max(1000),
  categories: z.array(z.strictObject({ categoryId: id.nullable(), name: z.string().min(1).max(512), types: rows, records: rows, pricedTypes: rows, pricedRecords: rows, referenceSubtotalISK: money.nullable() })).max(1000), precisionPolicy: text, limitations: z.array(text).max(20) });
const argsSchema = z.strictObject({ characterId: id, entity: z.enum(['character', 'corporation']), page: id.max(500).optional() }).refine(value => !Object.hasOwn(value, 'page') || value.page !== undefined);
const byteLimit = 4 * 1024 * 1024, invalid = () => new ConnectionResponseError('The inventory reference service returned an incomplete response. Refresh and try again.');
function selection(input: unknown) { if (!input || typeof input !== 'object' || !Object.hasOwn(input, 'characterId') || !Object.hasOwn(input, 'entity') || Reflect.ownKeys(input).some(key => typeof key !== 'string' || !['characterId', 'entity', 'page'].includes(key)) || 'page' in input && !Object.hasOwn(input, 'page')) throw invalid(); const result = argsSchema.safeParse(input); if (!result.success) throw invalid(); return result.data; }
const blank = (value: z.infer<typeof freshness>) => value.state === 'unknown' && value.retrievedAt === null && value.cacheExpires === null && value.lastModified === null;
export function inventoryReferenceResponse(value: unknown, input: InventoryReferenceArgs): InventoryReferenceAnalytics {
  const args = selection(input), parsed = schema.safeParse(value); if (!parsed.success) throw invalid();
  const r = parsed.data, inventory = inventoryAnalyticsResponse(r.inventory, args), result = { ...r, inventory }, prices = r.prices, fresh = prices.freshness;
  if (new TextEncoder().encode(JSON.stringify(result)).byteLength > byteLimit || r.generatedAt !== inventory.generatedAt) throw invalid();
  if (inventory.summary === null) { if (r.summary !== null || r.types.length || r.coverage.length || r.categories.length || prices.status !== 'not_requested' || prices.returnedTypes !== null || !blank(fresh) || r.status !== inventory.status) throw invalid(); return result; }
  const items = [...inventory.types].sort((a, b) => a.typeId - b.typeId), exclusions = items.map(item => item.categoryId === 9 || item.blueprintCopyRecords > 0 ? 'excluded_blueprint' : item.categoryId === null || item.blueprintCopyUnknownRecords > 0 ? 'excluded_unknown_type' : null), eligible = exclusions.filter(value => value === null).length;
  if (r.summary === null || r.types.length !== items.length || r.coverage.length !== states.length || (eligible === 0) !== (prices.status === 'not_requested')) throw invalid();
  if (prices.status === 'available') {
    if (prices.returnedTypes === null || fresh.retrievedAt === null) throw invalid();
    const observed = Date.parse(fresh.retrievedAt), at = Date.parse(r.generatedAt);
    const expected = observed > at || fresh.cacheExpires === null ? 'unknown' : Date.parse(fresh.cacheExpires) <= at ? 'stale' : 'fresh';
    if (observed > at + 60000 || fresh.state !== expected) throw invalid();
  }
  else if (prices.returnedTypes !== null || !blank(fresh)) throw invalid();
  for (let index = 0; index < items.length; index++) { const item = items[index], row = r.types[index], excluded = exclusions[index];
    if (row.typeId !== item.typeId || excluded !== null && row.state !== excluded || excluded === null && (prices.status === 'available' ? row.state !== 'priced' && row.state !== 'missing_price' : row.state !== 'price_unavailable')) throw invalid();
    if (row.state === 'priced') { if (row.averagePriceISK === null || row.referenceISK === null || compareReferenceISK(row.averagePriceISK, Number.MAX_SAFE_INTEGER + '.00') > 0 || product(row.averagePriceISK, item.quantity) !== row.referenceISK) throw invalid(); }
    else if (row.averagePriceISK !== null || row.referenceISK !== null) throw invalid();
  }
  const priced = r.types.filter(row => row.state === 'priced'), itemMap = new Map(items.map(item => [item.typeId, item])), subtotal = priced.length ? sum(priced.map(row => row.referenceISK!)) : items.length ? null : '0.00';
  if (r.summary.referenceSubtotalISK !== subtotal || r.summary.pricedTypes !== priced.length || r.summary.pricedRecords !== priced.reduce((total, row) => total + itemMap.get(row.typeId)!.records, 0) || r.summary.zeroAveragePriceTypes !== priced.filter(row => row.averagePriceISK === '0.00').length || r.summary.singletonBearingPricedTypes !== priced.filter(row => itemMap.get(row.typeId)!.singletonRecords > 0).length || prices.status === 'available' && priced.length > prices.returnedTypes!) throw invalid();
  if (states.some((state, index) => { const matches = r.types.filter(row => row.state === state), coverage = r.coverage[index]; return coverage.state !== state || coverage.types !== matches.length || coverage.records !== matches.reduce((total, row) => total + itemMap.get(row.typeId)!.records, 0); })) throw invalid();
  const categories = [...inventory.categories].sort((a, b) => a.categoryId === null ? b.categoryId === null ? 0 : 1 : b.categoryId === null ? -1 : a.categoryId - b.categoryId);
  if (r.categories.length !== categories.length || categories.some((category, index) => { const row = r.categories[index], members = priced.filter(type => itemMap.get(type.typeId)!.categoryId === category.categoryId); return row.categoryId !== category.categoryId || row.name !== category.name || row.types !== category.typeCount || row.records !== category.records || row.pricedTypes !== members.length || row.pricedRecords !== members.reduce((total, type) => total + itemMap.get(type.typeId)!.records, 0) || row.referenceSubtotalISK !== (members.length ? sum(members.map(type => type.referenceISK!)) : null); })) throw invalid();
  const ready = inventory.status === 'ready' && (items.length === 0 || prices.status === 'available' && fresh.state === 'fresh' && priced.length === items.length);
  if (r.status !== (ready ? 'ready' : 'partial')) throw invalid(); return result;
}
async function readJSON(response: Response, signal: AbortSignal): Promise<unknown> { const reader = response.body?.getReader(); if (!reader) throw invalid(); const cancel = () => { void reader.cancel().catch(() => {}); }; signal.addEventListener('abort', cancel, { once: true }); const decoder = new TextDecoder('utf-8', { fatal: true }); let bytes = 0, text = '', complete = false; try { for (;;) { signal.throwIfAborted(); const part = await reader.read(); signal.throwIfAborted(); if (part.done) break; bytes += part.value.byteLength; if (bytes > byteLimit) throw invalid(); text += decoder.decode(part.value, { stream: true }); } text += decoder.decode(); complete = true; return JSON.parse(text); } finally { signal.removeEventListener('abort', cancel); if (!complete) void reader.cancel().catch(() => {}); reader.releaseLock(); } }
export async function inventoryReferenceRequest(args: InventoryReferenceArgs, signal?: AbortSignal): Promise<InventoryReferenceAnalytics> {
  const selected = selection(args), controller = new AbortController(), abort = () => controller.abort(); signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort(); const timer = setTimeout(abort, 60000);
  let response: Response | undefined;
  try { controller.signal.throwIfAborted(); response = await fetch('/api/eve/inventory-reference', { method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(selected), signal: controller.signal }); if (!response.ok) throw new ConnectionResponseError(response.status === 401 ? 'Sign in again to load inventory reference values.' : response.status === 404 ? 'This character is no longer connected. Reload connection status.' : 'Inventory reference values could not be loaded. Try again or review the connection.', response.status); if (!response.headers.get('content-type')?.includes('application/json')) throw invalid(); const value = await readJSON(response, controller.signal); controller.signal.throwIfAborted(); return inventoryReferenceResponse(value, selected); }
  catch (error) { if (error instanceof ConnectionResponseError) throw error; throw new ConnectionResponseError(controller.signal.aborted ? 'The inventory reference request was cancelled or timed out.' : 'The inventory reference service could not be reached. Try again.'); }
  finally { if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {}); clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}
