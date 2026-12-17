'use client';
import EveRefresh from './eve-refresh';
import { useId, useMemo, useState } from 'react';
import useAnalyticsRead from './use-analytics-read';
import { ConnectionResponseError, type Character } from './lib/connection-client';
import { contractsAnalyticsRequest } from './lib/contracts-analytics-client';
import type { ContractRecord, ContractsAnalytics, ContractStatus, ContractType } from './lib/contracts-analytics-types';
import { CountBars } from './analytics-charts';
import { RecordDonut, tableOffset, utcTime } from './operations-charts';

const statusLabels: Record<ContractStatus, string> = { outstanding: 'Outstanding', in_progress: 'In progress', finished_issuer: 'Finished for issuer', finished_contractor: 'Finished for contractor', finished: 'Finished', cancelled: 'Cancelled', rejected: 'Rejected', failed: 'Failed', deleted: 'Deleted', reversed: 'Reversed' };
const typeLabels: Record<ContractType, string> = { unknown: 'Unknown type', item_exchange: 'Item exchange', auction: 'Auction', courier: 'Courier', loan: 'Loan' };
// The contract client accepts only canonical UTC strings.
const utcDay = (value: string) => value.slice(0, 10);
export function expiryDays(contracts: ContractRecord[]) {
  const daily = new Map<string, number>();
  for (const row of contracts) if (row.status === 'outstanding') { const day = utcDay(row.offerExpiresAt); daily.set(day, (daily.get(day) ?? 0) + 1); }
  return [...daily].sort(([a], [b]) => a.localeCompare(b));
}
export function ContractExpiryChart({ daily, selectDate }: { daily: [string, number][]; selectDate: (date: string) => void }) {
  const id = useId(), shown = daily.slice(0, 30), maximum = Math.max(1, ...shown.map(([, count]) => count));
  const first = shown.length ? Date.parse(shown[0][0] + 'T00:00:00Z') : 0, last = shown.length ? Date.parse(shown[shown.length - 1][0] + 'T00:00:00Z') : 0, days = (last - first) / 86400000 + 1;
  const x = (date: string) => 60 + ((Date.parse(date + 'T00:00:00Z') - first) / 86400000 + .5) / days * 620, width = Math.max(1, Math.min(42, 620 / days * .7));
  const ticks = [...new Set([0, Math.floor(maximum / 2), maximum])];
  return <figure className="analytics-figure"><figcaption id={id}>Outstanding contract offer expirations</figcaption><p className="overview-hint">Earliest {shown.length} of {daily.length} returned UTC dates; {daily.length - shown.length} later dates omitted from this chart. All dates remain available in the table filter. Counts cover the full returned page, independent of local filters. Gaps are not filled with zero activity. An elapsed offer expiry does not establish contract failure, completion or a courier delivery deadline.</p>
    {shown.length ? <div className="operations-chart-scroll" tabIndex={0} role="region" aria-label="Outstanding contract offer expiry chart"><svg viewBox="0 0 720 240" role="img" aria-labelledby={id} className="job-end-chart"><desc>Outstanding contract counts at reported offer-expiry dates with real UTC calendar spacing. Exact values and date-selection buttons follow.</desc>{ticks.map(tick => <g key={tick}><line x1="60" x2="680" y1={190 - tick / maximum * 155} y2={190 - tick / maximum * 155} stroke="#334a5e"/><text x="49" y={194 - tick / maximum * 155} textAnchor="end" fill="#a8bfd1" fontSize="11">{tick}</text></g>)}{shown.map(([date, count]) => <rect key={date} x={x(date) - width / 2} y={190 - count / maximum * 155} width={width} height={count / maximum * 155} rx="2" fill="#81cbe8"><title>{`${date}: ${count} outstanding contracts`}</title></rect>)}<text x="60" y="218" fill="#a8bfd1" fontSize="11">{shown[0][0]}</text><text x="680" y="218" textAnchor="end" fill="#a8bfd1" fontSize="11">{shown[shown.length - 1][0]}</text><text x="60" y="19" fill="#a8bfd1" fontSize="11">Outstanding contracts</text></svg></div> : <p>No outstanding contracts returned in this page.</p>}
    <details><summary>Exact chart dates and counts</summary><div className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Outstanding contract offer expiry values"><table className="workspace-table"><caption>Earliest {shown.length} outstanding offer-expiry UTC dates in this page</caption><thead><tr><th scope="col">Offer-expiry date (UTC)</th><th scope="col">Outstanding contracts</th><th scope="col">Explore</th></tr></thead><tbody>{shown.map(([date, count]) => <tr key={date}><th scope="row">{date}</th><td>{count}</td><td><button className="small" aria-label={`Show outstanding contracts expiring on ${date}`} onClick={() => selectDate(date)}>Show contracts</button></td></tr>)}</tbody></table></div></details>
  </figure>;
}

type ContractRead = { result: ContractsAnalytics | null; retryPage?: number; error?: string; httpStatus?: number };

export default function ContractsAnalyticsPanel({ characters, openConnections, initialCharacterId, initialEntity = 'character' }: { characters: Character[]; openConnections: () => void; initialCharacterId?: number; initialEntity?: 'character' | 'corporation' }) {
  const [characterId, setCharacterId] = useState(initialCharacterId === undefined ? characters[0]?.characterId ?? 0 : characters.some(character => character.characterId === initialCharacterId) ? initialCharacterId : 0), [entity, setEntity] = useState<'character' | 'corporation'>(initialEntity);
  const active = useAnalyticsRead<ContractRead>();
  const { result: read, busy } = active;
  const result = read?.result, error = read?.error ?? '', signedOut = read?.httpStatus === 401;
  const reviewAccess = result?.status === 'needs_permission' || result?.recovery === 'review_access' || [403, 404, 409].includes(read?.httpStatus ?? 0);
  const retryPage = result?.recovery === 'retry' ? result.coverage.page : read?.retryPage;
  const [query, setQuery] = useState(''), [status, setStatus] = useState('all'), [type, setType] = useState('all'), [date, setDate] = useState(''), [requestedOffset, setOffset] = useState(0);
  function resetFilters() { setQuery(''); setStatus('all'); setType('all'); setDate(''); setOffset(0); }
  function clear() { active.clear(); resetFilters(); }
  function sameSelection(page: number, refresh = false) {
    if (read) return load(page, refresh);
  }
  async function load(page = 1, refresh = false) {
    if (!characters.some(character => character.characterId === characterId)) return;
    const controller = active.begin(refresh, clear);
    if (!controller) return;
    try {
      const value = await contractsAnalyticsRequest({ characterId, entity, page }, controller.signal);
      if (!active.owns(controller)) return;
      if (refresh && (!value.summary || value.corporationId !== result?.corporationId)) resetFilters();
      active.publish(controller, { result: value });
    } catch (failure) {
      if (!active.owns(controller)) return;
      if (refresh) resetFilters();
      const httpStatus = failure instanceof ConnectionResponseError ? failure.status : 0;
      const retry = !httpStatus || httpStatus === 408 || httpStatus === 429 || httpStatus >= 500;
      active.publish(controller, { result: null, error: (failure as Error).message, httpStatus, ...(retry && { retryPage: page }) });
    } finally { active.finish(controller); }
  }
  function selectDate(value: string) { resetFilters(); if (value) setStatus('outstanding'); setDate(value); }
  const records = result?.contracts;
  const dates = useMemo(() => expiryDays(records ?? []), [records]);
  if (!characters.length) return <section className="panel"><h2>Contracts</h2><p>Connect a character to explore available contract status and offer-expiry evidence.</p><button className="button secondary" onClick={openConnections}>Set up a connection</button></section>;
  const search = query.trim();
  const matching = (records ?? []).filter(row => (status === 'all' || row.status === status) && (type === 'all' || row.type === type) && (!date || row.status === 'outstanding' && utcDay(row.offerExpiresAt) === date) && (!search || String(row.contractId).includes(search)));
  const offset = tableOffset(requestedOffset, matching.length);
  const shown = matching.slice(offset, offset + 100);
  return <section aria-labelledby="contracts-heading"><div className="overview-heading"><div><p className="eyebrow">CONTRACT EVIDENCE · READ ONLY</p><h2 id="contracts-heading">Contracts</h2></div><button className="small" onClick={openConnections}>Manage connections</button></div>
    <div className="overview-controls"><div><label htmlFor="contracts-character">Character</label><select id="contracts-character" value={characterId} onChange={event => { clear(); setCharacterId(Number(event.target.value)); }}>{!characterId && <option value={0}>Choose a connected character</option>}{characters.map(character => <option key={character.characterId} value={character.characterId}>{character.name}</option>)}</select></div><div><label htmlFor="contracts-entity">Available contract feed</label><select id="contracts-entity" value={entity} onChange={event => { clear(); setEntity(event.target.value as 'character' | 'corporation'); }}><option value="character">Available to selected character</option><option value="corporation">Available to character’s corporation</option></select></div><button className="button secondary" disabled={busy || !characterId} onClick={() => void load()}>{busy ? 'Loading contracts…' : result || (retryPage && retryPage > 1) ? 'Refresh first contract page' : 'Load contracts'}</button>
      {retryPage !== undefined && retryPage > 1 && <button className="small" disabled={busy} onClick={() => void sameSelection(retryPage)}>{`Retry contract page ${retryPage}`}</button>}
      {reviewAccess && <button className="small" onClick={openConnections}>Review access</button>}
      {busy && <button className="small" onClick={() => active.cancelPending(clear)}>Cancel</button>}</div>
    <p className="overview-hint">One returned page, replaced on each load. Inclusion does not establish personal ownership, a payment or profit. No account history is saved. Offer expiration is separate from an accepted courier contract’s delivery deadline.</p>
    <EveRefresh data={result} busy={busy} error={error}
      onRefresh={() => result?.summary ? sameSelection(result.coverage.page, true) : undefined} cancel={active.cancel}/>
    {error && <div className="alert" role="alert">{error}{signedOut && <p><a href="/signin-with-chatgpt?return_to=%2F" target="_top">Sign in with ChatGPT</a></p>}</div>}<p className="overview-state" role="status">{busy ? 'Reading the selected contract page…' : result ? result.message : 'Choose a contract feed, then load contracts.'}</p>
    {result && <><div className="overview-coverage"><strong>{result.entity === 'corporation' ? `Corporation ${result.corporationId ?? 'unavailable'}` : 'Available character contracts'}</strong><span>Page {result.coverage.page} of {result.coverage.pages ?? 'unknown'} · {result.summary === null ? 'Unknown returned contract count' : `${result.coverage.rows} returned contracts`}</span><span>{result.coverage.kind.replaceAll('_', ' ')}</span></div>
      {result.summary ? <><article className="overview-card analytics-section"><h3>Returned contract page</h3><dl className="overview-metrics"><div><dt>Contracts</dt><dd>{result.summary.contracts}</dd></div><div><dt>Reported outstanding</dt><dd>{result.summary.outstanding}</dd></div><div><dt>Reported in progress</dt><dd>{result.summary.inProgress}</dd></div><div><dt>Outstanding past offer expiry</dt><dd>{result.summary.outstandingPastExpiry}</dd></div><div><dt>Outstanding offer expiry within 24 hours</dt><dd>{result.summary.outstandingDueWithin24h}</dd></div></dl><p className="overview-hint">Expiry counts assessed at {utcTime(result.generatedAt)}. Provider status remains separate from elapsed time; no delivery, failure or completion is inferred.</p></article>
      <div className="overview-cards"><article className="overview-card"><h3>Reported contract status</h3><RecordDonut title="Contracts by reported status" unit="contracts" rows={result.statusCounts.map(row => ({ label: statusLabels[row.status], count: row.count }))}/></article><article className="overview-card"><h3>Contract types</h3><CountBars title="Contracts by reported type" unit="contracts" rows={result.typeCounts.map(row => ({ label: typeLabels[row.type], value: row.count }))}/></article></div>
      <article className="overview-card analytics-section"><ContractExpiryChart daily={dates} selectDate={selectDate}/></article>
      <article className="overview-card analytics-section"><h3>Contract details</h3><p className="overview-hint">Filters affect this table only; charts and summary counts retain the full returned page. Choosing an offer date selects outstanding contracts and resets other filters. Changing status clears the offer-date selection. Accepted time and days to complete are reported fields, not a calculated delivery deadline.</p><div className="overview-controls operations-filters"><div><label htmlFor="contracts-query">Find contract ID</label><input id="contracts-query" type="search" maxLength={32} value={query} onChange={event => { setQuery(event.target.value); setOffset(0); }} placeholder="All or part of the numeric ID"/></div><div><label htmlFor="contracts-status">Reported status</label><select id="contracts-status" value={status} onChange={event => { setStatus(event.target.value); setDate(''); setOffset(0); }}><option value="all">All reported statuses</option>{result.statusCounts.map(row => <option key={row.status} value={row.status}>{statusLabels[row.status]} ({row.count})</option>)}</select></div><div><label htmlFor="contracts-type">Contract type</label><select id="contracts-type" value={type} onChange={event => { setType(event.target.value); setOffset(0); }}><option value="all">All reported types</option>{result.typeCounts.map(row => <option key={row.type} value={row.type}>{typeLabels[row.type]} ({row.count})</option>)}</select></div><div><label htmlFor="contracts-date">Outstanding offer-expiry date (UTC)</label><select id="contracts-date" value={date} onChange={event => selectDate(event.target.value)}><option value="">All returned offer dates</option>{date && !dates.some(([day]) => day === date) && <option value={date}>{date} · no current matches</option>}{dates.map(([day, count]) => <option key={day} value={day}>{day} ({count})</option>)}</select></div><button className="small" onClick={resetFilters}>Reset contract filters</button></div>
      <p role="status">{matching.length} matching contracts of {result.contracts.length} returned. Showing {matching.length ? offset + 1 : 0}–{offset + shown.length}.</p><div className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Filtered contract details"><table className="workspace-table"><caption>Matching contracts {matching.length ? offset + 1 : 0}–{offset + shown.length} of {matching.length}</caption><thead><tr><th scope="col">Contract ID</th><th scope="col">Type</th><th scope="col">Reported status</th><th scope="col">Issued (UTC)</th><th scope="col">Offer expiry (UTC)</th><th scope="col">Accepted (UTC)</th><th scope="col">Reported days to complete</th></tr></thead><tbody>{shown.map(row => <tr key={row.contractId}><th scope="row">{row.contractId}</th><td>{typeLabels[row.type]}</td><td>{statusLabels[row.status]}</td><td>{utcTime(row.issuedAt)}</td><td>{utcTime(row.offerExpiresAt)}</td><td>{utcTime(row.acceptedAt)}</td><td>{row.daysToComplete === null ? 'Not reported' : row.daysToComplete.toLocaleString()}</td></tr>)}</tbody></table></div>
      {!matching.length && <p>No returned contracts match these filters. Contracts outside this page remain unknown.</p>}<div className="analytics-pagination"><button className="small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 100))}>Previous 100 contracts</button><button className="small" disabled={offset + 100 >= matching.length} onClick={() => setOffset(offset + 100)}>Next 100 contracts</button></div></article>
      </> : <p className="overview-state">Contracts are unavailable for this selection. No contract counts or schedules are inferred.</p>}
      <div className="analytics-pagination">{result.summary && result.coverage.previousPage !== null && <button className="small" disabled={busy} onClick={() => void sameSelection(result.coverage.previousPage!)}>Load previous contract page</button>}{result.coverage.nextPage !== null && <button className="small" disabled={busy} onClick={() => void sameSelection(result.coverage.nextPage!)}>Load next contract page</button>}{result.coverage.pageLimitReached && <p>The application page limit is reached; more contracts may be outside this view.</p>}</div>
      <details className="overview-freshness"><summary>Coverage &amp; source freshness</summary><p>Source: {result.freshness.state} · Fetched {utcTime(result.freshness.retrievedAt)}<br/>Cache expiry: {utcTime(result.freshness.cacheExpires)}<br/>Last modified: {utcTime(result.freshness.lastModified)}</p>{result.limitations.map((note, index) => <p key={index}>{note}</p>)}<p>Required read permission: <code>{result.scope}</code></p></details>
    </>}
  </section>;
}
