import { z } from 'zod';
import { ConnectionResponseError } from './connection-client';
import { isOverviewText } from './overview-summary';
import type { CharacterAnalytics, CharacterAnalyticsRequest, CharacterSkillGroup, CharacterSkillsAnalytics } from './character-analytics-types';
import type { WalletAnalytics, WalletAnalyticsArgs, WalletActivityBucket, WalletActivityTotals } from './wallet-analytics-types';

const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const id = count.min(1);
const text = z.string().max(2048);
const name = z.string().min(1).max(512).refine(value => value === value.trim() && isOverviewText(value));
const date = z.string().max(64).refine(value => {
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  const wall = match ? Date.parse(match[1] + 'Z') : NaN;
  return !!match && Number.isFinite(wall) && new Date(wall).toISOString().slice(0, 19) === match[1] && Number.isFinite(Date.parse(value));
});
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value);
const status = z.enum(['ready', 'partial', 'needs_permission', 'unavailable', 'error']);
const freshness = z.enum(['fresh', 'stale', 'unknown']);
const level = count.max(5);
const section = <T extends z.ZodType>(data: T, scope: string) => z.strictObject({ status, scope: z.literal(scope), message: text, retrievedAt: date.nullable(), cacheExpires: date.nullable(), freshness, data: data.nullable() });
const skills = z.strictObject({
  totalSp: count, unallocatedSp: count.nullable(), reportedSkillSp: count, skillCount: count.max(2000), trainedSkillCount: count, activeSkillCount: count, reducedActiveSkillCount: count, boostedActiveSkillCount: count,
  levelDistribution: z.array(z.strictObject({ level, trainedCount: count, activeCount: count })).length(6),
  groups: z.array(z.strictObject({ groupId: id.nullable(), name, skillCount: count, skillpoints: count })).max(2000),
  skills: z.array(z.strictObject({ typeId: id, name, groupId: id.nullable(), groupName: name, trainedLevel: level, activeLevel: level, skillpoints: count })).max(2000),
}).refine(value => value.skillCount === value.skills.length && new Set(value.skills.map(row => row.typeId)).size === value.skillCount && value.levelDistribution.every((row, i) => row.level === i) && new Set(value.groups.map(row => row.groupId)).size === value.groups.length && value.levelDistribution.reduce((sum, row) => sum + row.trainedCount, 0) === value.skillCount && value.levelDistribution.reduce((sum, row) => sum + row.activeCount, 0) === value.skillCount && value.groups.reduce((sum, row) => sum + row.skillCount, 0) === value.skillCount && value.groups.reduce((sum, row) => sum + row.skillpoints, 0) === value.reportedSkillSp);
const schedule = z.strictObject({
  asOf: date, elapsedEntries: count.max(1000), next24hEntries: count.max(1000), days2To7Entries: count.max(1000), days8To30Entries: count.max(1000), laterEntries: count.max(1000), missingFinishEntries: count.max(1000),
  daily: z.array(z.strictObject({ date: day, entries: count.min(1).max(1000) })).max(31),
});
const queue = z.strictObject({
  schedule,
  entryCount: count.max(1000), timedEntryCount: count, passedFinishEntryCount: count, nextPlannedFinishAt: date.nullable(), lastPlannedFinishAt: date.nullable(),
  entries: z.array(z.strictObject({ position: count, typeId: id, name, finishedLevel: level.min(1), startAt: date.nullable(), finishAt: date.nullable(), levelStartSp: count.nullable(), levelEndSp: count.nullable(), trainingStartSp: count.nullable() })).max(1000),
}).refine(value => value.entryCount === value.entries.length && value.timedEntryCount <= value.entryCount && value.passedFinishEntryCount <= value.entryCount && new Set(value.entries.map(row => row.position)).size === value.entries.length);
const attributes = z.strictObject({ charisma: count, intelligence: count, memory: count, perception: count, willpower: count, bonusRemaps: count.nullable(), lastRemapAt: date.nullable(), accruedRemapCooldownAt: date.nullable() });
const characterSchema = z.strictObject({
  characterId: id, generatedAt: date, status, message: text,
  skills: section(skills, 'esi-skills.read_skills.v1'), queue: section(queue, 'esi-skills.read_skillqueue.v1'), attributes: section(attributes, 'esi-skills.read_skills.v1'),
});
// A received finite JSON number can contain 324 fractional digits (5e-324).
// 2,500 bounded amounts fit in 20 integer digits; exact checks below also
// constrain the combined incoming/outgoing magnitude to the reported count.
const decimal = z.string().max(345).regex(/^(?:0|[1-9]\d{0,19})(?:\.\d{1,324})?$/);
const signed = z.string().max(346).regex(/^-?(?:0|[1-9]\d{0,19})(?:\.\d{1,324})?$/);
const totals = z.strictObject({ incomingISK: decimal, outgoingISK: decimal, netISK: signed });
const bucket = { entries: count.max(2500), amountEntries: count.max(2500), missingAmountEntries: count.max(2500), totals: totals.nullable() };
const categoryIds = ['market', 'transfers', 'rewards', 'fees', 'industry', 'contracts', 'other'] as const;
const walletSchema = z.strictObject({
  characterId: id, entity: z.enum(['character', 'corporation']), division: id.max(7).nullable(), corporationId: id.nullable(), generatedAt: date, status, message: text, scope: z.enum(['esi-wallet.read_character_wallet.v1', 'esi-wallet.read_corporation_wallets.v1']),
  coverage: z.strictObject({ kind: z.enum(['complete_returned_window', 'partial', 'unknown', 'unavailable']), page: id.max(500), pages: id.nullable(), nextPage: id.max(500).nullable(), previousPage: id.max(500).nullable(), pageLimitReached: z.boolean(), entries: count.max(2500), amountEntries: count.max(2500), missingAmountEntries: count.max(2500), earliest: date.nullable(), latest: date.nullable() }),
  freshness: z.strictObject({ state: freshness, retrievedAt: date.nullable(), cacheExpires: date.nullable(), lastModified: date.nullable() }), totals: totals.nullable(),
  daily: z.array(z.strictObject({ date: day, ...bucket })).max(2500), categories: z.array(z.strictObject({ id: z.enum(categoryIds), label: name, ...bucket })).max(7), categoryDaily: z.array(z.strictObject({ date: day, categoryId: z.enum(categoryIds), ...bucket })).max(2500), precisionPolicy: text, limitations: z.array(text).max(20),
});
const invalid = () => new ConnectionResponseError('The analytics service returned an incomplete response. Refresh and try again.');
function skillSummariesMatch(value: CharacterSkillsAnalytics): boolean {
  const groups = new Map<number | null, CharacterSkillGroup>();
  const trained = [0, 0, 0, 0, 0, 0], active = [0, 0, 0, 0, 0, 0];
  let reportedSp = 0, reduced = 0, boosted = 0;
  for (const skill of value.skills) {
    reportedSp += skill.skillpoints;
    trained[skill.trainedLevel]++;
    active[skill.activeLevel]++;
    if (skill.activeLevel < skill.trainedLevel) reduced++;
    if (skill.activeLevel > skill.trainedLevel) boosted++;
    const group = groups.get(skill.groupId);
    if (group) {
      if (group.name !== skill.groupName) return false;
      group.skillCount++;
      group.skillpoints += skill.skillpoints;
    } else {
      groups.set(skill.groupId, { groupId: skill.groupId, name: skill.groupName, skillCount: 1, skillpoints: skill.skillpoints });
    }
  }
  return value.reportedSkillSp === reportedSp && value.trainedSkillCount === value.skillCount - trained[0] &&
    value.activeSkillCount === value.skillCount - active[0] && value.reducedActiveSkillCount === reduced && value.boostedActiveSkillCount === boosted &&
    value.levelDistribution.every(row => row.trainedCount === trained[row.level] && row.activeCount === active[row.level]) &&
    value.groups.length === groups.size && value.groups.every(row => {
      const expected = groups.get(row.groupId);
      return expected !== undefined && expected.name === row.name && expected.skillCount === row.skillCount && expected.skillpoints === row.skillpoints;
    });
}
export function characterAnalyticsResponse(value: unknown, args: CharacterAnalyticsRequest): CharacterAnalytics {
  const parsed = characterSchema.safeParse(value);
  if (!parsed.success || parsed.data.characterId !== args.characterId) throw invalid();
  const result = parsed.data, sections = [result.skills, result.queue, result.attributes], generated = Date.parse(result.generatedAt);
  for (const part of sections) {
    if (part.data === null) { if (['ready', 'partial'].includes(part.status) || part.retrievedAt !== null || part.cacheExpires !== null || part.freshness !== 'unknown') throw invalid(); }
    else if (part.retrievedAt === null || part.freshness !== (Date.parse(part.retrievedAt) > generated || part.cacheExpires === null ? 'unknown' : Date.parse(part.cacheExpires) <= generated ? 'stale' : 'fresh') || part.status !== (part.freshness === 'fresh' ? 'ready' : 'partial')) throw invalid();
  }
  const expectedStatus = sections.every(part => part.status === 'ready') ? 'ready' : sections.some(part => part.data !== null) ? 'partial' : sections.every(part => part.status === 'needs_permission') ? 'needs_permission' : sections.some(part => part.status === 'error') ? 'error' : 'unavailable';
  if (result.status !== expectedStatus || result.skills.data && !skillSummariesMatch(result.skills.data)) throw invalid();
  if (result.queue.data) {
    const queue = result.queue.data, entries = queue.entries;
    const names = new Map<number, string>();
    for (const skill of result.skills.data?.skills ?? []) names.set(skill.typeId, skill.name);
    // Independently reconstruct the six disjoint buckets and chart dates from
    // validated entries; a plausible but inconsistent schedule must not render.
    const expected = { elapsedEntries: 0, next24hEntries: 0, days2To7Entries: 0, days8To30Entries: 0, laterEntries: 0, missingFinishEntries: 0 };
    const daily = new Map<string, number>();
    for (const row of entries) {
      const knownName = names.get(row.typeId);
      if (knownName !== undefined && knownName !== row.name) throw invalid();
      names.set(row.typeId, row.name);
      if (row.finishAt === null) { expected.missingFinishEntries++; continue; }
      const finish = Date.parse(row.finishAt), remaining = finish - generated;
      if (remaining <= 0) expected.elapsedEntries++;
      else if (remaining <= 86400000) expected.next24hEntries++;
      else if (remaining <= 7 * 86400000) expected.days2To7Entries++;
      else if (remaining <= 30 * 86400000) expected.days8To30Entries++;
      else expected.laterEntries++;
      if (remaining > 0 && remaining <= 30 * 86400000) {
        const date = new Date(finish).toISOString().slice(0, 10);
        daily.set(date, (daily.get(date) ?? 0) + 1);
      }
    }
    const dates = [...daily].sort(([left], [right]) => left.localeCompare(right));
    if (queue.schedule.asOf !== result.generatedAt || (Object.keys(expected) as Array<keyof typeof expected>).some(key => queue.schedule[key] !== expected[key]) ||
        queue.schedule.daily.length !== dates.length || queue.schedule.daily.some((row, index) => row.date !== dates[index][0] || row.entries !== dates[index][1])) throw invalid();
    const future = entries.flatMap(row => row.finishAt !== null && Date.parse(row.finishAt) > generated ? [row.finishAt] : []).sort((a, b) => Date.parse(a) - Date.parse(b));
    if (new Set(entries.map(row => `${row.typeId}:${row.finishedLevel}`)).size !== entries.length || entries.some((row, index) => index > 0 && row.position <= entries[index - 1].position || row.startAt !== null && row.finishAt !== null && Date.parse(row.finishAt) < Date.parse(row.startAt) || row.levelStartSp !== null && row.levelEndSp !== null && row.levelEndSp < row.levelStartSp) ||
        queue.timedEntryCount !== entries.filter(row => row.startAt !== null && row.finishAt !== null).length || queue.passedFinishEntryCount !== entries.filter(row => row.finishAt !== null && Date.parse(row.finishAt) <= generated).length ||
        queue.nextPlannedFinishAt !== (future[0] ?? null) || queue.lastPlannedFinishAt !== (future[future.length - 1] ?? null)) throw invalid();
  }
  return result;
}
function exactParts(values: string[]): bigint[] {
  const scale = Math.max(0, ...values.map(value => value.split('.')[1]?.length ?? 0));
  return values.map(value => { const negative = value.startsWith('-'), [whole, fraction = ''] = (negative ? value.slice(1) : value).split('.'); return BigInt(whole + fraction.padEnd(scale, '0')) * (negative ? -1n : 1n); });
}
function validTotals(value: WalletActivityTotals, amounts: number): boolean {
  const [incoming, outgoing, net] = exactParts([value.incomingISK, value.outgoingISK, value.netISK]);
  const [combinedIncoming, combinedOutgoing, combinedLimit] = exactParts([value.incomingISK, value.outgoingISK, String(BigInt(Number.MAX_SAFE_INTEGER) * BigInt(amounts))]);
  return incoming - outgoing === net && combinedIncoming + combinedOutgoing <= combinedLimit;
}
function validBucket(value: WalletActivityBucket): boolean {
  return value.entries === value.amountEntries + value.missingAmountEntries && (value.totals === null ? value.entries > 0 && value.amountEntries === 0 : (value.entries === 0 || value.amountEntries > 0) && validTotals(value.totals, value.amountEntries));
}
function matchingBuckets(values: WalletActivityBucket[], total: WalletActivityBucket): boolean {
  if (values.some(value => value.entries === 0 || !validBucket(value)) || values.reduce((sum, value) => sum + value.entries, 0) !== total.entries || values.reduce((sum, value) => sum + value.amountEntries, 0) !== total.amountEntries) return false;
  for (const key of ['incomingISK', 'outgoingISK', 'netISK'] as const) {
    const amounts = exactParts([total.totals?.[key] ?? '0', ...values.map(value => value.totals?.[key] ?? '0')]);
    if (amounts[0] !== amounts.slice(1).reduce((sum, amount) => sum + amount, 0n)) return false;
  }
  return true;
}
function matchingIntersections(value: WalletAnalytics, total: WalletActivityBucket): boolean {
  const cells = value.categoryDaily;
  if (!matchingBuckets(cells, total)) return false;
  const days = new Map<string, WalletActivityBucket[]>(), categories = new Map<string, WalletActivityBucket[]>();
  for (let index = 0; index < cells.length; index++) {
    const cell = cells[index], previous = cells[index - 1];
    if (previous && (cell.date < previous.date || cell.date === previous.date && categoryIds.indexOf(cell.categoryId) <= categoryIds.indexOf(previous.categoryId))) return false;
    if (!days.has(cell.date)) days.set(cell.date, []);
    if (!categories.has(cell.categoryId)) categories.set(cell.categoryId, []);
    days.get(cell.date)!.push(cell); categories.get(cell.categoryId)!.push(cell);
  }
  return days.size === value.daily.length && categories.size === value.categories.length &&
    value.daily.every(row => matchingBuckets(days.get(row.date) ?? [], row)) &&
    value.categories.every(row => matchingBuckets(categories.get(row.id) ?? [], row));
}
const categoryLabels = { market: 'Market activity', transfers: 'Transfers', rewards: 'Rewards and bounties', fees: 'Taxes and fees', industry: 'Industry and services', contracts: 'Contracts', other: 'Other activity' } as const;
export function walletAnalyticsResponse(value: unknown, args: WalletAnalyticsArgs): WalletAnalytics {
  const parsed = walletSchema.safeParse(value);
  if (!parsed.success) throw invalid();
  const result = parsed.data, coverage = result.coverage;
  if (result.characterId !== args.characterId || result.entity !== args.entity || result.division !== (args.entity === 'corporation' ? args.division : null) || coverage.page !== (args.page ?? 1) || result.scope !== (args.entity === 'corporation' ? 'esi-wallet.read_corporation_wallets.v1' : 'esi-wallet.read_character_wallet.v1') || (args.entity === 'character' && result.corporationId !== null) || (['ready', 'partial'].includes(result.status) && args.entity === 'corporation' && result.corporationId === null) || new Set(result.daily.map(row => row.date)).size !== result.daily.length || new Set(result.categories.map(row => row.id)).size !== result.categories.length) throw invalid();
  if ([coverage, ...result.daily, ...result.categories].some(row => row.entries !== row.amountEntries + row.missingAmountEntries) || (coverage.nextPage !== null && coverage.nextPage !== coverage.page + 1) || coverage.previousPage !== (coverage.page > 1 ? coverage.page - 1 : null)) throw invalid();
  if (!['ready', 'partial'].includes(result.status)) {
    if (coverage.kind !== 'unavailable' || coverage.entries !== 0 || coverage.pages !== null || coverage.nextPage !== null || coverage.pageLimitReached || coverage.earliest !== null || coverage.latest !== null || result.corporationId !== null || result.totals !== null || result.daily.length || result.categories.length || result.categoryDaily.length || result.freshness.state !== 'unknown' || result.freshness.retrievedAt !== null || result.freshness.cacheExpires !== null || result.freshness.lastModified !== null) throw invalid();
    return result;
  }
  const total = { ...coverage, totals: result.totals }, more = coverage.pages === null ? null : coverage.page < coverage.pages;
  const kind = coverage.pages === null ? 'unknown' : coverage.page === 1 && coverage.pages === 1 ? 'complete_returned_window' : 'partial';
  if (result.freshness.retrievedAt === null) throw invalid();
  const received = Date.parse(result.freshness.retrievedAt), generated = Date.parse(result.generatedAt);
  if (received > generated + 60000 || coverage.latest !== null && Date.parse(coverage.latest) > received + 60000) throw invalid();
  const expectedFreshness = received > generated || result.freshness.cacheExpires === null ? 'unknown' : Date.parse(result.freshness.cacheExpires) <= generated ? 'stale' : 'fresh';
  if (!validBucket(total) || !matchingBuckets(result.daily, total) || !matchingBuckets(result.categories, total) || !matchingIntersections(result, total) || result.categories.some(row => row.label !== categoryLabels[row.id]) ||
      coverage.pages !== null && coverage.pages < coverage.page || coverage.nextPage !== (more && coverage.page < 500 ? coverage.page + 1 : null) || coverage.pageLimitReached !== (coverage.page === 500 && more !== false) || coverage.kind !== kind ||
      result.freshness.state !== expectedFreshness || result.status !== (kind === 'complete_returned_window' && !coverage.missingAmountEntries && expectedFreshness === 'fresh' ? 'ready' : 'partial') ||
      result.daily.some((row, index) => index > 0 && row.date <= result.daily[index - 1].date)) throw invalid();
  if (coverage.entries === 0) { if (coverage.earliest !== null || coverage.latest !== null) throw invalid(); }
  else if (coverage.earliest === null || coverage.latest === null || Date.parse(coverage.earliest) > Date.parse(coverage.latest) || new Date(coverage.earliest).toISOString().slice(0, 10) !== result.daily[0]?.date || new Date(coverage.latest).toISOString().slice(0, 10) !== result.daily[result.daily.length - 1]?.date) throw invalid();
  return result;
}
// The larger wallet matrix is still one bounded response. Count actual bytes,
// keep one growing buffer, and remove the abort listener after each read.
async function walletJSON(response: Response, signal: AbortSignal): Promise<unknown> {
  const limit = 16 * 1024 * 1024;
  const declared = response.headers.get('content-length');
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > limit) throw invalid();
  const reader = response.body?.getReader();
  if (!reader) throw invalid();
  let bytes = new Uint8Array(16384), size = 0, done = false, cancel = () => {};
  try {
    for (;;) {
      signal.throwIfAborted();
      const part = await new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
        const stop = () => { signal.removeEventListener('abort', stop); reject(new Error('cancelled')); }; cancel = stop;
        signal.addEventListener('abort', stop, { once: true });
        if (signal.aborted) { stop(); return; }
        reader.read().then(value => { signal.removeEventListener('abort', stop); resolve(value); }, error => { signal.removeEventListener('abort', stop); reject(error); });
      });
      signal.throwIfAborted();
      if (part.done) { done = true; break; }
      if (part.value.byteLength > limit - size) throw invalid();
      const required = size + part.value.byteLength;
      if (required > bytes.byteLength) {
        const expanded = new Uint8Array(Math.min(limit, Math.max(required, bytes.byteLength * 2)));
        expanded.set(bytes.subarray(0, size)); bytes = expanded;
      }
      bytes.set(part.value, size); size = required;
    }
    signal.throwIfAborted();
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)));
    signal.throwIfAborted();
    return value;
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!done) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
async function read(path: string, args: unknown, signal?: AbortSignal): Promise<unknown> {
  const controller = new AbortController(); const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  const timer = setTimeout(abort, 60000);
  let response: Response | undefined;
  try {
    controller.signal.throwIfAborted();
    response = await fetch('/api/eve/' + path, { method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args), signal: controller.signal });
    if (!response.ok) throw new ConnectionResponseError(response.status === 401 ? 'Sign in again to load your analytics.' : response.status === 404 ? 'This character is no longer connected. Reload connection status.' : 'Analytics could not be loaded. Try again or review the connection.', response.status);
    if (!response.headers.get('content-type')?.includes('application/json')) throw invalid();
    const value: unknown = path === 'wallet-analytics' ? await walletJSON(response, controller.signal) : await response.json();
    controller.signal.throwIfAborted();
    return value;
  } catch (error) {
    if (error instanceof ConnectionResponseError) throw error;
    throw new ConnectionResponseError(controller.signal.aborted ? 'The analytics request was cancelled or timed out.' : 'The analytics service could not be reached. Try again.');
  } finally { if (response?.body && !response.body.locked) void response.body.cancel().catch(() => {}); clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}
export async function characterAnalyticsRequest(args: CharacterAnalyticsRequest, signal?: AbortSignal) { return characterAnalyticsResponse(await read('character-analytics', args, signal), args); }
export async function walletAnalyticsRequest(args: WalletAnalyticsArgs, signal?: AbortSignal) { return walletAnalyticsResponse(await read('wallet-analytics', args, signal), args); }

/** Chart geometry is approximate; the accompanying value stays an exact decimal string. */
export function decimalWidth(value: string, maximum: string): number {
  const scale = Math.max(value.split('.')[1]?.length ?? 0, maximum.split('.')[1]?.length ?? 0);
  const units = (input: string) => { const [whole, fraction = ''] = input.split('.'); return BigInt(whole + fraction.padEnd(scale, '0')); };
  const top = units(maximum); return top === 0n ? 0 : Number(units(value) * 10000n / top) / 100;
}
export function decimalMaximum(values: string[]): string {
  return values.reduce((maximum, value) => {
    const scale = Math.max(value.split('.')[1]?.length ?? 0, maximum.split('.')[1]?.length ?? 0);
    const units = (input: string) => { const [whole, fraction = ''] = input.split('.'); return BigInt(whole + fraction.padEnd(scale, '0')); };
    return units(value) > units(maximum) ? value : maximum;
  }, '0');
}
export function formatISK(value: string): string { const [whole, fraction] = value.split('.'); return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (fraction === undefined ? '' : '.' + fraction); }
