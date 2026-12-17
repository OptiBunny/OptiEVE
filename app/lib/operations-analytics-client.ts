import { z } from 'zod';
import { ConnectionResponseError } from './connection-client';
import { isOverviewText } from './overview-summary';
import type { IndustryAnalytics, IndustryAnalyticsArgs } from './industry-analytics-types';
import type { InventoryAnalytics, InventoryAnalyticsArgs } from './inventory-analytics-types';

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const id = count.min(1);
const text = z.string().max(2048);
const name = z.string().min(1).max(512).refine(value => isOverviewText(value));
// Services normalize timestamps before projection; charts rely on UTC date keys
// and lexical ordering. Reject offsets or rollover dates in the projected DTO.
const date = z.string().length(24).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/).refine(value => Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value);
const status = z.enum(['ready', 'partial', 'needs_permission', 'unavailable', 'error']);
const freshness = z.strictObject({ state: z.enum(['fresh', 'stale', 'unknown']), retrievedAt: date.nullable(), cacheExpires: date.nullable(), lastModified: date.nullable() });
const entity = z.enum(['character', 'corporation']);
const available = (value: string) => value === 'ready' || value === 'partial';
const invalid = () => new ConnectionResponseError('The operations service returned an incomplete response. Refresh and try again.');
const invalidSelection = () => new ConnectionResponseError('Choose one connected character, an owner and valid read options.');
const assetCount = count.max(1000);
const inventoryArgsSchema = z.strictObject({ characterId: id, entity, page: id.max(500).optional() });
const inventorySchema = z.strictObject({
  characterId: id, entity, corporationId: id.nullable(), generatedAt: date, status, message: text,
  scope: z.enum(['esi-assets.read_assets.v1', 'esi-assets.read_corporation_assets.v1']),
  coverage: z.strictObject({ kind: z.enum(['complete_returned_list', 'partial', 'unknown', 'unavailable']), page: id.max(500), pages: id.nullable(), nextPage: id.max(500).nullable(), previousPage: id.max(500).nullable(), pageLimitReached: z.boolean(), records: assetCount }),
  freshness,
  summary: z.strictObject({ records: assetCount, types: assetCount, locations: assetCount, singletonRecords: assetCount, blueprintCopyRecords: assetCount, blueprintCopyUnknownRecords: assetCount, unmappedTypeRecords: assetCount }).nullable(),
  categories: z.array(z.strictObject({ categoryId: id.nullable(), name, records: assetCount, typeCount: assetCount })).max(1000),
  groups: z.array(z.strictObject({ groupId: id.nullable(), name, categoryId: id.nullable(), categoryName: name, records: assetCount, typeCount: assetCount })).max(1000),
  types: z.array(z.strictObject({ typeId: id, name, groupId: id.nullable(), groupName: name, categoryId: id.nullable(), categoryName: name, records: assetCount, quantity: count, singletonRecords: assetCount, blueprintCopyRecords: assetCount, blueprintCopyUnknownRecords: assetCount })).max(1000),
  locations: z.array(z.strictObject({ locationId: id, kind: z.enum(['station', 'solar_system', 'item', 'other']), records: assetCount, typeCount: assetCount })).max(1000), limitations: z.array(text).max(20),
});
const jobStates = ['active', 'cancelled', 'delivered', 'paused', 'ready', 'reverted'] as const;
// Matches the pinned official industryActivities data; other IDs stay explicit.
const activityLabels: Record<number, string> = { 1: 'Manufacturing', 3: 'Time Efficiency Research', 4: 'Material Efficiency Research', 5: 'Copying', 8: 'Invention', 9: 'Reactions' };
const jobStatus = z.enum(jobStates);
const jobCount = count.max(5000);
const calendarDate = z.string().length(10).regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => Number.isFinite(Date.parse(value + 'T00:00:00.000Z')) && new Date(value + 'T00:00:00.000Z').toISOString().slice(0, 10) === value);
const industrySchedule = z.strictObject({
  asOf: date, horizonDays: z.literal(30), activePastEndJobs: jobCount, activeNext24hJobs: jobCount,
  activeDays2To7Jobs: jobCount, activeDays8To30Jobs: jobCount, activeLaterJobs: jobCount,
  daily: z.array(z.strictObject({ date: calendarDate, activeJobs: jobCount.min(1) })).max(31),
});
const industryArgsSchema = z.strictObject({ characterId: id, entity, includeCompleted: z.boolean().optional(), page: id.max(500).optional() }).refine(value => value.entity === 'corporation' || value.page === undefined);
const industrySchema = z.strictObject({
  characterId: id, entity, corporationId: id.nullable(), includeCompleted: z.boolean(), generatedAt: date, status, message: text,
  scope: z.enum(['esi-industry.read_character_jobs.v1', 'esi-industry.read_corporation_jobs.v1']),
  coverage: z.strictObject({ kind: z.enum(['complete_returned_response', 'partial', 'unknown', 'unavailable']), page: id.max(500).nullable(), pages: id.nullable(), nextPage: id.max(500).nullable(), previousPage: id.max(500).nullable(), pageLimitReached: z.boolean(), rows: jobCount }),
  freshness,
  summary: z.strictObject({ jobs: jobCount, active: jobCount, ready: jobCount, paused: jobCount, activePastEnd: jobCount, activeDueWithin24h: jobCount, unknownBlueprintNames: jobCount, unknownProductNames: jobCount }).nullable(),
  schedule: industrySchedule.nullable(),
  statusCounts: z.array(z.strictObject({ status: jobStatus, count: jobCount })).max(6),
  activityCounts: z.array(z.strictObject({ activityId: id, label: name, count: jobCount })).max(5000),
  jobs: z.array(z.strictObject({ jobId: id, activityId: id, activityLabel: name, status: jobStatus, blueprintTypeId: id, blueprintName: name, productTypeId: id.nullable(), productName: name.nullable(), runs: count, startAt: date, endAt: date, durationSeconds: count, pauseAt: date.nullable(), completedAt: date.nullable() })).max(5000),
  limitations: z.array(text).max(20),
});
function blankFreshness(value: z.infer<typeof freshness>): boolean { return value.state === 'unknown' && value.retrievedAt === null && value.cacheExpires === null && value.lastModified === null; }
function validFreshness(value: z.infer<typeof freshness>, generatedAt: string): boolean {
  return value.retrievedAt !== null && Date.parse(value.retrievedAt) <= Date.parse(generatedAt) + 60000 && value.state === (Date.parse(value.retrievedAt) > Date.parse(generatedAt) || value.cacheExpires === null ? 'unknown' : Date.parse(value.cacheExpires) <= Date.parse(generatedAt) ? 'stale' : 'fresh');
}
export function inventoryAnalyticsResponse(value: unknown, input: InventoryAnalyticsArgs): InventoryAnalytics {
  const args = inventoryArgsSchema.safeParse(input); if (!args.success) throw invalidSelection();
  const parsed = inventorySchema.safeParse(value); if (!parsed.success) throw invalid();
  const result = parsed.data, coverage = result.coverage, selected = args.data, corporation = selected.entity === 'corporation', page = selected.page ?? 1;
  if (result.characterId !== selected.characterId || result.entity !== selected.entity || coverage.page !== page || coverage.previousPage !== (page > 1 ? page - 1 : null) ||
      result.scope !== (corporation ? 'esi-assets.read_corporation_assets.v1' : 'esi-assets.read_assets.v1') || !corporation && result.corporationId !== null) throw invalid();
  if (!available(result.status)) {
    if (result.corporationId !== null || coverage.kind !== 'unavailable' || coverage.records !== 0 || coverage.pages !== null || coverage.nextPage !== null || coverage.pageLimitReached || result.summary !== null || result.types.length || result.categories.length || result.groups.length || result.locations.length || !blankFreshness(result.freshness)) throw invalid();
    return result;
  }
  const more = coverage.pages === null ? null : page < coverage.pages;
  const kind = coverage.pages === null ? 'unknown' : page === 1 && coverage.pages === 1 ? 'complete_returned_list' : 'partial';
  if (kind === 'partial' && !coverage.records) throw invalid();
  if (corporation && result.corporationId === null || !validFreshness(result.freshness, result.generatedAt) || coverage.kind !== kind || coverage.pages !== null && coverage.pages < page || coverage.nextPage !== (more && page < 500 ? page + 1 : null) || coverage.pageLimitReached !== (page === 500 && more !== false) || result.summary === null) throw invalid();
  const summary = result.summary, types = result.types;
  if (summary.records !== coverage.records || summary.types !== types.length || summary.locations !== result.locations.length ||
      new Set(types.map(row => row.typeId)).size !== types.length || new Set(result.categories.map(row => row.categoryId)).size !== result.categories.length || new Set(result.groups.map(row => row.groupId)).size !== result.groups.length || new Set(result.locations.map(row => row.locationId)).size !== result.locations.length ||
      summary.records !== types.reduce((sum, row) => sum + row.records, 0) || summary.records !== result.locations.reduce((sum, row) => sum + row.records, 0) ||
      summary.records !== result.categories.reduce((sum, row) => sum + row.records, 0) || summary.records !== result.groups.reduce((sum, row) => sum + row.records, 0) ||
      result.categories.reduce((sum, row) => sum + row.typeCount, 0) !== types.length || result.groups.reduce((sum, row) => sum + row.typeCount, 0) !== types.length ||
      result.locations.reduce((sum, row) => sum + row.typeCount, 0) < types.length ||
      (['singletonRecords', 'blueprintCopyRecords', 'blueprintCopyUnknownRecords'] as const).some(key => summary[key] !== types.reduce((sum, row) => sum + row[key], 0)) ||
      summary.unmappedTypeRecords !== types.filter(row => row.groupId === null).reduce((sum, row) => sum + row.records, 0) ||
      result.status !== (kind === 'complete_returned_list' && result.freshness.state === 'fresh' && summary.unmappedTypeRecords === 0 ? 'ready' : 'partial')) throw invalid();
  if (types.some(row => row.records === 0 || row.singletonRecords > row.records || row.blueprintCopyRecords + row.blueprintCopyUnknownRecords > row.records || (row.groupId === null) !== (row.categoryId === null) || row.groupId === null && (row.name !== `Type ${row.typeId}` || row.groupName !== 'Unmapped group' || row.categoryName !== 'Unmapped category')) ||
      result.locations.some(row => row.records === 0 || row.typeCount === 0 || row.typeCount > Math.min(types.length, row.records))) throw invalid();
  const categories = new Map(result.categories.map(row => [row.categoryId, { row, members: 0, records: 0 }]));
  const groups = new Map(result.groups.map(row => [row.groupId, { row, members: 0, records: 0 }]));
  for (const type of types) {
    const category = categories.get(type.categoryId), group = groups.get(type.groupId);
    if (!category || !group || category.row.name !== type.categoryName || group.row.name !== type.groupName ||
        group.row.categoryId !== type.categoryId || group.row.categoryName !== type.categoryName) throw invalid();
    category.members++; category.records += type.records;
    group.members++; group.records += type.records;
  }
  for (const { row, members, records } of categories.values()) {
    if (!members || members !== row.typeCount || records !== row.records) throw invalid();
  }
  for (const { row, members, records } of groups.values()) {
    if (!members || members !== row.typeCount || records !== row.records) throw invalid();
  }
  return result;
}
export function industryAnalyticsResponse(value: unknown, input: IndustryAnalyticsArgs): IndustryAnalytics {
  const args = industryArgsSchema.safeParse(input); if (!args.success) throw invalidSelection();
  const parsed = industrySchema.safeParse(value); if (!parsed.success) throw invalid();
  const result = parsed.data, coverage = result.coverage, selected = args.data, corporation = selected.entity === 'corporation';
  const page = corporation ? selected.page ?? 1 : null;
  if (result.characterId !== selected.characterId || result.entity !== selected.entity || result.includeCompleted !== (selected.includeCompleted ?? false) || coverage.page !== page ||
      result.scope !== (corporation ? 'esi-industry.read_corporation_jobs.v1' : 'esi-industry.read_character_jobs.v1') || coverage.previousPage !== (page !== null && page > 1 ? page - 1 : null) || !corporation && result.corporationId !== null) throw invalid();
  if (!available(result.status)) {
    if (result.corporationId !== null || coverage.kind !== 'unavailable' || coverage.rows !== 0 || coverage.pages !== null || coverage.nextPage !== null || coverage.pageLimitReached || result.summary !== null || result.schedule !== null || result.jobs.length || result.statusCounts.length || result.activityCounts.length || !blankFreshness(result.freshness)) throw invalid();
    return result;
  }
  const more = coverage.pages === null || page === null ? null : page < coverage.pages;
  const kind = corporation ? coverage.pages === null ? 'unknown' : page === 1 && coverage.pages === 1 ? 'complete_returned_response' : 'partial' : 'complete_returned_response';
  if (corporation && result.corporationId === null || !validFreshness(result.freshness, result.generatedAt) || coverage.kind !== kind ||
      !corporation && coverage.pages !== null || coverage.pages !== null && page !== null && coverage.pages < page || coverage.nextPage !== (more && page !== null && page < 500 ? page + 1 : null) ||
      coverage.pageLimitReached !== (page === 500 && more !== false) || result.summary === null || coverage.rows !== result.jobs.length || result.summary.jobs !== result.jobs.length ||
      new Set(result.jobs.map(job => job.jobId)).size !== result.jobs.length || result.statusCounts.length !== 6 || new Set(result.statusCounts.map(row => row.status)).size !== 6 ||
      new Set(result.activityCounts.map(row => row.activityId)).size !== result.activityCounts.length ||
      result.activityCounts.reduce((sum, row) => sum + row.count, 0) !== result.jobs.length) throw invalid();
  const summary = result.summary, jobs = result.jobs, generated = Date.parse(result.generatedAt);
  const statusMap = new Map<string, number>();
  const activityMap = new Map<number, { count: number; label: string }>();
  const typeNameMap = new Map<number, string>();
  const buckets = [0, 0, 0, 0, 0];
  const days = new Map<string, number>();
  function checkTypeName(typeId: number, name: string | null) {
    if (name === null) throw invalid();
    const previous = typeNameMap.get(typeId);
    if (previous !== undefined && previous !== name) throw invalid();
    typeNameMap.set(typeId, name);
  }
  let unknownBlueprint = 0, unknownProduct = 0;
  for (const job of jobs) {
    statusMap.set(job.status, (statusMap.get(job.status) ?? 0) + 1);
    const entry = activityMap.get(job.activityId);
    if (entry) { if (entry.label !== job.activityLabel) throw invalid(); entry.count++; }
    else activityMap.set(job.activityId, { count: 1, label: job.activityLabel });
    if (job.activityLabel !== (activityLabels[job.activityId] ?? `Activity ${job.activityId}`)) throw invalid();
    const end = Date.parse(job.endAt);
    if (end < Date.parse(job.startAt)) throw invalid();
    if ((job.productTypeId === null) !== (job.productName === null)) throw invalid();
    if (job.blueprintName === `Type ${job.blueprintTypeId}`) unknownBlueprint++;
    if (job.productTypeId !== null && job.productName === `Type ${job.productTypeId}`) unknownProduct++;
    checkTypeName(job.blueprintTypeId, job.blueprintName);
    if (job.productTypeId !== null) checkTypeName(job.productTypeId, job.productName);
    if (job.status !== 'active') continue;
    const offset = end - generated;
    buckets[offset <= 0 ? 0 : offset <= 86400000 ? 1 : offset <= 604800000 ? 2 : offset <= 2592000000 ? 3 : 4]++;
    if (offset > 0 && offset <= 2592000000) { const day = job.endAt.slice(0, 10); days.set(day, (days.get(day) ?? 0) + 1); }
  }
  if (result.statusCounts.some(row => row.count !== (statusMap.get(row.status) ?? 0)) ||
      activityMap.size !== result.activityCounts.length ||
      result.activityCounts.some(row => {
        const activity = activityMap.get(row.activityId);
        return !activity || row.count !== activity.count || row.label !== activity.label;
      }) ||
      summary.active !== (statusMap.get('active') ?? 0) || summary.ready !== (statusMap.get('ready') ?? 0) || summary.paused !== (statusMap.get('paused') ?? 0) ||
      summary.activePastEnd !== buckets[0] || summary.activeDueWithin24h !== buckets[1] ||
      summary.unknownBlueprintNames > unknownBlueprint || summary.unknownProductNames > unknownProduct ||
      result.status !== (kind === 'complete_returned_response' && result.freshness.state === 'fresh' && summary.unknownBlueprintNames === 0 && summary.unknownProductNames === 0 ? 'ready' : 'partial')) throw invalid();
  // Validate every schedule value independently against the accepted rows and
  // completion timestamp; a plausible aggregate alone is not evidence.
  const schedule = result.schedule;
  if (schedule === null || schedule.asOf !== result.generatedAt) throw invalid();
  const actual = [schedule.activePastEndJobs, schedule.activeNext24hJobs, schedule.activeDays2To7Jobs, schedule.activeDays8To30Jobs, schedule.activeLaterJobs];
  const daily = [...days].sort(([a], [b]) => a.localeCompare(b));
  if (actual.some((value, index) => value !== buckets[index]) || schedule.daily.length !== daily.length || schedule.daily.some((row, index) => row.date !== daily[index][0] || row.activeJobs !== daily[index][1])) throw invalid();
  return result;
}

async function read(path: string, args: unknown, signal?: AbortSignal): Promise<unknown> {
  const controller = new AbortController(), abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
  const timer = setTimeout(abort, 60000);
  let response: Response | undefined;
  try {
    controller.signal.throwIfAborted();
    response = await fetch('/api/eve/' + path, { method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args), signal: controller.signal });
    if (!response.ok) throw new ConnectionResponseError(response.status === 401 ? 'Sign in again to load your operations.' : response.status === 404 ? 'This character is no longer connected. Reload connection status.' : 'Operations could not be loaded. Try again or review the connection.', response.status);
    if (!response.headers.get('content-type')?.includes('application/json')) throw invalid();
    const value: unknown = await response.json(); controller.signal.throwIfAborted(); return value;
  } catch (error) {
    if (error instanceof ConnectionResponseError) throw error;
    throw new ConnectionResponseError(controller.signal.aborted ? 'The operations request was cancelled or timed out.' : 'The operations service could not be reached. Try again.');
  } finally { if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {}); clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}
export async function industryAnalyticsRequest(args: IndustryAnalyticsArgs, signal?: AbortSignal) {
  if (!industryArgsSchema.safeParse(args).success) throw invalidSelection();
  return industryAnalyticsResponse(await read('industry-analytics', args, signal), args);
}
export async function inventoryAnalyticsRequest(args: InventoryAnalyticsArgs, signal?: AbortSignal) {
  if (!inventoryArgsSchema.safeParse(args).success) throw invalidSelection();
  return inventoryAnalyticsResponse(await read('inventory-analytics', args, signal), args);
}
