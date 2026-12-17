'use client';
import EveRefresh from './eve-refresh';
import { useState } from 'react';
import useAnalyticsRead from './use-analytics-read';
import { ConnectionResponseError, type Character } from './lib/connection-client';
import { formatISK, walletAnalyticsRequest } from './lib/analytics-client';
import type { WalletAnalytics } from './lib/wallet-analytics-types';
import WalletCategoryExplorer from './wallet-category-explorer';
import WalletNetChart from './wallet-net-chart';
import WalletActivityCalendar from './wallet-activity-calendar';

const time = (value: string | null) => value ? new Date(value).toISOString().replace('T', ' ').replace('.000Z', ' UTC') : 'Not reported';
export default function WalletAnalyticsPanel({ characters, openConnections, initialCharacterId }: { characters: Character[]; openConnections: () => void; initialCharacterId?: number }) {
  const [characterId, setCharacterId] = useState(initialCharacterId === undefined ? characters[0]?.characterId ?? 0 : characters.some(character => character.characterId === initialCharacterId) ? initialCharacterId : 0), [entity, setEntity] = useState<'character' | 'corporation'>('character'), [division, setDivision] = useState(1);
  const read = useAnalyticsRead<WalletAnalytics>();
  const { result, busy } = read;
  const [error, setError] = useState(''), [signedOut, setSignedOut] = useState(false), [generation, setGeneration] = useState(0);
  const [failedPage, setFailedPage] = useState<number | null>(null);
  const retryPage = result?.status === 'unavailable' || result?.status === 'error'
    ? result.coverage.page : failedPage;
  function clear() {
    setGeneration(value => value + 1);
    read.clear();
    setError('');
    setSignedOut(false);
    setFailedPage(null);
  }
  async function load(page = 1, refresh = false) {
    if (!characters.some(character => character.characterId === characterId)) return;
    const controller = read.begin(refresh, clear);
    if (!controller) return;
    try {
      const value = await walletAnalyticsRequest({
        characterId, entity, ...(entity === 'corporation' ? { division } : {}), page,
      }, controller.signal);
      read.publish(controller, value);
    } catch (failure) {
      if (!read.owns(controller)) return;
      const status = failure instanceof ConnectionResponseError ? failure.status : 0;
      if (refresh) clear(); setError((failure as Error).message);
      setSignedOut(status === 401);
      if (!status || status === 408 || status === 429 || status >= 500) setFailedPage(page);
    } finally {
      read.finish(controller);
    }
  }
  if (!characters.length) return <section className="panel"><h2>Wallet activity</h2><p>Connect a character to explore reported incoming and outgoing ISK.</p><button className="button secondary" onClick={openConnections}>Set up a connection</button></section>;
  return <section aria-labelledby="wallet-heading"><div className="overview-heading"><div><p className="eyebrow">CASH FLOW · READ ONLY</p><h2 id="wallet-heading">Wallet activity</h2></div><button className="small" onClick={openConnections}>Manage connections</button></div>
    <div className="overview-controls"><div><label htmlFor="wallet-character">Character</label><select id="wallet-character" value={characterId} onChange={event => { clear(); setCharacterId(Number(event.target.value)); }}>{!characterId && <option value={0}>Choose a connected character</option>}{characters.map(character => <option key={character.characterId} value={character.characterId}>{character.name}</option>)}</select></div><div><label htmlFor="wallet-entity">Wallet owner</label><select id="wallet-entity" value={entity} onChange={event => { clear(); setEntity(event.target.value as 'character' | 'corporation'); }}><option value="character">Selected character</option><option value="corporation">Character’s corporation</option></select></div>{entity === 'corporation' && <div><label htmlFor="wallet-division">Corporation wallet division</label><select id="wallet-division" value={division} onChange={event => { clear(); setDivision(Number(event.target.value)); }}>{[1, 2, 3, 4, 5, 6, 7].map(value => <option key={value} value={value}>Division {value}</option>)}</select></div>}
      <button className="button secondary" disabled={busy || !characterId} onClick={() => void load()}>
        {busy ? 'Loading activity…' : result || (retryPage && retryPage > 1) ? 'Refresh first page' : 'Load wallet activity'}
      </button>
      {retryPage !== null && retryPage > 1 && <button className="small" disabled={busy} onClick={() => void load(retryPage)}>
        {`Retry journal page ${retryPage}`}
      </button>}
      {busy && <button className="small" onClick={() => read.cancelPending(clear)}>Cancel</button>}
    </div>
    <p className="overview-hint">One selected journal page at a time, within EVE’s recent journal window. Incoming and outgoing ISK include transfers and other movements; net cash flow is not profit. This live activity view saves no balances, counterparties or account history. Optional saved history is managed separately below.</p>
    <EveRefresh data={result} busy={busy} error={error}
      onRefresh={() => result ? load(result.coverage.page, true) : undefined} cancel={read.cancel}/>
    {error && <div className="alert" role="alert">{error}{signedOut && <p><a href="/signin-with-chatgpt?return_to=%2F" target="_top">Sign in with ChatGPT</a></p>}</div>}<p className="overview-state" role="status">{busy ? 'Reading the selected journal page…' : result ? result.message : error ? '' : 'Choose a wallet, then load its activity.'}</p>
    {result && <><div className="overview-coverage"><strong>{result.entity === 'corporation' ? `Corporation ${result.corporationId ?? 'unavailable'} · Division ${result.division}` : 'Selected character wallet'}</strong><span>Page {result.coverage.page} of {result.coverage.pages ?? 'unknown'} · {result.coverage.kind === 'unavailable' ? 'Journal row and missing-amount counts unavailable' : `${result.coverage.entries} rows · ${result.coverage.missingAmountEntries} without amounts`}</span><span>{result.coverage.kind.replaceAll('_', ' ')}</span></div><p className="overview-hint">Charts cover this response only. Changing pages replaces the chart. Days without returned rows are omitted; no zero activity is inferred.</p>
      {result.totals && <article className="overview-card analytics-section"><h3>Returned-page cash flow</h3><dl className="overview-metrics"><div><dt>Net cash flow (ISK)</dt><dd>{formatISK(result.totals.netISK)}</dd></div><div><dt>Incoming ISK</dt><dd>{formatISK(result.totals.incomingISK)}</dd></div><div><dt>Outgoing ISK</dt><dd>{formatISK(result.totals.outgoingISK)}</dd></div></dl></article>}
      {['ready', 'partial'].includes(result.status) && <article className="overview-card"><WalletNetChart daily={result.daily}/></article>}
      {['ready', 'partial'].includes(result.status) && <WalletActivityCalendar key={`calendar:${result.corporationId}:${generation}`} daily={result.daily} start={result.coverage.earliest} end={result.coverage.latest} source="journal page"/>}
      {['ready', 'partial'].includes(result.status) ? <article className="overview-card"><WalletCategoryExplorer key={`categories:${result.corporationId}:${generation}`} data={result}/></article> : <p className="overview-state">Wallet activity is unavailable for this selection. No cash-flow values are inferred.{result.status === 'needs_permission' && <> <button className="small" onClick={openConnections}>Review access</button></>}</p>}
      <div className="analytics-pagination">{result.coverage.previousPage !== null && <button className="small" disabled={busy} onClick={() => void load(result.coverage.previousPage!)}>Previous journal page</button>}{result.coverage.nextPage !== null && <button className="small" disabled={busy} onClick={() => void load(result.coverage.nextPage!)}>Next journal page</button>}{result.coverage.pageLimitReached && <p>Application page limit reached. This view does not cover the remaining journal.</p>}</div>
      <details className="overview-freshness"><summary>Coverage, precision &amp; freshness</summary><p>First returned entry: {time(result.coverage.earliest)}<br/>Last returned entry: {time(result.coverage.latest)}</p><p>Source: {result.freshness.state} · Fetched {time(result.freshness.retrievedAt)}<br/>Cache expiry: {time(result.freshness.cacheExpires)}<br/>Last modified: {time(result.freshness.lastModified)}</p><p>{result.precisionPolicy}</p>{result.limitations.map((note, index) => <p key={index}>{note}</p>)}<p>Required read permission: <code>{result.scope}</code></p></details>
    </>}
  </section>;
}
