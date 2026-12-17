import { EveError, listConnections, readCharacterData, readCorporationData } from './eve';
import { analyticsCacheExpiry, overviewDate, OverviewDataError, prepareOverviewSummary, type OverviewSummary } from './overview-summary';
import type { Overview, OverviewArgs, OverviewRefresh, OverviewSection, OverviewSectionId, OverviewView } from './overview-types';

type SectionSpec = { id: OverviewSectionId; title: string; dataset: string; scope: string; parameters?: Record<string, unknown> };
const personal: SectionSpec[] = [
  { id: 'wallet', title: 'Wallet', dataset: 'wallet_balance', scope: 'esi-wallet.read_character_wallet.v1' },
  { id: 'training', title: 'Training', dataset: 'skill_queue', scope: 'esi-skills.read_skillqueue.v1' },
  { id: 'orders', title: 'Market orders', dataset: 'orders', scope: 'esi-markets.read_character_orders.v1' },
  { id: 'industry', title: 'Industry', dataset: 'industry_jobs', scope: 'esi-industry.read_character_jobs.v1', parameters: { includeCompleted: false } },
  { id: 'contracts', title: 'Contracts', dataset: 'contracts', scope: 'esi-contracts.read_character_contracts.v1', parameters: { page: 1 } },
  { id: 'freelance', title: 'Freelance participation', dataset: 'freelance_jobs', scope: 'esi-characters.read_freelance_jobs.v1' },
];
const corporation: SectionSpec[] = [
  { id: 'wallet', title: 'Corporation wallets', dataset: 'wallet_balances', scope: 'esi-wallet.read_corporation_wallets.v1' },
  { id: 'contracts', title: 'Corporation contracts', dataset: 'contracts', scope: 'esi-contracts.read_corporation_contracts.v1', parameters: { page: 1 } },
  { id: 'industry', title: 'Corporation industry', dataset: 'industry_jobs', scope: 'esi-industry.read_corporation_jobs.v1', parameters: { page: 1, includeCompleted: false } },
  { id: 'projects', title: 'Corporation projects', dataset: 'projects', scope: 'esi-corporations.read_projects.v1', parameters: { limit: 100, state: 'Active' } },
  { id: 'extractions', title: 'Moon extraction schedule', dataset: 'mining_extractions', scope: 'esi-industry.read_corporation_mining.v1', parameters: { page: 1 } },
  { id: 'freelance', title: 'Corporation freelance jobs', dataset: 'freelance_jobs', scope: 'esi-corporations.read_freelance_jobs.v1', parameters: { limit: 100 } },
];
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const positiveId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
type ReadArgs = { characterId: number; dataset: string; parameters?: Record<string, unknown> };
type Connection = { characterId: number; corporationId: number; scopes: string[] };
type Dependencies = {
  connections: (user: string) => Promise<Connection[]>;
  character: (user: string, args: ReadArgs, signal?: AbortSignal, options?: { includeCacheTiming: boolean }) => Promise<unknown>;
  corporation: (user: string, args: ReadArgs, signal?: AbortSignal, options?: { includeCacheTiming: boolean }) => Promise<unknown>;
  now?: () => number;
};
export type OverviewOptions = { signal?: AbortSignal };

async function abortable<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted(); let cancel: () => void = () => {};
  const interrupted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
  });
  void interrupted.catch(() => {});
  try {
    const value = await Promise.race([work(), interrupted]);
    signal.throwIfAborted();
    return value;
  } finally { signal.removeEventListener('abort', cancel); }
}

function args(value: unknown): OverviewArgs | OverviewRefresh {
  if (!record(value) || !Object.hasOwn(value, 'characterId') || !positiveId(value.characterId) || !Object.hasOwn(value, 'view') || typeof value.view !== 'string' || !['personal', 'corporation'].includes(value.view)) {
    throw new EveError('Choose one connected character and a personal or corporation overview.');
  }
  const selection = { characterId: value.characterId, view: value.view as OverviewView };
  if (Object.keys(value).length === 2) return selection;
  const specs = selection.view === 'personal' ? personal : corporation;
  if (Object.keys(value).length !== 4 || !Object.hasOwn(value, 'binding') || !Object.hasOwn(value, 'due') ||
      typeof value.binding !== 'string' || !/^[a-f0-9]{64}$/.test(value.binding) ||
      !Array.isArray(value.due) || !value.due.length || value.due.length > specs.length ||
      new Set(value.due).size !== value.due.length || !value.due.every(id => specs.some(spec => spec.id === id)))
    throw new EveError('Choose valid sections of the loaded overview.');
  return { ...selection, binding: value.binding, due: [...value.due] };
}

// An opaque equality check for combining responses in this browser. Each
// request still independently authenticates the user and checks saved grants.
async function viewBinding(user: string, selected: OverviewArgs, connection?: Connection) {
  if (!connection || !positiveId(connection.corporationId) || !globalThis.crypto?.subtle) return null;
  const identity = ['overview:v1', user, selected.characterId, selected.view, connection.corporationId, [...connection.scopes].sort()];
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(identity)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}
function blank(spec: SectionSpec, status: OverviewSection['status'], message: string): OverviewSection {
  return { id: spec.id, title: spec.title, scope: spec.scope, status, message, metrics: [], coverage: 'unavailable', retrievedAt: null, cacheExpires: null, cacheControl: null, lastModified: null };
}
function headerDate(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 100) return null;
  const iso = overviewDate(value);
  if (iso) return iso.length === 24 ? iso : null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()) || date.toUTCString() !== value) return null;
  const stamp = date.toISOString();
  return stamp.length === 24 ? stamp : null;
}
function cacheDirectives(value: unknown) {
  if (value == null) return [];
  if (typeof value !== 'string' || value.length > 512) return null;
  // A quoted extension argument can contain commas and escaped quotes.
  const directives: string[] = [];
  let start = 0, quoted = false, escaped = false;
  for (let index = 0; index < value.length; index++) {
    const character = value[index];
    if (escaped) { escaped = false; continue; }
    if (quoted && character === '\\') { escaped = true; continue; }
    if (character === '"') { quoted = !quoted; continue; }
    if (character === ',' && !quoted) {
      directives.push(value.slice(start, index));
      start = index + 1;
    }
  }
  if (quoted) return null;
  directives.push(value.slice(start));
  return directives.map(item => item.trim().toLowerCase());
}
function cacheControl(directives: string[] | null): string | null {
  if (!directives) return null;
  // Only complete allowlisted directives reach the browser, never extension text.
  const safe = directives.filter(item => /^(?:public|private|no-cache|no-store|must-revalidate|immutable|(?:s-maxage|max-age|stale-while-revalidate|stale-if-error)=\d{1,10})$/.test(item));
  return safe.length ? safe.join(', ') : null;
}
function refreshTime(result: Record<string, unknown>, directives: string[] | null, expires: string | null, received: number) {
  if (!directives || directives.some(item => /^(?:no-cache|no-store)\b/.test(item))) return null;
  const seconds = (value: unknown) => typeof value === 'string' && /^\d{1,10}$/.test(value) && Number(value) <= 604800 ? Number(value) : null;
  const age = result.cacheAge == null ? 0 : seconds(result.cacheAge);
  const max = directives.filter(item => /^max-age\b/.test(item));
  const maxAge = max.length === 1 ? seconds(/^max-age=(\d+)$/.exec(max[0])?.[1]) : null;
  const date = headerDate(result.responseDate);
  if (age === null || (max.length && maxAge === null) || (result.responseDate != null && !date)) return null;
  const deadline = analyticsCacheExpiry(expires ? Date.parse(expires) : null, date ? Date.parse(date) : null,
    received, age, maxAge, result.cacheTiming);
  return deadline && Date.parse(deadline) > received ? deadline : null;
}
function coverage(value: unknown, spec: SectionSpec, view: OverviewView): { value: OverviewSection['coverage']; message: string } {
  const expected = spec.id === 'projects' || spec.id === 'freelance' && view === 'corporation' ? 'cursor' : spec.id === 'contracts' || spec.id === 'extractions' || spec.id === 'industry' && view === 'corporation' ? 'page' : 'none';
  if (!record(value) || value.kind !== expected) throw new OverviewDataError();
  if (value.kind === 'none') return { value: 'complete', message: 'One complete ESI response; provider retention and caching limits still apply.' };
  if (value.kind === 'page') {
    if (value.page !== 1 || value.pages !== null && value.pages !== undefined && !positiveId(value.pages) || value.nextPage !== null && value.nextPage !== undefined && (value.nextPage !== 2 || typeof value.pages === 'number' && value.pages < 2)) throw new OverviewDataError();
    if (value.page === 1 && value.pages === 1) return { value: 'complete', message: 'Page 1 of 1 returned; this is the provider’s available window, not lifetime history.' };
    if (positiveId(value.pages) && value.pages > 1) return { value: 'partial', message: `Only page 1 of ${value.pages} is included. Counts are not full totals.` };
    return { value: 'unknown', message: 'Only the first page is included. EVE did not provide a usable page count; completeness is unknown.' };
  }
  for (const key of ['after', 'before']) if (value[key] !== null && value[key] !== undefined && (typeof value[key] !== 'string' || !value[key].length || value[key].length > 512 || /[\x00-\x20\x7f]/.test(value[key]))) throw new OverviewDataError();
  return { value: 'unknown', message: 'Only the first cursor batch is included; full coverage is unknown even when no next cursor is supplied.' };
}

// Injection keeps all test fixtures synthetic and outside the application database.
export function createOverviewReader(dependencies: Dependencies) {
  return async function read(user: string, input: unknown, options: OverviewOptions = {}): Promise<Overview> {
    const selected = args(input), now = dependencies.now ?? Date.now;
    if (!user || typeof user !== 'string') throw new EveError('Sign in to this private connector first.', 401);
    const budget = 55000, deadline = now() + budget, timer = AbortSignal.timeout(budget);
    const signal = options.signal ? AbortSignal.any([options.signal, timer]) : timer;
    const expired = () => signal.aborted || now() >= deadline;
    const timeoutMessage = 'The overview request was cancelled or reached its time limit. Refresh to try again.';
    signal.throwIfAborted();
    const connected = async () => (await abortable(() => dependencies.connections(user), signal)).find(row => row.characterId === selected.characterId);
    const connection = await connected();
    signal.throwIfAborted();
    if (expired()) throw new EveError(timeoutMessage, 504);
    if (!connection) throw new EveError('Choose a character connected to this private connector.', 404);
    const changed = () => new EveError('Overview access changed. Reload the selected overview.', 409);
    const binding = await viewBinding(user, selected, connection);
    const refresh = 'due' in selected ? selected : null;
    const specs = (selected.view === 'personal' ? personal : corporation).filter(spec => !refresh || refresh.due.includes(spec.id));
    if (refresh && (binding !== refresh.binding || specs.some(spec => !connection.scopes.includes(spec.scope)))) throw changed();
    const sections: Array<OverviewSection | ((asOf: number) => OverviewSection)> = [];
    let blocked = '', corporationId: number | undefined, corporationChanged = false;
    // Sequential requests avoid refresh-lock contention, honor rate-limit stops,
    // and ensure that corporation changes are detected before another read starts.
    for (const spec of specs) {
      if (!connection.scopes.includes(spec.scope)) {
        sections.push(blank(spec, 'needs_permission', selected.view === 'corporation' ? 'Select this optional corporation permission and authorize the character again. Existing grants are not changed automatically.' : 'Authorize this character again with the required read permission.'));
        continue;
      }
      if (blocked || expired()) {
        sections.push(blank(spec, 'unavailable', blocked || timeoutMessage));
        continue;
      }
      const previousCorporationId = corporationId;
      try {
        const reader = selected.view === 'personal' ? dependencies.character : dependencies.corporation;
        const result = await abortable(() => reader(user, { characterId: selected.characterId, dataset: spec.dataset, ...(spec.parameters ? { parameters: spec.parameters } : {}) }, signal, { includeCacheTiming: true }), signal);
        if (expired()) throw new EveError(timeoutMessage, 504);
        if (!record(result) || result.characterId !== selected.characterId || result.dataset !== spec.dataset) throw new OverviewDataError();
        const retrievedAt = overviewDate(result.retrievedAt);
        if (!retrievedAt || retrievedAt.length !== 24) throw new OverviewDataError();
        if (selected.view === 'corporation') {
          if (!positiveId(result.corporationId)) throw new OverviewDataError();
          if ((binding && result.corporationId !== connection.corporationId) ||
              (corporationId !== undefined && corporationId !== result.corporationId)) {
            corporationChanged = true;
            blocked = 'The character’s corporation changed during this overview. Refresh to load one consistent corporation.';
            sections.push(blank(spec, 'unavailable', blocked));
            continue;
          }
          corporationId = result.corporationId;
        }
        const prepared = prepareOverviewSummary(spec.id, result.data, selected.view === 'personal', Date.parse(retrievedAt));
        const completeness = coverage(result.pagination, spec, selected.view);
        const directives = cacheDirectives(result.cacheControl), cacheExpires = headerDate(result.cacheExpires);
        const metadata = { retrievedAt, cacheExpires, cacheControl: cacheControl(directives), lastModified: headerDate(result.lastModified),
          ...(binding ? { refreshAt: refreshTime(result, directives, cacheExpires, Date.parse(retrievedAt)) } : {}) };
        if (expired()) throw new EveError(timeoutMessage, 504);
        const section = (summary: OverviewSummary): OverviewSection => {
          const coverage = summary.partial ? 'partial' : completeness.value;
          const note = summary.partial ? 'Coverage is limited to the divisions actually returned.' : completeness.message;
          return { id: spec.id, title: spec.title, scope: spec.scope, status: coverage === 'complete' ? 'ready' : 'partial', metrics: summary.metrics, message: summary.message + ' ' + note, coverage, ...metadata };
        };
        sections.push(typeof prepared === 'function' ? asOf => section(prepared(asOf)) : section(prepared));
      } catch (error) {
        if (expired()) {
          corporationId = previousCorporationId;
          blocked = timeoutMessage;
          sections.push(blank(spec, 'unavailable', blocked));
        } else if (error instanceof EveError && (error.status === 401 || error.status === 404 || error.status === 409)) {
          if (refresh) throw changed();
          blocked = 'The character connection changed or its authorization expired. Reload connection status and reconnect if needed.';
          sections.push(blank(spec, 'unavailable', blocked));
        } else if (error instanceof EveError && error.status === 429) {
          blocked = 'EVE is rate limiting requests. Wait before refreshing; later sections were not requested.';
          sections.push(blank(spec, 'unavailable', blocked));
        } else if (error instanceof EveError && error.status === 403) {
          sections.push(blank(spec, 'unavailable', selected.view === 'corporation' ? 'EVE denied this read. Check the granted permission and the character’s corporation role; no additional role is requested automatically.' : 'EVE denied this read. Check the character’s granted read permission.'));
        } else {
          sections.push(blank(spec, 'error', error instanceof OverviewDataError ? 'EVE returned data that could not be summarized safely. No total is shown.' : 'This EVE dataset could not be loaded. Refresh to try again; no total is assumed.'));
        }
      }
    }
    // Never label a mixed-corporation set as a single organization overview.
    if (corporationChanged) {
      if (refresh) throw changed();
      corporationId = undefined;
      for (let index = 0; index < sections.length; index++) sections[index] = blank(specs[index], 'unavailable', blocked);
    }
    // Bind only after rechecking the same owner, membership and permissions.
    // Retain a partial manual result on timeout without enabling later merges.
    let verified = false;
    if (binding && !corporationChanged && !expired()) {
      if (await viewBinding(user, selected, await connected()) !== binding) throw changed();
      verified = !expired();
    }
    if (refresh && !verified) throw new EveError(timeoutMessage, 504);
    if (refresh && selected.view === 'corporation') corporationId ??= connection.corporationId;
    // Accepted sections share the last observable server time. Hosted Workers
    // do not advance their clock while JavaScript prepares a section.
    const asOf = now(), generatedAt = new Date(asOf).toISOString();
    return {
      characterId: selected.characterId, view: selected.view,
      ...(verified && binding ? { binding } : {}),
      ...(corporationId === undefined ? {} : { corporationId }),
      generatedAt,
      coverage: (selected.view === 'personal' ? 'One selected connected character. Each section reports its own freshness and coverage; other characters and accounts are not included.' : 'The selected character’s current corporation, checked at each read. Corporation data is separate from personal holdings; each section reports its own coverage.') + ' Schedules use the server time observed when each section was assessed.',
      sections: sections.map(section => ({
        ...(typeof section === 'function' ? section(asOf) : section),
        ...(verified ? { assessedAt: generatedAt } : {}),
      })),
    };
  };
}

export const readOverview = createOverviewReader({ connections: listConnections, character: readCharacterData, corporation: readCorporationData });
