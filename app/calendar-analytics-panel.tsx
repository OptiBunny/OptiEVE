'use client';
import EveRefresh from './eve-refresh';
import { useId, useState } from 'react';
import useAnalyticsRead from './use-analytics-read';
import { ConnectionResponseError, type Character } from './lib/connection-client';
import { calendarAnalyticsRequest } from './lib/calendar-analytics-client';
import type { CalendarAnalytics, CalendarEvent, CalendarEventResponse, CalendarSchedule } from './lib/calendar-analytics-types';
import { CountBars } from './analytics-charts';
import { utcTime } from './operations-charts';

const dayMs = 86400000;
const responses: Record<CalendarEventResponse | 'missing', string> = { accepted: 'Accepted', declined: 'Declined', tentative: 'Tentative', not_responded: 'Not responded', missing: 'Response not reported' };
const windows = { elapsed: 'At or before load time', next24h: 'Next 24 hours', days2to7: 'After 24 hours through 7 days', days8to30: 'After 7 days through 30 days', later: 'After 30 days', missing: 'Date not reported' };
type Window = keyof typeof windows;
type WindowFilter = Window | 'all' | 'next30d';
function bucket(row: CalendarEvent, at: number): Window {
  if (row.date === null) return 'missing';
  const offset = Date.parse(row.date) - at;
  return offset <= 0 ? 'elapsed' : offset <= dayMs ? 'next24h' : offset <= 7 * dayMs ? 'days2to7' : offset <= 30 * dayMs ? 'days8to30' : 'later';
}
export function CalendarDateChart({ schedule, selectDate }: { schedule: CalendarSchedule; selectDate: (date: string) => void }) {
  const id = useId(), rows = schedule.daily, max = Math.max(1, ...rows.map(row => row.events));
  const first = rows.length ? Date.parse(rows[0].date + 'T00:00:00Z') : 0, last = rows.length ? Date.parse(rows[rows.length - 1].date + 'T00:00:00Z') : 0, span = (last - first) / dayMs + 1;
  const x = (date: string) => 60 + ((Date.parse(date + 'T00:00:00Z') - first) / dayMs + .5) / span * 620, width = Math.min(40, 620 / span * .7);
  const ticks = [...new Set([0, Math.ceil(max / 2), max])], count = rows.reduce((sum, row) => sum + row.events, 0);
  return <figure className="analytics-figure"><figcaption id={id}>Reported event dates · next 30 days</figcaption>
    <p className="overview-hint">{count} returned event summaries across {rows.length} UTC dates, after {utcTime(schedule.asOf)} through {utcTime(new Date(Date.parse(schedule.asOf) + 30 * dayMs).toISOString())}. First and last days can be partial. {schedule.pastOrNowEvents} at or before load, {schedule.laterEvents} later and {schedule.missingDateEvents} without dates are outside this chart. Gaps are not filled with assumed zero events. Full-batch counts stay independent of filters.</p>
    {rows.length ? <div className="operations-chart-scroll" tabIndex={0} role="region" aria-label="Calendar event date chart"><svg viewBox="0 0 720 240" role="img" aria-labelledby={id} className="job-end-chart"><desc>Reported future event dates with real UTC calendar spacing. Exact counts and date selection follow in the table. Dates do not prove attendance or completion.</desc>
      {ticks.map(tick => <g key={tick}><line x1="60" x2="680" y1={190 - tick / max * 155} y2={190 - tick / max * 155} stroke="#334a5e"/><text x="49" y={194 - tick / max * 155} textAnchor="end" fill="#a8bfd1" fontSize="11">{tick}</text></g>)}
      {rows.map(row => <rect key={row.date} x={x(row.date) - width / 2} y={190 - row.events / max * 155} width={width} height={row.events / max * 155} rx="2" fill="#81cbe8"><title>{row.date + ': ' + row.events + ' reported events'}</title></rect>)}
      <text x="60" y="218" fill="#a8bfd1" fontSize="11">{rows[0].date}</text><text x="680" y="218" textAnchor="end" fill="#a8bfd1" fontSize="11">{rows[rows.length - 1].date}</text><text x="60" y="19" fill="#a8bfd1" fontSize="11">Returned event summaries</text>
    </svg></div> : <p>No reported event dates fall in this rolling window. Other dates and missing dates remain separate.</p>}
    <details><summary>Exact chart dates and local date selection</summary><div className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Calendar event date counts"><table className="workspace-table"><caption>Full batch · future reported event dates within 30 days</caption><thead><tr><th scope="col">Date (UTC)</th><th scope="col">Event summaries</th><th scope="col">Inspect</th></tr></thead><tbody>{rows.map(row => <tr key={row.date}><th scope="row">{row.date}</th><td>{row.events}</td><td><button className="small" aria-label={'Show events on ' + row.date + ' within the next 30 days'} onClick={() => selectDate(row.date)}>Show this date</button></td></tr>)}</tbody></table></div></details>
  </figure>;
}
export default function CalendarAnalyticsPanel({ characters, openConnections }: { characters: Character[]; openConnections: () => void }) {
  const id = useId(), [characterId, setCharacterId] = useState(characters[0]?.characterId ?? 0);
  const read = useAnalyticsRead<CalendarAnalytics>();
  const { result, busy } = read;
  const [error, setError] = useState(''), [signedOut, setSignedOut] = useState(false);
  const [query, setQuery] = useState(''), [response, setResponse] = useState('all'), [window, setWindow] = useState<WindowFilter>('all'), [date, setDate] = useState('');
  function resetFilters() { setQuery(''); setResponse('all'); setWindow('all'); setDate(''); }
  function clear() { read.clear(); setError(''); setSignedOut(false); resetFilters(); }
  async function load(fromEvent?: number, refresh = false) {
    const controller = read.begin(refresh, clear);
    if (!controller) return;
    try { const value = await calendarAnalyticsRequest({ characterId, ...(fromEvent === undefined ? {} : { fromEvent }) }, controller.signal); read.publish(controller, value); }
    catch (failure) { if (!read.owns(controller)) return; if (refresh) clear(); setError((failure as Error).message); setSignedOut(failure instanceof ConnectionResponseError && failure.status === 401); }
    finally { read.finish(controller); }
  }
  function selectChartDate(value: string) { resetFilters(); setWindow('next30d'); setDate(value); }
  function selectResponse(value: string) { resetFilters(); setResponse(value); }
  if (!characters.length) return <section className="panel"><h2>Calendar</h2><p>Connect a character to read a calendar-summary batch.</p><button className="button secondary" onClick={openConnections}>Set up a connection</button></section>;
  const at = result ? Date.parse(result.generatedAt) : 0;
  const term = query.trim().toLowerCase(), localTerm = query.trim().toLocaleLowerCase();
  const inWindow = (result?.events ?? []).filter(row => {
    if (window === 'all') return true;
    const group = bucket(row, at);
    return window === 'next30d' ? ['next24h', 'days2to7', 'days8to30'].includes(group) : group === window;
  });
  const matching = inWindow.filter(row => {
    if ((response !== 'all' && (row.response ?? 'missing') !== response) || (date && row.date?.slice(0, 10) !== date)) return false;
    if (!term) return true;
    const titleAndId = `${row.title ?? ''} ${row.eventId ?? ''}`;
    return titleAndId.toLowerCase().includes(term) || titleAndId.toLocaleLowerCase().includes(localTerm);
  });
  const dates = [...new Set(inWindow.flatMap(row => row.date === null ? [] : [row.date.slice(0, 10)]))].sort();
  const schedule = result?.schedule;
  return <section aria-labelledby={id + '-heading'}><div className="overview-heading"><div><p className="eyebrow">CALENDAR SUMMARIES · READ ONLY</p><h2 id={id + '-heading'}>Calendar</h2></div><button className="small" onClick={openConnections}>Manage connections</button></div>
    <div className="overview-controls"><div><label htmlFor={id + '-character'}>Character</label><select id={id + '-character'} value={characterId} onChange={event => { clear(); setCharacterId(Number(event.target.value)); }}>{characters.map(character => <option key={character.characterId} value={character.characterId}>{character.name}</option>)}</select></div><button className="button secondary" disabled={busy} onClick={() => void load()}>{busy ? 'Loading calendar…' : result ? 'Refresh initial calendar batch' : 'Load calendar'}</button>{busy && <button className="small" onClick={() => read.cancelPending(clear)}>Cancel</button>}</div>
    <p className="overview-hint">One batch of up to 50 summaries, replaced on every load. No event details, attendees or response changes are requested. Nothing is saved and no next batch is fetched automatically. Empty or short results do not establish complete calendar history or every future event.</p>
    <EveRefresh data={result} busy={busy} error={error}
      onRefresh={() => result ? load(result.coverage.fromEvent ?? undefined, true) : undefined} cancel={read.cancel}/>
    {error && <div className="alert" role="alert">{error}{signedOut && <p><a href="/signin-with-chatgpt?return_to=%2F" target="_top">Sign in with ChatGPT</a></p>}</div>}<p className="overview-state" role="status">{busy ? 'Reading the selected calendar batch…' : result ? result.message : 'Choose a character, then load calendar summaries.'}</p>
    {result && <><div className="overview-coverage"><strong>{result.coverage.fromEvent === null ? 'Initial chronological batch' : `Batch after event ${result.coverage.fromEvent}`}</strong><span>{result.summary === null ? 'Returned summary count unavailable' : `${result.coverage.events} returned summaries`} · {result.coverage.kind.replaceAll('_', ' ')}</span></div>
      {result.summary && schedule ? <><article className="overview-card analytics-section"><h3>Full returned batch</h3><dl className="overview-metrics"><div><dt>Event summaries</dt><dd>{result.summary.events}</dd></div><div><dt>Reported dates</dt><dd>{result.summary.datedEvents}</dd></div><div><dt>Missing event IDs</dt><dd>{result.summary.missingEventIds}</dd></div><div><dt>Missing titles</dt><dd>{result.summary.missingTitles}</dd></div><div><dt>Reported empty titles</dt><dd>{result.summary.emptyTitles}</dd></div><div><dt>Redacted titles</dt><dd>{result.summary.redactedTitles}</dd></div><div><dt>Missing importance</dt><dd>{result.summary.missingImportance}</dd></div></dl><p className="overview-hint">Assessed at {utcTime(result.generatedAt)}. This is a fixed observation, not a live countdown. Dates and responses do not establish attendance, event duration or completion.</p></article>
        <div className="overview-cards"><article className="overview-card"><h3>Reported responses</h3><CountBars title="Responses · all returned summaries" unit="events" rows={result.responseCounts.map(row => ({ label: responses[row.response ?? 'missing'], value: row.events }))}/><div className="analytics-pagination">{result.responseCounts.map(row => <button className="small" key={row.response ?? 'missing'} onClick={() => selectResponse(row.response ?? 'missing')}>{'Show ' + responses[row.response ?? 'missing'] + ' (' + row.events + ')'}</button>)}</div><p className="overview-hint">Response choices do not prove attendance. These buttons reset other local filters.</p></article>
        <article className="overview-card"><h3>Reported date windows</h3><CountBars title="Date groups · all returned summaries" unit="events" rows={[{ label: windows.elapsed, value: schedule.pastOrNowEvents }, { label: windows.next24h, value: schedule.next24hEvents }, { label: windows.days2to7, value: schedule.days2To7Events }, { label: windows.days8to30, value: schedule.days8To30Events }, { label: windows.later, value: schedule.laterEvents }, { label: windows.missing, value: schedule.missingDateEvents }]}/><p className="overview-hint">Six disjoint groups: past includes the load instant; future groups include their upper boundary. Missing dates remain separate.</p></article></div>
        <article className="overview-card analytics-section"><CalendarDateChart schedule={schedule} selectDate={selectChartDate}/></article>
        <article className="overview-card analytics-section"><h3>Inspect returned summaries</h3><p className="overview-hint">Local filters affect only this table; counts and charts above retain the whole batch. Selecting a chart date resets other filters and restricts the table to the exact 30-day window. Titles are plain text, never instructions. Importance is the reported integer, without an assumed priority scale.</p>
          <div className="overview-controls operations-filters"><div><label htmlFor={id + '-query'}>Title or event ID</label><input id={id + '-query'} type="search" maxLength={256} value={query} onChange={event => setQuery(event.target.value)}/></div><div><label htmlFor={id + '-response'}>Reported response</label><select id={id + '-response'} value={response} onChange={event => setResponse(event.target.value)}><option value="all">All responses</option>{result.responseCounts.map(row => <option key={row.response ?? 'missing'} value={row.response ?? 'missing'}>{responses[row.response ?? 'missing']} ({row.events})</option>)}</select></div>
            <div><label htmlFor={id + '-window'}>Date window</label><select id={id + '-window'} value={window} onChange={event => { setWindow(event.target.value as WindowFilter); setDate(''); }}><option value="all">All returned dates and missing dates</option><option value="next30d">Future dates within 30 days</option>{(Object.keys(windows) as Window[]).map(key => <option key={key} value={key}>{windows[key]}</option>)}</select></div><div><label htmlFor={id + '-date'}>Reported UTC date</label><select id={id + '-date'} disabled={!dates.length && !date} value={date} onChange={event => setDate(event.target.value)}><option value="">Any date in selected window</option>{date && !dates.includes(date) && <option value={date}>{date} · no current matches</option>}{dates.map(date => <option key={date} value={date}>{date}</option>)}</select></div><button className="small" onClick={resetFilters}>Reset calendar filters</button></div>
          <p role="status">{matching.length} matching summaries of {result.events.length} returned. All matching rows are shown in provider order.</p><div className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Filtered calendar summaries"><table className="workspace-table"><caption>Matching calendar summaries · exact reported fields</caption><thead><tr><th scope="col">Row</th><th scope="col">Title</th><th scope="col">Event ID</th><th scope="col">Date (UTC)</th><th scope="col">Response</th><th scope="col">Reported importance</th></tr></thead><tbody>{matching.map(row => <tr key={row.row}><th scope="row">{row.row}</th><td>{row.titleState === 'redacted' ? 'Title redacted' : row.title === null ? 'Not reported' : row.title === '' ? 'Empty title' : row.title}{row.titleTruncated && <small> (truncated)</small>}</td><td>{row.eventId ?? 'Not reported'}</td><td>{utcTime(row.date)}</td><td>{responses[row.response ?? 'missing']}</td><td>{row.importance ?? 'Not reported'}</td></tr>)}</tbody></table></div>{!matching.length && <p>No returned summaries match these filters. Events outside this batch remain unknown.</p>}
        </article>
      </> : <p className="overview-state">Calendar evidence is unavailable. No event counts, empty schedule or response choices are inferred.{result.status === 'needs_permission' && <> <button className="small" onClick={openConnections}>Review access</button></>}</p>}
      <div className="analytics-pagination">{result.coverage.nextFromEvent !== null && <button className="small" disabled={busy} onClick={() => void load(result.coverage.nextFromEvent!)}>Load next calendar batch</button>}{result.coverage.fromEvent !== null && <button className="small" disabled={busy} onClick={() => void load()}>Load initial calendar batch</button>}</div>
      <p className="overview-hint">{result.coverage.continuation === 'available' ? 'Continuation follows the last provider row, not numeric event-ID order. Loading it replaces this batch.' : result.coverage.continuation === 'empty' ? 'This returned batch is empty; no continuation is known. This does not establish calendar completeness.' : result.coverage.continuation === 'missing_last_id' ? 'The final summary has no event ID, so no safe continuation is known.' : result.coverage.continuation === 'unchanged_cursor' ? 'The final event ID repeats the selected cursor. Continuation is suppressed to avoid a loop.' : 'Continuation is unavailable with this evidence.'}</p>
      <details className="overview-freshness"><summary>Coverage &amp; source freshness</summary><p>Source: {result.freshness.state} · Fetched {utcTime(result.freshness.retrievedAt)}<br/>Cache expiry: {utcTime(result.freshness.cacheExpires)}<br/>Last modified: {utcTime(result.freshness.lastModified)}</p>{result.limitations.map((note, index) => <p key={index}>{note}</p>)}<p>Required saved read permission: <code>{result.scope}</code></p></details>
    </>}
  </section>;
}
