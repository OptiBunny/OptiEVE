'use client';
import EveRefresh from './eve-refresh';
import { useEffect, useId, useRef, useState } from 'react';
import { ConnectionResponseError, type Character } from './lib/connection-client';
import { personalFreelanceRequest } from './lib/personal-freelance-client';
import type { PersonalFreelance, PersonalFreelanceJob, FreelanceFreshness } from './lib/personal-freelance-types';
import { CountBars } from './analytics-charts';
import { utcTime } from './operations-charts';

function jobName(row: PersonalFreelanceJob): string { return row.nameState === 'redacted' ? 'Name redacted' : row.name === '' ? 'Empty name' : row.name ?? 'Name unavailable'; }
function progress(current: number, desired: number): { label: string; width: number | null } {
  if (desired === 0) return { label: 'Ratio unknown: reported target is zero', width: null };
  const hundredths = BigInt(current) * 10000n / BigInt(desired);
  const label = current > 0 && hundredths === 0n ? '<0.01%' : current > desired && hundredths === 10000n ? '>100%' : `${hundredths / 100n}.${String(hundredths % 100n).padStart(2, '0')}%`;
  return { label, width: current === 0 ? 0 : Math.max(.75, Number(hundredths > 10000n ? 10000n : hundredths) / 100) };
}
function Freshness({ label, value }: { label: string; value: FreelanceFreshness }) {
  return <p>{label}: {value.state} · Fetched {utcTime(value.retrievedAt)}<br/>Cache expiry: {utcTime(value.cacheExpires)}<br/>Source last modified: {utcTime(value.lastModified)}</p>;
}
export function PersonalFreelanceResults({ result, selectJob, busy = false }: { result: PersonalFreelance; busy?: boolean; selectJob: (jobId: string) => void }) {
  const id = useId(), [query, setQuery] = useState(''), [state, setState] = useState('all'), [page, setPage] = useState(0);
  const summary = result.summary;
  if (summary === null) return <p className="overview-state">Freelance job counts, progress and reward reserves are unavailable. No empty list or zero amount is inferred.</p>;
  const term = query.trim(), lower = term.toLowerCase(), native = term.toLocaleLowerCase();
  const matching = result.jobs.filter(row => {
    if (state !== 'all' && row.state !== state) return false;
    if (!term) return true;
    const label = `${row.name ?? ''} ${row.jobId}`;
    return label.toLowerCase().includes(lower) || label.toLocaleLowerCase().includes(native);
  });
  const pages = Math.max(1, Math.ceil(matching.length / 100)), currentPage = Math.min(page, pages - 1), table = matching.slice(currentPage * 100, (currentPage + 1) * 100), bars = matching.slice(0, 20);
  const selected = result.jobs.find(row => row.jobId === result.selectedJobId), detail = result.participation;
  function selectState(value: string) { setQuery(''); setState(value); setPage(0); }
  return <>
    <article className="overview-card analytics-section"><h3>Full returned list</h3><dl className="overview-metrics"><div><dt>Jobs</dt><dd>{summary.jobs}</dd></div><div><dt>Reported reward reserves</dt><dd>{summary.withRewardReserve}</dd></div><div><dt>Reserves not reported</dt><dd>{summary.withoutRewardReserve}</dd></div><div><dt>Redacted names</dt><dd>{summary.redactedNames}</dd></div><div><dt>Truncated names</dt><dd>{summary.truncatedNames}</dd></div></dl>
      <CountBars title="Reported job states · full returned list" unit="jobs" rows={result.stateCounts.map(row => ({ label: row.state, value: row.jobs }))}/><div className="analytics-pagination">{result.stateCounts.map(row => <button className="small" key={row.state} onClick={() => selectState(row.state)}>{'Show ' + row.state + ' (' + row.jobs + ')'}</button>)}</div><p className="overview-hint">Reported states are preserved. State buttons clear the text filter. Counts above always describe the full accepted list, assessed at {utcTime(result.generatedAt)}.</p>
    </article>
    <article className="overview-card analytics-section"><h3>Inspect freelance participation jobs</h3><div className="overview-controls operations-filters"><div><label htmlFor={id + '-query'}>Job name or UUID</label><input id={id + '-query'} type="search" maxLength={256} value={query} onChange={event => { setQuery(event.target.value); setPage(0); }}/></div><div><label htmlFor={id + '-state'}>Reported job state</label><select id={id + '-state'} value={state} onChange={event => { setState(event.target.value); setPage(0); }}><option value="all">All reported states</option>{result.stateCounts.map(row => <option key={row.state} value={row.state}>{row.state} ({row.jobs})</option>)}</select></div><button className="small" onClick={() => selectState('all')}>Reset freelance filters</button></div>
      <p role="status">{matching.length} matching jobs of {summary.jobs} returned. Table shows {matching.length ? currentPage * 100 + 1 : 0}–{Math.min((currentPage + 1) * 100, matching.length)}. Latest reported updates appear first, then UUID.</p>
      <figure className="analytics-figure"><figcaption id={id + '-progress'}>Each job’s reported progress · first {bars.length} of {matching.length} matching jobs</figcaption><p className="overview-hint">Each bar compares only that job’s current value with its own desired value. Units can differ between jobs; they are never added. Percentages are truncated to two decimals. Positive ratios too small to see use a minimum marker; bars cap at 100% while exact counts and over-target ratios remain visible. A zero target has no known ratio. These observations do not establish completion or payment.</p>
        <div className="analytics-bars">{bars.map(row => { const value = progress(row.progress.current, row.progress.desired); return <div key={row.jobId} className="analytics-bar-row"><div className="analytics-bar-label">{jobName(row)}{row.nameTruncated && ' (truncated)'} · <code>{row.jobId}</code></div><div aria-hidden="true" style={{ height: '10px', background: '#223445', borderRadius: '3px', overflow: 'hidden' }}>{value.width !== null && <div data-progress-bar="true" style={{ width: value.width + '%', height: '100%', background: '#81cbe8' }}/>}</div><p>{row.progress.current} / {row.progress.desired} configured units · {value.label}{row.progress.current > row.progress.desired && ' · Above reported target'}</p></div>; })}</div>
      </figure>
      <div className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Filtered personal freelance jobs"><table className="workspace-table"><caption>Matching jobs · exact reported values; reserve amounts are job budgets, not your earnings</caption><thead><tr><th scope="col">Job</th><th scope="col">Reported state</th><th scope="col">Reported update (UTC)</th><th scope="col">Current</th><th scope="col">Desired</th><th scope="col">Initial reserve (ISK)</th><th scope="col">Remaining reserve (ISK)</th><th scope="col">Own participation</th></tr></thead><tbody>{table.map(row => <tr key={row.jobId}><th scope="row">{jobName(row)}{row.nameTruncated && <small> (truncated)</small>}<br/><code>{row.jobId}</code></th><td>{row.state}</td><td>{utcTime(row.updatedAt)}</td><td>{row.progress.current}</td><td>{row.progress.desired}</td><td>{row.rewardReserve?.initialISK ?? 'Not reported'}</td><td>{row.rewardReserve?.remainingISK ?? 'Not reported'}</td><td><button className="small" aria-label={'Load my participation for job ' + row.jobId} disabled={busy} onClick={() => selectJob(row.jobId)}>Load my participation</button></td></tr>)}</tbody></table></div>
      {!matching.length && <p>No returned jobs match these filters. Other jobs or past participation remain unknown.</p>}<div className="analytics-pagination"><button className="small" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous job rows</button><span>Table page {currentPage + 1} of {pages}</span><button className="small" disabled={currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}>Next job rows</button></div>
      <p className="overview-hint">Filters and table pages use this response only. Loading participation rechecks the returned list and then reads only the selected job’s own participation. It replaces this response and resets filters; a job that is no longer listed is not expanded. No public job details or other participants are read.</p>
    </article>
    <article className="overview-card analytics-section"><h3>Selected own participation</h3><p>{detail.message}</p>{result.selectedJobId !== null && <p>{selected ? jobName(selected) : 'Job not in the returned list'} · <code>{result.selectedJobId}</code></p>}
      {detail.data ? <><dl className="overview-metrics"><div><dt>Reported participation state</dt><dd>{detail.data.state}</dd></div><div><dt>Reported contribution</dt><dd>{detail.data.contributed}</dd></div><div><dt>Reported update (UTC)</dt><dd>{utcTime(detail.data.updatedAt)}</dd></div></dl><p className="overview-hint">Contribution is the reported signed value in this job’s configured units. It is not combined with job progress or reward reserves. List and participation caches are independent, so this is not an atomic snapshot or an earning rate.</p></> : <p>{detail.status === 'not_requested' ? 'Select a job explicitly to request your participation. No detail read runs automatically.' : 'Your contribution and participation state are unknown; no zero contribution is inferred.'}</p>}
      <Freshness label="Selected participation source" value={detail.freshness}/>
    </article>
  </>;
}

export default function PersonalFreelancePanel({ characters, openConnections, initialCharacterId }: { characters: Character[]; openConnections: () => void; initialCharacterId?: number }) {
  const id = useId(), [characterId, setCharacterId] = useState(() => initialCharacterId === undefined ? characters[0]?.characterId ?? 0 : characters.some(row => row.characterId === initialCharacterId) ? initialCharacterId : 0);
  const [response, setResult] = useState<{ value: PersonalFreelance } | null>(null), [pending, setPending] = useState<AbortController | null>(null), [error, setError] = useState(''), [signedOut, setSignedOut] = useState(false), [generation, setGeneration] = useState(0);
  const result = response?.value ?? null;
  const busy = pending !== null, reading = useRef(false);
  const request = useRef<AbortController | null>(null), accepted = useRef<typeof response>(null), mounted = useRef(true), currentGeneration = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; accepted.current = null; request.current?.abort(); }; }, []);
  function clear() { request.current?.abort(); request.current = null; accepted.current = null; setResult(null); setPending(null); setError(''); setSignedOut(false); setGeneration(++currentGeneration.current); }
  function cancel() {
    if (mounted.current && pending && pending === request.current && reading.current) clear();
  }
  async function load(jobId?: string, refresh = false) {
    if (!mounted.current || busy || currentGeneration.current !== generation || accepted.current !== response || !characters.some(row => row.characterId === characterId)) return;
    if (!refresh) clear();
    else accepted.current = null;
    const controller = new AbortController(); request.current = controller; reading.current = true; setPending(controller);
    try {
      const value = await personalFreelanceRequest({ characterId, ...(jobId === undefined ? {} : { jobId }) }, controller.signal);
      if (mounted.current && request.current === controller && !controller.signal.aborted) {
        // Even a reused response object must retire the previous row callbacks.
        const next = { value };
        accepted.current = next;
        setResult(next);
      }
    }
    catch (failure) { if (!mounted.current || request.current !== controller || controller.signal.aborted) return; if (refresh) clear(); setError((failure as Error).message); setSignedOut(failure instanceof ConnectionResponseError && failure.status === 401); }
    finally {
      if (mounted.current && request.current === controller) {
        // A suspended document can resume its last accepted list after cancellation.
        if (refresh && controller.signal.aborted) accepted.current = response;
        reading.current = false; setPending(null);
      }
    }
  }
  function selectJob(jobId: string) { if (result?.jobs.some(row => row.jobId === jobId)) void load(jobId); }
  if (!characters.length) return <section className="panel"><h2>Personal freelance</h2><p>Connect a character to read freelance participation.</p><button className="button secondary" onClick={openConnections}>Set up a connection</button></section>;
  return <section aria-labelledby={id + '-heading'}><div className="overview-heading"><div><p className="eyebrow">PERSONAL FREELANCE · READ ONLY</p><h2 id={id + '-heading'}>Personal freelance</h2></div><button className="small" onClick={openConnections}>Manage connections</button></div>
    <div className="overview-controls"><div><label htmlFor={id + '-character'}>Character</label><select id={id + '-character'} value={characterId} onChange={event => { clear(); setCharacterId(Number(event.target.value)); }}>{characterId === 0 && <option value={0}>Choose a connected character</option>}{characters.map(row => <option key={row.characterId} value={row.characterId}>{row.name}</option>)}</select></div><button className="button secondary" disabled={busy || !characters.some(row => row.characterId === characterId)} onClick={() => void load()}>{busy ? 'Loading freelance evidence…' : result ? 'Refresh freelance list' : 'Load freelance list'}</button>{busy && <button className="small" onClick={cancel}>Cancel</button>}</div>
    <p className="overview-hint">Each load reads this character’s freelance participation list. Only a job you select includes participation details. No job discovery, other participants or saved history are added. Progress units and reward reserves stay separate for each job.</p>
    <EveRefresh data={result} busy={busy} error={error}
      onRefresh={() => result ? load(result.selectedJobId ?? undefined, true) : undefined} cancel={() => request.current?.abort()}/>
    {error && <div className="alert" role="alert">{error}{signedOut && <p><a href="/signin-with-chatgpt?return_to=%2F" target="_top">Sign in with ChatGPT</a></p>}</div>}<p className="overview-state" role="status">{busy ? 'Reading the explicitly selected freelance evidence…' : result ? result.message : 'Choose a character, then load the freelance list.'}</p>
    {result && <><div className="overview-coverage"><strong>Returned participation list</strong><span>{result.summary === null ? 'Returned job count unavailable' : `${result.coverage.jobs} returned jobs`} · {result.status}</span></div><PersonalFreelanceResults key={generation} result={result} selectJob={selectJob} busy={busy}/>{result.status === 'needs_permission' && <button className="small" onClick={openConnections}>Review access</button>}
      <details className="overview-freshness"><summary>Coverage &amp; source freshness</summary><Freshness label="Job list source" value={result.listFreshness}/>{result.limitations.map((note, index) => <p key={index}>{note}</p>)}<p>Required saved read permission: <code>{result.scope}</code></p></details></>}
  </section>;
}
