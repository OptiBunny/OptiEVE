import type { Overview, OverviewArgs, OverviewMetric, OverviewRefresh, OverviewSection, OverviewSectionId } from './overview-types';
import { ConnectionResponseError, readWorkspacePayload } from './connection-client';

const sectionIds = ['wallet', 'training', 'orders', 'industry', 'contracts', 'projects', 'extractions', 'freelance'];
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.length <= 2048;
function date(value: unknown): value is string {
  if (typeof value !== 'string' || (value.length !== 20 && value.length !== 24)) return false;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return false;
  const canonical = new Date(time).toISOString();
  return canonical.length === 24 && (value === canonical || value === canonical.replace('.000Z', 'Z'));
}
const nullableDate = (value: unknown): boolean => value === null || date(value);
const identifier = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
function metric(value: unknown): value is OverviewMetric {
  return record(value) && text(value.label) && (text(value.value) || typeof value.value === 'number' && Number.isFinite(value.value)) &&
    (value.unit === undefined || typeof value.unit === 'string' && ['ISK', 'count', 'datetime'].includes(value.unit)) &&
    (value.unit !== 'datetime' || date(value.value)) &&
    (value.unit !== 'count' || typeof value.value === 'number' && Number.isSafeInteger(value.value) && value.value >= 0) &&
    (value.unit !== 'ISK' || typeof value.value === 'number');
}
function section(value: unknown): value is OverviewSection {
  return record(value) && typeof value.id === 'string' && sectionIds.includes(value.id) && text(value.title) && text(value.message) && text(value.scope) &&
    typeof value.status === 'string' && ['ready', 'partial', 'needs_permission', 'unavailable', 'error'].includes(value.status) &&
    typeof value.coverage === 'string' && ['complete', 'partial', 'unknown', 'unavailable'].includes(value.coverage) &&
    Array.isArray(value.metrics) && value.metrics.length <= 12 && value.metrics.every(metric) &&
    (value.assessedAt === undefined || date(value.assessedAt)) &&
    (value.refreshAt === undefined || value.refreshAt === null || (date(value.refreshAt) &&
      date(value.retrievedAt) && Date.parse(value.refreshAt) > Date.parse(value.retrievedAt) &&
      (value.cacheExpires === null || date(value.cacheExpires) && Date.parse(value.refreshAt) <= Date.parse(value.cacheExpires)))) &&
    nullableDate(value.retrievedAt) && nullableDate(value.cacheExpires) && nullableDate(value.lastModified) &&
    (value.cacheControl === null || text(value.cacheControl));
}
function validate(value: unknown, args: OverviewArgs, due?: OverviewSectionId[]): Overview {
  if (!record(value) || value.view !== args.view || value.characterId !== args.characterId ||
      (value.binding !== undefined && (typeof value.binding !== 'string' || !/^[a-f0-9]{64}$/.test(value.binding))) ||
      (value.corporationId !== undefined && !identifier(value.corporationId)) || !date(value.generatedAt) || !text(value.coverage) ||
      !Array.isArray(value.sections) || value.sections.length !== (due?.length ?? 6) || !value.sections.every(section) ||
      new Set(value.sections.map(item => item.id)).size !== value.sections.length ||
      (due && value.sections.some(item => !due.includes(item.id))) ||
      value.sections.some(item => !(args.view === 'personal' ? ['wallet', 'training', 'orders', 'industry', 'contracts', 'freelance'] : ['wallet', 'industry', 'contracts', 'projects', 'extractions', 'freelance']).includes(item.id))) {
    throw new ConnectionResponseError('The overview returned an incomplete response. Please try again.');
  }
  return value as Overview;
}

export function overviewResponse(value: unknown, args: OverviewArgs): Overview {
  return validate(value, args);
}

export async function overviewRequest(args: OverviewArgs, signal: AbortSignal, previous?: Overview): Promise<Overview> {
  const selection = { characterId: args.characterId, view: args.view };
  if (!previous) return overviewResponse(await readWorkspacePayload('overview', selection, signal), selection);

  const accepted = overviewResponse(previous, selection);
  const mismatch = () => new ConnectionResponseError('The loaded overview changed. Reload the selected overview.');
  if (!accepted.binding) throw mismatch();
  const now = Date.now();
  const due = accepted.sections.filter(row => {
    const deadline = row.refreshAt === undefined ? row.cacheExpires : row.refreshAt;
    return (row.status === 'ready' || row.status === 'partial') && deadline && Date.parse(deadline) <= now;
  }).map(row => row.id);
  if (!due.length) return accepted;

  // Only selection, section IDs and the opaque binding cross the wire.
  const request: OverviewRefresh = { ...selection, binding: accepted.binding, due };
  const update = validate(await readWorkspacePayload('overview', request, signal), selection, due);
  if (update.binding !== accepted.binding || update.corporationId !== accepted.corporationId ||
      Date.parse(update.generatedAt) < Date.parse(accepted.generatedAt)) throw mismatch();
  const sections = accepted.sections.map(old => {
    const next = update.sections.find(row => row.id === old.id);
    if (!next) return old;
    if (next.scope !== old.scope || (next.assessedAt !== undefined && next.assessedAt !== update.generatedAt) ||
        (next.status !== 'ready' && next.status !== 'partial' && (next.cacheExpires !== null || next.metrics.length))) throw mismatch();
    return next;
  });
  return { ...update, sections };
}

const countFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const currencyFormat = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const utcFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

export function formatMetric(metric: OverviewMetric): string {
  if (metric.unit === 'datetime') return utcFormat.format(new Date(String(metric.value))) + ' UTC';
  if (typeof metric.value === 'number') return (metric.unit === 'ISK' ? currencyFormat : countFormat).format(metric.value);
  return metric.value;
}
