'use client';
import { useEffect, useRef, useState } from 'react';
import { ConnectionResponseError, type Character } from './lib/connection-client';
import { formatISK } from './lib/analytics-client';
import { fetchWalletHistory } from './lib/wallet-history-client';
import type { WalletHistoryArgs, WalletHistoryDays, WalletHistoryReportDays, WalletHistoryView } from './lib/wallet-history-types';
import { CashFlowBars } from './analytics-charts';
import WalletActivityCalendar from './wallet-activity-calendar';

const time = (value: string | null) => value ? new Date(value).toISOString().replace('T', ' ').replace('.000Z', ' UTC') : 'Not recorded';
const scope = 'esi-wallet.read_character_wallet.v1';
const dayChoices: WalletHistoryReportDays[] = [7, 30, 90, 365];
const retentionChoices: WalletHistoryDays[] = [30, 90, 365];

export function WalletHistoryResults({ result }: { result: WalletHistoryView }) {
  if (!result.observationsAvailable) return <div className="analytics-section"><h3>Saved wallet observations unavailable</h3><p className="overview-state">The current connection has no saved wallet read permission. Saved entry counts, amounts, dates and capture details are hidden; this is not evidence of an empty saved period. History settings and permitted pause or erase controls remain available above.</p></div>;
  const { report, lastCapture, comparison } = result;
  const retainedDays = Math.min(report.days, result.settings.retentionDays);
  const calendarStart = new Date(Date.parse(result.generatedAt) - retainedDays * 86400000).toISOString();
  return <div className="analytics-section">
    <div className="overview-coverage"><strong>Saved character wallet observations</strong><span>Last {report.days} days · retention {result.settings.retentionDays} days</span><span>{report.entries} saved entries · {report.missingAmountEntries} without amounts</span></div>
    <p className="overview-hint">These charts include only saved observations still inside retention. Captures may have gaps or stop before all pages. A day without saved entries is omitted, never assumed to have zero activity. Cash flow includes transfers and is not profit or wallet balance.</p>
    {report.totals ? <article className="overview-card analytics-section"><h3>Saved cash flow</h3><dl className="overview-metrics"><div><dt>Net cash flow (ISK)</dt><dd>{formatISK(report.totals.netISK)}</dd></div><div><dt>Incoming ISK</dt><dd>{formatISK(report.totals.incomingISK)}</dd></div><div><dt>Outgoing ISK</dt><dd>{formatISK(report.totals.outgoingISK)}</dd></div></dl></article> : <p className="overview-state">{report.entries ? 'Saved entries contain no reported amounts. Cash-flow totals are unknown.' : 'No saved observations in this period. Cash-flow totals are unknown.'}</p>}
    <WalletActivityCalendar key={result.characterId + ':' + result.generatedAt + ':' + report.days} daily={report.daily} start={calendarStart} end={result.generatedAt} source="saved report"/>
    {comparison && <article className="overview-card analytics-section"><h3>Compare saved periods</h3>
      <p className="overview-hint">The two windows use the same saved history. These are observed amounts, not complete calendar totals or a growth rate. Missing days remain unknown. Future-dated entries are excluded until their timestamp is reached.</p>
      <div className="overview-cards"><div><h4>Previous {report.days} days</h4><p>From {time(comparison.previous.startsAt)} (inclusive)<br/>Before {time(comparison.previous.endsBefore)} (exclusive)</p><p>First saved entry: {time(comparison.previous.earliest)}<br/>Last saved entry: {time(comparison.previous.latest)}</p></div><div><h4>Current {report.days} days</h4><p>From {time(comparison.current.startsAt)} (inclusive)<br/>Through {time(comparison.current.endsAt)} (inclusive)</p><p>First saved entry: {time(report.earliest)}<br/>Last saved entry: {time(report.latest)}</p></div></div>
      {(comparison.current.retentionClipped || comparison.previous.retentionClipped) && <p className="overview-hint">Retention excludes part of the {comparison.current.retentionClipped && comparison.previous.retentionClipped ? 'current and previous windows' : comparison.current.retentionClipped ? 'current window' : 'previous window'}. Only observations still retained are shown; expired activity cannot be reconstructed.</p>}
      <CashFlowBars title="Saved cash flow by period" rows={[{ ...comparison.previous, label: 'Previous ' + report.days + ' days' }, { ...report, label: 'Current ' + report.days + ' days' }]} coverageLabel="saved observations only; neither window is proven complete"/>
      {comparison.observedDelta ? <><h4>Observed difference · current minus previous</h4><dl className="overview-metrics"><div><dt>Incoming difference (ISK)</dt><dd>{formatISK(comparison.observedDelta.incomingISK)}</dd></div><div><dt>Outgoing difference (ISK)</dt><dd>{formatISK(comparison.observedDelta.outgoingISK)}</dd></div><div><dt>Net cash-flow difference (ISK)</dt><dd>{formatISK(comparison.observedDelta.netISK)}</dd></div></dl><p className="overview-hint">These differences describe saved observations only. Unequal capture coverage can explain a change; they do not establish a change in earnings.</p></> : <p className="overview-state">Observed difference is unknown. {comparison.current.retentionClipped || comparison.previous.retentionClipped ? 'Retention excludes part of a comparison window.' : report.missingAmountEntries || comparison.previous.missingAmountEntries ? 'Some saved entries have no amount.' : 'One or both windows have no saved amounts.'}</p>}
    </article>}
    {report.entries > 0 && <div className="overview-cards"><article className="overview-card"><h3>Saved daily activity</h3><CashFlowBars title="Saved daily incoming and outgoing (UTC)" rows={report.daily.map(row => ({ ...row, label: row.date }))} coverageLabel="saved observations only" emptyLabel="No saved daily observations."/></article><article className="overview-card"><h3>Saved activity categories</h3><CashFlowBars title="Saved incoming and outgoing by category" rows={report.categories.map(row => ({ ...row, label: row.label }))} coverageLabel="saved observations only" emptyLabel="No saved activity categories."/></article></div>}
    <details className="overview-freshness"><summary>Saved coverage, precision &amp; capture details</summary><p>First saved entry in period: {time(report.earliest)}<br/>Last saved entry in period: {time(report.latest)}</p>
      {lastCapture ? <><p>Last saved capture · journal read completed: {time(lastCapture.at)}<br/>Read {lastCapture.pagesRead} of {lastCapture.pagesAdvertised ?? 'unknown'} advertised pages · {lastCapture.entriesRead} returned entries · {lastCapture.addedEntries} newly saved</p><p>Capture coverage: {lastCapture.coverage.replaceAll('_', ' ')}. Reading all advertised pages does not establish a complete calendar period.</p><p>Source freshness when journal read completed: {lastCapture.freshness}<br/>Retrieved: {time(lastCapture.retrievedAt)}<br/>Cache expiry then: {time(lastCapture.cacheExpires)}</p></> : <p>No capture details are available for this report.</p>}
      {lastCapture?.latestPageCompletedAt && <p>The clock reached {time(lastCapture.latestPageCompletedAt)} while reading the journal, then moved back before the capture finished.</p>}
      <p>Each manual capture reads at most {result.limits.maxPages} pages. Saved history is bounded to {result.limits.maxEvents.toLocaleString()} entries.</p><p>{result.precisionPolicy}</p>{result.limitations.map((note, index) => <p key={index}>{note}</p>)}
    </details>
    <p className="overview-hint">ChatGPT can report on wallet history saved by your hosted connection. It cannot read history saved in the desktop app. In either version, viewing a report does not trigger a capture.</p>
  </div>;
}

export default function WalletHistoryPanel({ characters, openConnections, refreshConnections, initialCharacterId }: { characters: Character[]; openConnections: () => void; refreshConnections: () => void; initialCharacterId?: number }) {
  const [characterId, setCharacterId] = useState(initialCharacterId === undefined ? characters[0]?.characterId ?? 0 : characters.some(character => character.characterId === initialCharacterId) ? initialCharacterId : 0), [days, setDays] = useState<WalletHistoryReportDays>(30), [retentionDays, setRetentionDays] = useState<WalletHistoryDays>(90);
  const [result, setResult] = useState<WalletHistoryView | null>(null), [busy, setBusy] = useState<WalletHistoryArgs['operation'] | null>(null), [error, setError] = useState(''), [signedOut, setSignedOut] = useState(false), [eraseConfirmed, setEraseConfirmed] = useState(false);
  const [comparePrevious, setComparePrevious] = useState(false), [observedAccess, setObservedAccess] = useState<boolean | null>(null);
  const request = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const active = useRef(0);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; request.current?.abort(); request.current = null; };
  }, []);
  // Retire controls before React replaces them. Each pending operation also
  // gets its own version so Stop waiting cannot dismiss a different report.
  function current() { return mounted.current && active.current === version; }
  function retire() { setVersion(++active.current); }
  function clear() {
    retire();
    request.current?.abort(); request.current = null;
    setResult(null); setBusy(null); setError(''); setSignedOut(false); setEraseConfirmed(false);
  }
  function cancel() { if (busy && current()) clear(); }
  async function act(args: WalletHistoryArgs) {
    if (!current() || busy || (args.operation === 'clear' && !eraseConfirmed)) return;
    if (!characters.some(character => character.characterId === characterId) || args.characterId !== characterId) return;
    clear(); const controller = new AbortController(); request.current = controller; setBusy(args.operation);
    try {
      const value = await fetchWalletHistory(args, controller.signal);
      if (request.current === controller && !controller.signal.aborted) { setObservedAccess(value.observationsAvailable); setResult(value); setRetentionDays(value.settings.retentionDays); }
    } catch (failure) {
      if (request.current !== controller || controller.signal.aborted) return;
      if (failure instanceof ConnectionResponseError && failure.status === 403) setObservedAccess(false);
      setError((failure as Error).message); setSignedOut(failure instanceof ConnectionResponseError && failure.status === 401);
    } finally {
      if (request.current === controller) { retire(); setBusy(null); }
    }
  }
  function manageConnections() {
    if (!current()) return;
    clear();
    openConnections();
  }
  function recoverAccess() {
    if (busy || !current()) return;
    clear();
    refreshConnections();
  }
  if (!characters.length) return <section className="panel"><h2>Saved wallet history</h2><p>Connect a character to use optional private wallet history.</p><button className="button secondary" onClick={manageConnections}>Set up a connection</button></section>;
  const permitted = observedAccess !== false && (characters.find(character => character.characterId === characterId)?.scopes.includes(scope) ?? false);
  // Changing reports clears the rows, but the latest permission decision still applies to this character.
  const refreshAccess = !permitted && observedAccess === true;
  return <section aria-labelledby="wallet-history-heading" className="analytics-section"><div className="overview-heading"><div><p className="eyebrow">OPTIONAL PRIVATE HISTORY · EVE READ ONLY</p><h2 id="wallet-history-heading">Saved wallet history</h2></div><button className="small" onClick={manageConnections}>Manage connections</button></div>
    <p className="overview-hint">History starts off. Enabling it permits manual captures into this private app; it does not start a schedule. Saved amounts, dates, activity categories and deduplication identifiers are encrypted. Descriptions, counterparties and balances are not saved. These controls change local history only and cannot change EVE game state.</p>
    <div className="overview-controls"><div><label htmlFor="wallet-history-character">History character</label><select id="wallet-history-character" value={characterId} onChange={event => { if (!current()) return; clear(); setObservedAccess(null); setCharacterId(Number(event.target.value)); }}>{!characterId && <option value={0}>Choose a connected character</option>}{characters.map(character => <option key={character.characterId} value={character.characterId}>{character.name}</option>)}</select></div><div><label htmlFor="wallet-history-period">Report period</label><select id="wallet-history-period" value={days} onChange={event => { if (!current()) return; clear(); setDays(Number(event.target.value) as WalletHistoryReportDays); }}>{dayChoices.map(value => <option key={value} value={value}>Last {value} days</option>)}</select></div>
      {refreshAccess ? <button className="button secondary" disabled={busy !== null} onClick={recoverAccess}>Refresh connections</button> :
        <button className="button secondary" disabled={busy !== null || !characterId} onClick={() => void act(permitted ? { characterId, operation: 'report', days, ...(comparePrevious ? { comparePrevious: true } : {}) } : { characterId, operation: 'status' })}>{busy === 'report' ? 'Loading saved history…' : result ? 'Reload saved history' : 'Load saved history'}</button>}
      {busy && <button className="small" onClick={cancel}>{busy === 'report' || busy === 'status' ? 'Cancel' : 'Stop waiting'}</button>}</div>
    <label htmlFor="wallet-history-compare"><input id="wallet-history-compare" type="checkbox" checked={comparePrevious} disabled={!permitted} onChange={event => { if (!current() || !permitted) return; clear(); setComparePrevious(event.target.checked); }}/> Compare with the preceding period on the next load</label>
    {refreshAccess ? <p className="overview-hint">Wallet access has changed. {result && <>This {result.report.days}-day summary uses the latest permission. </>}Refresh connections to update the wallet controls, then choose your character and period again.</p> :
      !permitted && <p className="overview-hint">This character has no saved wallet read permission. Enable or capture requires that permission. <button className="small" onClick={manageConnections}>Review access</button></p>}
    {busy && !['report', 'status'].includes(busy) && <p className="overview-hint">A saved change may finish even if you stop waiting. Reload saved history to check its state before retrying.</p>}
    {error && <div className="alert" role="alert">{error}{signedOut && <p><a href="/signin-with-chatgpt?return_to=%2F" target="_top">Sign in with ChatGPT</a></p>}</div>}
    <p className="overview-state" role="status">{busy ? busy === 'capture' ? 'Reading and saving a bounded journal capture…' : busy === 'configure' ? 'Saving private history settings…' : busy === 'clear' ? 'Erasing saved wallet history…' : 'Loading saved observations…' : result ? result.message : refreshAccess ? 'Connection refresh needed for this character.' : 'Choose a character, then load saved history. Loading does not collect EVE data.'}</p>
    {result && <><article className="overview-card analytics-section"><h3>History controls</h3><p>Manual capture is {result.settings.enabled ? 'enabled' : 'off'} for this character. Pausing capture keeps saved history within retention; erasing removes it and turns capture off.</p><div className="overview-controls"><div><label htmlFor="wallet-history-retention">Keep observations for</label><select id="wallet-history-retention" value={retentionDays} onChange={event => {
      if (!current()) return;
      retire(); setRetentionDays(Number(event.target.value) as WalletHistoryDays);
    }}>{retentionChoices.map(value => <option key={value} value={value}>{value} days</option>)}</select></div>
      <button className="button secondary" disabled={!permitted} onClick={() => void act({ characterId, operation: 'configure', enabled: true, retentionDays })}>{result.settings.enabled ? 'Save retention' : 'Enable private history'}</button>
      {result.settings.enabled && <><button className="small" onClick={() => void act({ characterId, operation: 'configure', enabled: false })}>Pause captures</button><button className="button secondary" disabled={!permitted} onClick={() => void act({ characterId, operation: 'capture' })}>Capture recent journal now</button></>}</div><p className="overview-hint">Saving a shorter retention removes older observations. Reports exclude expired entries immediately; physical cleanup happens on the next settings change, capture or erase, with no background deletion. EVE’s available journal window limits what a capture can retrieve; selecting a longer period cannot recover missing past data.</p>
      <div className="analytics-section"><label htmlFor="wallet-history-erase"><input id="wallet-history-erase" type="checkbox" checked={eraseConfirmed} onChange={event => {
        if (!current()) return;
        retire(); setEraseConfirmed(event.target.checked);
      }}/> I want to erase this character’s saved wallet history and turn captures off.</label><p><button className="small" disabled={!eraseConfirmed} onClick={() => { if (eraseConfirmed) void act({ characterId, operation: 'clear', confirm: 'delete_wallet_history' }); }}>Erase saved history</button></p><p className="overview-hint">Erasing cannot remove earlier chat results or external backups.</p></div>
    </article>
    {permitted && result.observationsAvailable && (result.report.days !== days || (comparePrevious && !result.comparison)) &&
      <p className="overview-hint">This action returned a {result.report.days}-day summary. Reload saved history for the selected {days}-day {comparePrevious ? 'comparison' : 'report'}.</p>}
    <WalletHistoryResults result={result}/></>}
  </section>;
}
