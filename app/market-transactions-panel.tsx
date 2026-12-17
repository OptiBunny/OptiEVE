'use client';
import EveRefresh from './eve-refresh';
import { useMemo, useState } from 'react';
import useAnalyticsRead from './use-analytics-read';
import { ConnectionResponseError, type Character } from './lib/connection-client';
import { marketTransactionsRequest } from './lib/market-transactions-client';
import { compareMarketISK, groupMarketTransactionCells } from './lib/market-transactions-grouping';
import { decimalMaximum, decimalWidth, formatISK } from './lib/analytics-client';
import type { MarketTransactionsAnalytics } from './lib/market-transactions-types';

const utc = (value: string | null) => value ? new Date(value).toISOString().replace('T', ' ').replace('Z', ' UTC') : 'Not reported';
type GrossRow = { key: string; label: string; entries: number; grossPurchasesISK: string; grossSalesISK: string };
export function MarketGrossChart({ title, rows, totalRows, description, select }: { title: string; rows: GrossRow[]; totalRows: number; description: string; select: (key: string) => void }) {
  const maximum = decimalMaximum(rows.flatMap(row => [row.grossPurchasesISK, row.grossSalesISK]));
  const width = (value: string) => /^0\.0+$/.test(value) ? 0 : Math.max(.2, decimalWidth(value, maximum));
  return <figure className="analytics-figure"><figcaption>{title}</figcaption><p className="overview-hint">Showing {rows.length} of {totalRows} groups; {totalRows - rows.length} omitted from this chart. {description} Gross purchase and sale values share one scale. Tiny nonzero amounts use a minimum-width marker; exact values remain below. These are trade values, not fees, tax, profit, wallet balance or journal cash flow.</p>
    {rows.length ? <><p className="overview-hint" style={{ overflowWrap: 'anywhere' }}>Shared scale: {formatISK(maximum)} ISK. Orange: purchases. Blue: sales. Reported zero has no bar.</p><div className="cashflow-bars" tabIndex={0} role="region" aria-label={title + ' chart'}>{rows.map(row => <div className="cashflow-row" key={row.key}><strong>{row.label}</strong><div className="analytics-track outgoing" aria-hidden="true"><span style={{ width: width(row.grossPurchasesISK) + '%' }}/></div><span>Purchases {formatISK(row.grossPurchasesISK)} ISK</span><div className="analytics-track incoming" aria-hidden="true"><span style={{ width: width(row.grossSalesISK) + '%' }}/></div><span>Sales {formatISK(row.grossSalesISK)} ISK</span><small>{row.entries} included transactions</small></div>)}</div></> : <p>No included transaction groups to chart.</p>}
    <details><summary>Exact gross values and filters</summary><div className="workspace-table-scroll" tabIndex={0} role="region" aria-label={title + ' exact values'}><table className="workspace-table"><caption>{title} — displayed groups from this batch only</caption><thead><tr><th scope="col">Group</th><th scope="col">Gross purchases (ISK)</th><th scope="col">Gross sales (ISK)</th><th scope="col">Included transactions</th><th scope="col">Explore</th></tr></thead><tbody>{rows.map(row => <tr key={row.key}><th scope="row">{row.label}</th><td>{formatISK(row.grossPurchasesISK)}</td><td>{formatISK(row.grossSalesISK)}</td><td>{row.entries}</td><td><button className="small" aria-label={'Show transactions for ' + row.label} onClick={() => select(row.key)}>Show transactions</button></td></tr>)}</tbody></table></div></details>
  </figure>;
}

export default function MarketTransactionsPanel({ characters, openConnections }: { characters: Character[]; openConnections: () => void }) {
  const [characterId, setCharacterId] = useState(characters[0]?.characterId ?? 0), [entity, setEntity] = useState<'character' | 'corporation'>('character'), [division, setDivision] = useState(1);
  const read = useAnalyticsRead<MarketTransactionsAnalytics>();
  const { result, busy } = read;
  const [error, setError] = useState(''), [signedOut, setSignedOut] = useState(false);
  const [date, setDate] = useState(''), [type, setType] = useState('all'), [side, setSide] = useState('all'), [requestedOffset, setOffset] = useState(0);
  const [retry, setRetry] = useState<{ fromId: number; controller: AbortController } | null>(null);
  function resetFilters() { setDate(''); setType('all'); setSide('all'); setOffset(0); }
  function clear() { read.clear(); setRetry(null); setError(''); setSignedOut(false); resetFilters(); }
  async function load(fromId?: number, refresh = false) {
    const controller = read.begin(refresh, clear);
    if (!controller) return;
    if (refresh) setRetry(null);
    try {
      const value = await marketTransactionsRequest({ characterId, entity, ...(entity === 'corporation' ? { division } : {}), ...(fromId === undefined ? {} : { fromId }) }, controller.signal);
      if (!read.publish(controller, value)) return;
      if (refresh && value.corporationId !== result?.corporationId) resetFilters();
      if (fromId !== undefined && (value.status === 'unavailable' || value.status === 'error')) setRetry({ fromId, controller });
    } catch (failure) {
      if (!read.publish(controller, null)) return;
      setError((failure as Error).message);
      setSignedOut(failure instanceof ConnectionResponseError && failure.status === 401);
      if (fromId !== undefined && failure instanceof ConnectionResponseError &&
          ([0, 408, 429].includes(failure.status) || failure.status >= 500)) setRetry({ fromId, controller });
    } finally { read.finish(controller); }
  }
  function retryOlderBatch() {
    // Every selection change, cancellation or new load invalidates the previous request.
    if (retry && read.owns(retry.controller)) void load(retry.fromId);
  }
  const groups = useMemo(() => groupMarketTransactionCells(result?.cells ?? [], result?.types ?? []), [result]);
  const labels = useMemo(() => new Map(result?.types.map(value => [value.typeId, value]) ?? []), [result]);
  const topTypes = useMemo(() => [...groups.byType].sort((a, b) => compareMarketISK(b.grossTradeISK, a.grossTradeISK) || a.typeId - b.typeId).slice(0, 12), [groups]);
  const noFilters = !date && type === 'all' && side === 'all';
  const matching = useMemo(() => noFilters ? (result?.cells ?? []) : (result?.cells ?? []).filter(cell => (!date || cell.date === date) && (type === 'all' || String(cell.typeId) === type) && (side === 'all' || cell.side === side)), [result, date, type, side, noFilters]);
  const filtered = useMemo(() => noFilters ? groups : groupMarketTransactionCells(matching, result?.types ?? []), [matching, result, groups, noFilters]);
  const typeName = useMemo(() => (id: number) => { const value = labels.get(id); return `${value?.name ?? 'Type ' + id} · ${id}${value?.mapped === false ? ' · unmapped' : ''}`; }, [labels]);
  const dateOptions = useMemo(() => groups.daily.map(row =>
    <option key={row.date} value={row.date}>{row.date}</option>), [groups.daily]);
  const itemOptions = useMemo(() => result?.types.map(row =>
    <option key={row.typeId} value={row.typeId}>{typeName(row.typeId)}</option>), [result, typeName]);
  const offset = Math.min(requestedOffset, Math.max(0, Math.floor((matching.length - 1) / 100) * 100));
  const shown = matching.slice(offset, offset + 100);
  if (!characters.length) return <section className="panel"><h2>Market transactions</h2><p>Connect a character to explore reported gross trade value.</p><button className="button secondary" onClick={openConnections}>Set up a connection</button></section>;
  return <section aria-labelledby="market-transactions-heading"><div className="overview-heading"><div><p className="eyebrow">GROSS TRADE VALUE · READ ONLY</p><h2 id="market-transactions-heading">Market transactions</h2></div><button className="small" onClick={openConnections}>Manage connections</button></div>
    <div className="overview-controls"><div><label htmlFor="transactions-character">Character</label><select id="transactions-character" value={characterId} onChange={event => { clear(); setCharacterId(Number(event.target.value)); }}>{characters.map(character => <option key={character.characterId} value={character.characterId}>{character.name}</option>)}</select></div><div><label htmlFor="transactions-entity">Transaction feed</label><select id="transactions-entity" value={entity} onChange={event => { clear(); setEntity(event.target.value as 'character' | 'corporation'); }}><option value="character">Reported personal transactions</option><option value="corporation">Corporation wallet division</option></select></div>{entity === 'corporation' && <div><label htmlFor="transactions-division">Corporation wallet division</label><select id="transactions-division" value={division} onChange={event => { clear(); setDivision(Number(event.target.value)); }}>{[1, 2, 3, 4, 5, 6, 7].map(value => <option key={value} value={value}>Division {value}</option>)}</select></div>}
      <button className="button secondary" disabled={busy} onClick={() => void load()}>{busy ? 'Loading transactions…' : result || retry ? 'Load latest transaction batch' : 'Load transactions'}</button>
      {retry && <button type="button" className="small" disabled={busy} onClick={retryOlderBatch}>Retry older transaction batch</button>}
      {busy && <button className="small" onClick={() => read.cancelPending(clear)}>Cancel</button>}
    </div>
    <p className="overview-hint">One returned batch replaces the previous result. Each cell groups the same UTC date, item type and buy/sell side; individual transaction IDs, counterparties and locations are omitted. No batches are combined and no transaction history is saved.</p>
    <EveRefresh data={result} busy={busy} error={error}
      onRefresh={() => result ? load(result.coverage.fromId ?? undefined, true) : undefined} cancel={read.cancel}/>
    {error && <div className="alert" role="alert">{error}{signedOut && <p><a href="/signin-with-chatgpt?return_to=%2F" target="_top">Sign in with ChatGPT</a></p>}</div>}
    <p className="overview-state" role="status">{busy ? 'Reading the selected transaction batch…' : result ? result.message : retry ? 'Retry the older batch or load the latest transactions.' : 'Choose a transaction feed, then load transactions.'}</p>
    {result && <><div className="overview-coverage"><strong>{result.entity === 'corporation' ? `Corporation ${result.corporationId ?? 'unavailable'} · division ${result.division}` : 'Reported personal transactions'}</strong><span>{result.coverage.fromId === null ? 'Latest returned batch' : `Batch from cursor ${result.coverage.fromId}`}</span><span>{result.coverage.kind.replaceAll('_', ' ')}</span></div>
      {result.summary ? <><article className="overview-card analytics-section"><h3>Gross trade value in this batch</h3><dl className="overview-metrics"><div><dt>Included transactions</dt><dd>{result.summary.entries.toLocaleString()}</dd></div><div><dt>Gross purchases (ISK)</dt><dd>{formatISK(result.summary.grossPurchasesISK)}</dd></div><div><dt>Gross sales (ISK)</dt><dd>{formatISK(result.summary.grossSalesISK)}</dd></div><div><dt>Buy / sell entries</dt><dd>{result.summary.buyEntries} / {result.summary.sellEntries}</dd></div><div><dt>Included types / unmapped types</dt><dd>{result.summary.types} / {result.summary.unmappedTypes}</dd></div></dl><p className="overview-hint">Values are reported unit price multiplied by quantity, summed exactly. They do not establish cost basis, inventory, realized profit, tax, fees or wallet balance.</p>
        <p>{result.coverage.returnedEntries} source rows returned; {result.coverage.includedEntries} included. {result.entity === 'character' ? `${result.coverage.excludedCorporationEntries} corporation rows excluded from the personal feed.` : 'Only the selected corporation wallet division is included.'} Included UTC dates: {result.coverage.firstIncludedDate ?? 'none'} through {result.coverage.lastIncludedDate ?? 'none'}.</p><p className="overview-hint">Returned cursor-boundary records: {result.coverage.boundaryEntries}. Included cursor-boundary records: {result.coverage.includedBoundaryEntries}. An included boundary record contributes to this batch’s values. Separate batches can overlap; do not add their totals together. A null continuation cursor does not establish complete history.</p></article>
      <article className="overview-card analytics-section"><MarketGrossChart title="Daily gross trade value (UTC)" rows={groups.daily.slice(-30).map(row => ({ ...row, key: row.date, label: row.date }))} totalRows={groups.daily.length} description="Latest returned dates, not a complete thirty-day period. Each row is a returned date; gaps are omitted. Full-batch totals cover all dates." select={value => { resetFilters(); setDate(value); }}/></article>
      <article className="overview-card analytics-section"><MarketGrossChart title="Types with the largest gross trade value" rows={topTypes.map(row => ({ ...row, key: String(row.typeId), label: typeName(row.typeId) }))} totalRows={groups.byType.length} description="Ranked by gross purchases plus gross sales for each type, not profit or mixed-item quantities. Every included type remains available in the filter." select={value => { resetFilters(); setType(value); }}/></article>
      <article className="overview-card analytics-section"><h3>Explore transaction groups</h3><p className="overview-hint">Date, type and side filters intersect the received cells. Full-batch charts stay unchanged. Chart labels reset other filters before selecting a group. Quantities are exact and only apply to the item type in that row.</p><div className="overview-controls operations-filters"><div><label htmlFor="transactions-date">Included UTC date</label><select id="transactions-date" value={date} onChange={event => { setDate(event.target.value); setOffset(0); }}><option value="">All returned dates</option>{date && !groups.daily.some(row => row.date === date) && <option value={date}>{date} · no current matches</option>}{dateOptions}</select></div><div><label htmlFor="transactions-type">Item type</label><select id="transactions-type" value={type} onChange={event => { setType(event.target.value); setOffset(0); }}><option value="all">All included types</option>{type !== 'all' && !labels.has(Number(type)) && <option value={type}>{type} · no current matches</option>}{itemOptions}</select></div><div><label htmlFor="transactions-side">Trade side</label><select id="transactions-side" value={side} onChange={event => { setSide(event.target.value); setOffset(0); }}><option value="all">Purchases and sales</option><option value="buy">Purchases</option><option value="sell">Sales</option></select></div><button className="small" onClick={resetFilters}>Reset transaction filters</button></div>
        <p role="status">{matching.length} matching cells representing {filtered.summary.entries} included transactions. Showing {matching.length ? offset + 1 : 0}–{offset + shown.length} of {matching.length} cells.</p><p className="overview-hint" style={{ overflowWrap: 'anywhere' }}>Selected cells: gross purchases {formatISK(filtered.summary.grossPurchasesISK)} ISK · gross sales {formatISK(filtered.summary.grossSalesISK)} ISK.</p>
        <div className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Filtered market transaction cells"><table className="workspace-table"><caption>Transaction cells {matching.length ? offset + 1 : 0}–{offset + shown.length} of {matching.length} matches</caption><thead><tr><th scope="col">UTC date</th><th scope="col">Item type</th><th scope="col">Side</th><th scope="col">Included transactions</th><th scope="col">Quantity of this type</th><th scope="col">Gross trade value (ISK)</th></tr></thead><tbody>{shown.map(cell => <tr key={`${cell.date}-${cell.typeId}-${cell.side}`}><td>{cell.date}</td><th scope="row">{typeName(cell.typeId)}</th><td>{cell.side === 'buy' ? 'Purchase' : 'Sale'}</td><td>{cell.entries}</td><td>{formatISK(cell.quantity)}</td><td>{formatISK(cell.grossISK)}</td></tr>)}</tbody></table></div>
        {!matching.length && <p>No included transaction cells match these filters. This does not establish activity outside the returned batch.</p>}<div className="analytics-pagination"><button className="small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 100))}>Previous 100 cells</button><button className="small" disabled={offset + 100 >= matching.length} onClick={() => setOffset(offset + 100)}>Next 100 cells</button></div>
      </article></> : <p className="overview-state">Market transaction evidence is unavailable. Gross values, quantities and trade counts remain unknown.{result.status === 'needs_permission' && <> <button className="small" onClick={openConnections}>Review access</button></>}</p>}
      <div className="analytics-pagination">{result.coverage.nextFromId !== null && <button className="small" disabled={busy} onClick={() => void load(result.coverage.nextFromId!)}>Load older transaction batch</button>}{result.summary && result.coverage.nextFromId === null && <p>No further backward cursor was established by this response. This is not complete account history.</p>}</div>
      <details className="overview-freshness"><summary>Coverage, precision &amp; source freshness</summary><p>Source: {result.freshness.state} · Fetched {utc(result.freshness.retrievedAt)}<br/>Cache expiry: {utc(result.freshness.cacheExpires)}<br/>Last modified: {utc(result.freshness.lastModified)}</p><p>{result.precisionPolicy}</p>{result.limitations.map((note, index) => <p key={index}>{note}</p>)}<p>Required read permission: <code>{result.scope}</code></p></details>
    </>}
  </section>;
}
