import type { OverviewMetric, OverviewSectionId } from './overview-types';

export class OverviewDataError extends Error {}
const invalid = (): never => { throw new OverviewDataError('EVE returned data that could not be summarized safely.'); };
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const integer = (value: unknown, minimum = 0): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
const money = (value: unknown, minimum = 0): value is number => typeof value === 'number' && Number.isFinite(value) && value >= minimum && Math.abs(value) <= Number.MAX_SAFE_INTEGER / 100;
const count = (label: string, value: number): OverviewMetric => ({ label, value, unit: 'count' });
type Money = { units: bigint; scale: number };
const centLimit = BigInt(Number.MAX_SAFE_INTEGER);
function decimal(value: number): Money {
  if (!Number.isFinite(value)) return invalid();
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/.exec(String(value));
  if (!match) return invalid();
  const fraction = match[3] ?? '', exponent = Number(match[4] ?? 0) - fraction.length;
  const units = BigInt(match[2] + fraction) * (match[1] ? -1n : 1n);
  return { units: exponent > 0 ? units * 10n ** BigInt(exponent) : units, scale: Math.max(0, -exponent) };
}
function bounded(value: Money): Money {
  if ((value.units < 0n ? -value.units : value.units) * 100n > centLimit * 10n ** BigInt(value.scale)) return invalid();
  return value;
}
// Exact arithmetic on received JSON-number decimals, then one cent rounding:
// ties go away from zero. Reject a result the numeric wire contract cannot retain.
export function numericISK(value: number | Money): number {
  const exact = bounded(typeof value === 'number' ? decimal(value) : value);
  const divisor = 10n ** BigInt(Math.max(0, exact.scale - 2)), magnitude = exact.units < 0n ? -exact.units : exact.units;
  const cents = (exact.scale <= 2 ? magnitude * 10n ** BigInt(2 - exact.scale) : magnitude / divisor + (magnitude % divisor * 2n >= divisor ? 1n : 0n)) * (exact.units < 0n ? -1n : 1n);
  if ((cents < 0n ? -cents : cents) > centLimit) return invalid();
  const digits = String(cents < 0n ? -cents : cents).padStart(3, '0');
  const valueNumber = Number((cents < 0n ? '-' : '') + digits.slice(0, -2) + '.' + digits.slice(-2));
  const restored = decimal(valueNumber);
  if (restored.units * 100n !== cents * 10n ** BigInt(restored.scale)) return invalid();
  return valueNumber;
}
const isk = (label: string, value: number | Money): OverviewMetric => ({ label, value: numericISK(value), unit: 'ISK' });
function notional(price: number, quantity: number): Money {
  const value = decimal(price);
  return bounded({ units: value.units * BigInt(quantity), scale: value.scale });
}

// ESI dates use an explicit timezone. Reject rollover dates and ambiguous local time.
export function overviewDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
  const localTime = Date.parse(value.slice(0, 19) + 'Z');
  if (!Number.isFinite(localTime) || new Date(localTime).toISOString().slice(0, 19) !== value.slice(0, 19)) return null;
  const offset = value.match(/[+-](\d{2}):(\d{2})$/);
  if (offset && (Number(offset[1]) > 23 || Number(offset[2]) > 59)) return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return null;
  // Converting an offset near the year bounds can produce a signed six-digit UTC year.
  const utc = new Date(time).toISOString();
  return utc.length === 24 ? utc : null;
}
// Measure order clock skew against the feed that supplied the row. Later
// requests and report rendering must not extend the one-minute allowance.
export function latestOrderIssue(retrievedAt: number): number {
  if (!Number.isFinite(retrievedAt)) return invalid();
  return retrievedAt + 60_000;
}

/** Callers supply their validated, normalized source timestamps. */
export function analyticsCacheFreshness(retrievedAt: string | null, cacheExpires: string | null, evaluatedAt: number): 'fresh' | 'stale' | 'unknown' {
  if (retrievedAt === null || cacheExpires === null || Date.parse(retrievedAt) > evaluatedAt) return 'unknown';
  return Date.parse(cacheExpires) <= evaluatedAt ? 'stale' : 'fresh';
}

// RFC 9111 §4.2.3. Upstream Age and final-request transit both consume
// freshness. The body may finish later, but it does not restart the lifetime.
export function analyticsCacheExpiry(expiresAt: number | null, responseDate: number | null, completedAt: number, ageSeconds: number, maxAgeSeconds: number | null, timing: unknown): string | null {
  let requestedAt = completedAt, headersAt = completedAt;
  if (timing !== undefined) {
    if (!record(timing) || !integer(timing.requestedAt) || !integer(timing.receivedAt) ||
        timing.requestedAt > timing.receivedAt || timing.receivedAt > completedAt) return null;
    requestedAt = timing.requestedAt;
    headersAt = timing.receivedAt;
  }
  let until: number | null = null;
  if (maxAgeSeconds !== null) {
    if (responseDate === null || responseDate > headersAt + 60000) return null;
    until = Math.min(responseDate + maxAgeSeconds * 1000, requestedAt + (maxAgeSeconds - ageSeconds) * 1000);
  }
  if (expiresAt !== null) {
    const lifetime = expiresAt - (responseDate ?? headersAt);
    const adjusted = Math.min(expiresAt, requestedAt + lifetime - ageSeconds * 1000);
    until = until === null ? adjusted : Math.min(until, adjusted);
  }
  const normalized = until === null ? null : new Date(until).toISOString();
  return normalized?.length === 24 ? normalized : null;
}

function date(value: unknown): number {
  const parsed = overviewDate(value);
  return parsed ? Date.parse(parsed) : invalid();
}
function optionalDate(value: unknown): number | null { return value === undefined || value === null ? null : date(value); }
function rows(value: unknown, key: string): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length > 10000) return invalid();
  const seen = new Set<number | string>();
  return value.map(row => {
    if (!record(row)) return invalid();
    const id = row[key];
    if (key === 'id' ? typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) : !integer(id, key === 'queue_position' ? 0 : 1)) return invalid();
    const identity = typeof id === 'string' ? id.toLowerCase() : id as number;
    if (seen.has(identity)) return invalid();
    seen.add(identity);
    return row;
  });
}
function sum(values: Array<number | Money>, signed = false): Money {
  let total: Money = { units: 0n, scale: 0 };
  for (const raw of values) {
    const value = bounded(typeof raw === 'number' ? decimal(raw) : raw);
    if (!signed && value.units < 0n) return invalid();
    const scale = Math.max(total.scale, value.scale);
    total = { units: total.units * 10n ** BigInt(scale - total.scale) + value.units * 10n ** BigInt(scale - value.scale), scale };
  }
  return bounded(total);
}
export type OverviewSummary = { metrics: OverviewMetric[]; message: string; partial?: boolean };

// These projections are shared by overview cards and manually loaded tables.
// Free-text descriptions, identities, configuration and unknown fields never
// leave the provider response through these projections.
// Compare the local fraction separately from the normalized UTC second.
// Date.parse alone discards digits after milliseconds, so two distinct
// instants can appear equal. Retain the dashboard's millisecond display.
export function extractionSchedule(start: unknown, arrival: unknown, decay: unknown) {
  function instant(value: unknown) {
    if (typeof value !== 'string') return null;
    const utc = overviewDate(value);
    if (!utc) return null;
    const fraction = (/\.(\d+)/.exec(value)?.[1] ?? '').padEnd(9, '0');
    return { utc, order: utc.slice(0, 19) + fraction };
  }
  const first = instant(start), next = instant(arrival), last = instant(decay);
  if (!first || !next || !last || next.order < first.order || last.order < next.order) return null;
  return { start: first.utc, arrival: next.utc, decay: last.utc };
}

export function extractionRows(data: unknown) {
  return rows(data, 'structure_id').map(row => {
    if (!integer(row.moon_id, 1)) return invalid();
    const schedule = extractionSchedule(row.extraction_start_time, row.chunk_arrival_time, row.natural_decay_time);
    if (!schedule) return invalid();
    return { structure: row.structure_id as number, moon: row.moon_id, ...schedule };
  });
}
// The Unicode flag keeps valid supplementary pairs intact. Only isolated
// surrogate halves, directional controls and line-breaking controls are removed.
const displayControls = /[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069\ud800-\udfff]/gu;
export function isOverviewText(value: string) {
  return value.search(displayControls) === -1;
}

// Check the entire original, including any suffix outside the preview.
// Labels use code points, while the overview table below limits UTF-16 units.
export function displayTextPrefix(value: string, maximum: number) {
  if (!isOverviewText(value)) return null;
  if (value.length <= maximum) return { text: value, truncated: false };
  let end = 0;
  for (let count = 0; count < maximum && end < value.length; count++) {
    end += value.codePointAt(end)! > 0xffff ? 2 : 1;
  }
  return { text: value.slice(0, end), truncated: end < value.length };
}

export function boundedOverviewText(value: string, maximum = 256): string {
  const clean = value.normalize('NFC').replace(displayControls, ' ').trim();
  // A supplementary character starting in the last slot needs two UTF-16 units.
  const lastPoint = clean.codePointAt(maximum - 1);
  return clean.slice(0, lastPoint !== undefined && lastPoint > 0xffff ? maximum - 1 : maximum);
}
export function freelanceRows(data: unknown, maximum = 10000) {
  if (!record(data)) return invalid();
  const all = rows(data.freelance_jobs, 'id');
  if (all.length > maximum) return invalid();
  return all.map(row => {
    if (typeof row.name !== 'string' || row.name.length > 16384 || !row.name.trim() || typeof row.state !== 'string' || !['Unspecified', 'Active', 'Closed', 'Completed', 'Expired', 'Deleted'].includes(row.state) || !record(row.progress) || !integer(row.progress.current) || !integer(row.progress.desired)) return invalid();
    const lastModified = date(row.last_modified);
    if (row.reward !== undefined && (!record(row.reward) || !money(row.reward.initial) || !money(row.reward.remaining))) return invalid();
    const reward = row.reward as { initial: number; remaining: number } | undefined;
    const name = boundedOverviewText(row.name);
    if (!name) return invalid();
    return { id: (row.id as string).toLowerCase(), name, state: row.state, current: row.progress.current, desired: row.progress.desired, lastModified: new Date(lastModified).toISOString(), ...(reward ? { initialReward: numericISK(reward.initial), remainingReward: numericISK(reward.remaining) } : {}) };
  });
}

// The prepared schedules contain only sorted timestamps and accepted aggregates.
type PreparedSummary = OverviewSummary | ((asOf: number) => OverviewSummary);

function atOrBefore(sorted: number[], time: number): number {
  let left = 0, right = sorted.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (sorted[middle] <= time) left = middle + 1;
    else right = middle;
  }
  return left;
}
const ascending = (a: number, b: number) => a - b;

export function summarizeOverview(id: OverviewSectionId, data: unknown, now: number, personal = true): OverviewSummary {
  if (!Number.isFinite(now)) return invalid();
  const prepared = prepareOverviewSummary(id, data, personal, now);
  return typeof prepared === 'function' ? prepared(now) : prepared;
}

export function prepareOverviewSummary(id: OverviewSectionId, data: unknown, personal: boolean, retrievedAt: number): PreparedSummary {
  if (id === 'wallet') {
    if (!personal) {
      const divisions = rows(data, 'division').sort((a, b) => Number(a.division) - Number(b.division));
      if (divisions.length > 7) return invalid();
      for (const division of divisions) {
        if (Number(division.division) > 7 || !money(division.balance, -Number.MAX_SAFE_INTEGER / 100)) return invalid();
      }
      const balance = sum(divisions.map(row => row.balance as number), true);
      const complete = divisions.length === 7;
      const metrics = [count('Wallet divisions returned', divisions.length), ...divisions.map(row => isk(`Division ${row.division} balance`, row.balance as number))];
      if (divisions.length) metrics.push(isk(complete ? 'Balance across all seven divisions' : 'Balance of returned divisions', balance));
      return { metrics, partial: !complete, message: complete ? 'All seven wallet division balances were returned. This cash balance excludes assets and escrow and is not net worth or profit.' : 'Fewer than seven wallet divisions were returned. Missing divisions are unavailable, not zero; no whole-corporation balance is inferred.' };
    }
    if (!money(data, -Number.MAX_SAFE_INTEGER / 100)) return invalid();
    return { metrics: [isk('Wallet balance', data)], message: 'Available character wallet balance. Assets, escrow and corporation wallets are separate; this is not net worth or profit.' };
  }
  if (id === 'training') {
    const queue = rows(data, 'queue_position');
    const dates = queue.map(row => {
      if (!integer(row.skill_id, 1) || !integer(row.finished_level, 1) || row.finished_level > 5) return invalid();
      const start = optionalDate(row.start_date), finish = optionalDate(row.finish_date);
      if (start !== null && finish !== null && finish < start) return invalid();
      return finish;
    });
    const finishes = dates.filter((value): value is number => value !== null).sort(ascending);
    const total = dates.length, undated = total - finishes.length;
    return asOf => {
      const finished = atOrBefore(finishes, asOf);
      const metrics: OverviewMetric[] = [count('Queue entries returned', total), count('Finished by schedule', finished), count('Entries without an end time', undated)];
      if (finished < finishes.length) {
        metrics.push({ label: 'Next scheduled completion', value: new Date(finishes[finished]).toISOString(), unit: 'datetime' });
        if (!undated) metrics.push({ label: 'Last scheduled completion', value: new Date(finishes[finishes.length - 1]).toISOString(), unit: 'datetime' });
      }
      return { metrics, message: undated ? 'Some entries have no end time; training may be paused or unscheduled. No full queue horizon is inferred.' : 'Dates describe the returned training schedule, not confirmed skill completion. EVE may update skill state after the next game login.' };
    };
  }
  if (id === 'orders') {
    const all = rows(data, 'order_id'), latestIssue = latestOrderIssue(retrievedAt);
    const expiries: number[] = [];
    for (const row of all) {
      if (typeof row.is_corporation !== 'boolean') return invalid();
      if (personal && row.is_corporation) continue;
      if ((row.is_buy_order !== undefined && typeof row.is_buy_order !== 'boolean') || !money(row.price) || !integer(row.volume_remain) || !integer(row.volume_total) || row.volume_remain > row.volume_total || !integer(row.duration, 1) || row.duration > 365 || (row.escrow !== undefined && !money(row.escrow))) return invalid();
      const issued = date(row.issued);
      if (issued > latestIssue) return invalid();
      expiries.push(issued + row.duration * 86400000);
    }
    const selected = personal ? all.filter(row => !row.is_corporation) : all;
    // The character-order response has an optional boolean; ESI omits it when false.
    // https://developers.eveonline.com/blog/esi-and-optional-booleans
    const buys = selected.filter(row => row.is_buy_order === true), sells = selected.filter(row => row.is_buy_order !== true);
    expiries.sort(ascending);
    const metrics = [count('Personal buy orders', buys.length), count('Personal sell orders', sells.length), isk('Remaining sell asking value', sum(sells.map(row => notional(row.price as number, row.volume_remain as number)))), isk('Remaining buy bid value', sum(buys.map(row => notional(row.price as number, row.volume_remain as number))))];
    if (buys.every(row => row.escrow !== undefined)) metrics.push(isk('Buy-order escrow', sum(buys.map(row => Number(row.escrow)))));
    if (personal && selected.length !== all.length) metrics.push(count('Corporation orders excluded', all.length - selected.length));
    const message = 'Values use remaining quantity and quoted price; they are not proceeds, profit or guaranteed fills. Corporation orders are excluded.' + (buys.some(row => row.escrow === undefined) ? ' Escrow is unavailable because EVE omitted it for one or more buy orders.' : '');
    return asOf => {
      const pastExpiry = atOrBefore(expiries, asOf);
      return pastExpiry ? { metrics: [...metrics, count('Past stated expiry', pastExpiry)], message: message + ' Some returned orders are past their stated expiry; the feed may be delayed.' } : { metrics, message };
    };
  }
  if (id === 'industry') {
    const jobs = rows(data, 'job_id');
    const allowed = ['active', 'cancelled', 'delivered', 'paused', 'ready', 'reverted'];
    const starts: number[] = [], ends: number[] = [];
    let ready = 0, paused = 0;
    for (const job of jobs) {
      if (typeof job.status !== 'string' || !allowed.includes(job.status)) return invalid();
      const start = date(job.start_date), end = date(job.end_date);
      if (end < start) return invalid();
      if (job.status === 'active') { starts.push(start); ends.push(end); }
      if (job.status === 'ready') ready++;
      if (job.status === 'paused') paused++;
    }
    starts.sort(ascending); ends.sort(ascending);
    const total = jobs.length;
    return asOf => {
      const started = atOrBefore(starts, asOf), ended = atOrBefore(ends, asOf);
      return { metrics: [count('Jobs returned', total), count('Running by schedule', started - ended), count('Active before scheduled start', starts.length - started), count('Ready according to EVE', ready), count('Active past scheduled end', ended), count('Paused jobs', paused)], message: 'Completed jobs are not requested. Provider status and scheduled times are separate evidence. An active job before its scheduled start is not counted as running; an active job past its scheduled end may be awaiting an EVE update. Neither schedule nor status proves delivery or output ownership.' };
    };
  }
  if (id === 'contracts') {
    const contracts = rows(data, 'contract_id');
    const statuses = ['outstanding', 'in_progress', 'finished_issuer', 'finished_contractor', 'finished', 'cancelled', 'rejected', 'failed', 'deleted', 'reversed'];
    const expiries: number[] = [];
    let inProgress = 0;
    for (const contract of contracts) {
      if (typeof contract.status !== 'string' || !statuses.includes(contract.status)) return invalid();
      const expiry = date(contract.date_expired);
      if (contract.status === 'outstanding') expiries.push(expiry);
      if (contract.status === 'in_progress') inProgress++;
    }
    expiries.sort(ascending);
    const total = contracts.length;
    return asOf => {
      const past = atOrBefore(expiries, asOf);
      return { metrics: [count('Contracts in this page', total), count('Outstanding before expiry', expiries.length - past), count('Outstanding expiring within 24h', atOrBefore(expiries, asOf + 86400000) - past), count('Outstanding past stated expiry', past), count('In progress', inProgress)], message: 'Counts describe the selected contract feed and page, not ownership or profit. Offer expiration is not an accepted courier contract’s delivery deadline.' };
    };
  }
  if (id === 'projects') {
    if (!record(data)) return invalid();
    const projects = rows(data.projects, 'id');
    const states = ['Unspecified', 'Active', 'Closed', 'Completed', 'Expired', 'Deleted'];
    for (const project of projects) if (typeof project.state !== 'string' || !states.includes(project.state)) return invalid();
    return { metrics: [count('Projects in this batch', projects.length), count('Active projects in batch', projects.filter(row => row.state === 'Active').length)], message: 'One batch of active corporation projects is requested. Only project counts are shown here; objectives and contribution details are not requested. These counts are not a corporation-wide total.' };
  }
  if (id === 'extractions') {
    const all = extractionRows(data);
    const starts = all.map(row => Date.parse(row.start)).sort(ascending);
    const arrivals = all.map(row => Date.parse(row.arrival)).sort(ascending);
    const decays = all.map(row => Date.parse(row.decay)).sort(ascending);
    return asOf => {
      const started = atOrBefore(starts, asOf), arrived = atOrBefore(arrivals, asOf), decayed = atOrBefore(decays, asOf);
      const metrics: OverviewMetric[] = [count('Extractions in this page', starts.length), count('Starts still pending', starts.length - started), count('Arrivals still pending', started - arrived), count('Arrival passed before natural fracture', arrived - decayed), count('Natural fracture time passed', decayed)];
      if (arrived < arrivals.length) metrics.push({ label: 'Next scheduled chunk arrival (UTC)', value: new Date(arrivals[arrived]).toISOString(), unit: 'datetime' });
      return { metrics, message: 'Counts classify the returned extraction schedule at load time. Arrival means a chunk is scheduled to be available for fracturing; natural fracture is the automatic fracture time if it was not fractured earlier. Neither timestamp proves ore is available, mined or depleted, and no yield or value is inferred.' };
    };
  }
  if (id === 'freelance') {
    const all = freelanceRows(data, personal ? 10000 : 100);
    const metrics = [count(personal ? 'Participated jobs returned' : 'Freelance jobs in this batch', all.length), count('Active jobs returned', all.filter(row => row.state === 'Active').length), count('Completed jobs returned', all.filter(row => row.state === 'Completed').length), count('Closed or expired jobs returned', all.filter(row => row.state === 'Closed' || row.state === 'Expired').length)];
    const rewards = all.filter(row => row.initialReward !== undefined);
    metrics.push(count('Jobs with reported reward reserves', rewards.length));
    // Aggregate validated source amounts before rounding individual row displays.
    const reserves = (data as { freelance_jobs: Array<{ reward?: { remaining: number } }> }).freelance_jobs.flatMap(row => row.reward ? [row.reward.remaining] : []);
    if (rewards.length) metrics.push(isk('Remaining reserve for jobs reporting rewards', sum(reserves)));
    return { metrics, message: (personal ? 'Only jobs in which the selected character is actively participating are requested; this is not freelance history. ' : 'Only one corporation freelance-job batch is requested; this is not a corporation-wide total. ') + 'Progress belongs to each job, not the selected character, so different objectives are not added together. Reward reserves are job budgets, not earned, claimable or paid rewards or profit. Missing rewards are unavailable, not zero. Participation details and participant lists are not requested.' };
  }
  return invalid();
}
