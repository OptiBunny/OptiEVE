'use client';
import { useEffect, useRef, useState } from 'react';
import { ConnectionResponseError, type Character } from './lib/connection-client';
import { inventoryAnalyticsRequest } from './lib/operations-analytics-client';
import { inventoryReferenceRequest } from './lib/inventory-reference-client';
import type { InventoryReferenceAnalytics } from './lib/inventory-reference-types';
import InventoryReferencePanel from './inventory-reference-panel';
import InventoryTypeExplorer, { type InventoryTypeSort } from './inventory-type-explorer';
import type { InventoryAnalytics } from './lib/inventory-analytics-types';
import { CountBars } from './analytics-charts';
import { RecordDonut, utcTime } from './operations-charts';

export default function InventoryAnalyticsPanel({ characters, openConnections }: { characters: Character[]; openConnections: () => void }) {
  const [characterId, setCharacterId] = useState(characters[0]?.characterId ?? 0), [entity, setEntity] = useState<'character' | 'corporation'>('character');
  const [result, setResult] = useState<InventoryAnalytics | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(''), [signedOut, setSignedOut] = useState(false), [sort, setSort] = useState<InventoryTypeSort>('records');
  const [includeReference, setIncludeReference] = useState(false), [reference, setReference] = useState<InventoryReferenceAnalytics | null>(null);
  const [generation, setGeneration] = useState(0);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const [failedPage, setFailedPage] = useState<number | null>(null);
  const retryPrices = reference?.prices.status === 'error' || reference?.prices.status === 'unavailable';
  const retryPage = result && (result.status === 'unavailable' || result.status === 'error' ||
    (result.status !== 'needs_permission' && retryPrices)) ? result.coverage.page : failedPage;
  const retryLaterPage = retryPage !== null && retryPage > 1;

  function clear() {
    setGeneration(value => value + 1);
    request.current?.abort();
    request.current = null;
    setResult(null);
    setReference(null);
    setBusy(false);
    setError('');
    setSignedOut(false);
    setFailedPage(null);
  }
  async function load(page = 1) {
    clear();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const selection = { characterId, entity, page };
      if (includeReference) {
        const value = await inventoryReferenceRequest(selection, controller.signal);
        if (request.current !== controller || controller.signal.aborted) return;
        setResult(value.inventory);
        setReference(value);
      } else {
        const value = await inventoryAnalyticsRequest(selection, controller.signal);
        if (request.current === controller && !controller.signal.aborted) setResult(value);
      }
    } catch (failure) {
      if (request.current !== controller || controller.signal.aborted) return;
      const status = failure instanceof ConnectionResponseError ? failure.status : 0;
      setError((failure as Error).message);
      setSignedOut(status === 401);
      if (!status || status === 408 || status === 429 || status >= 500) setFailedPage(page);
    } finally {
      if (request.current === controller) setBusy(false);
    }
  }
  if (!characters.length) return <section className="panel"><h2>Inventory</h2><p>Connect a character to explore its returned asset records by category, group, type and reported location.</p><button className="button secondary" onClick={openConnections}>Set up a connection</button></section>;
  const topGroups = [...(result?.groups ?? [])].sort((a, b) => b.records - a.records || a.name.localeCompare(b.name)).slice(0, 12);
  const topLocations = [...(result?.locations ?? [])].sort((a, b) => b.records - a.records || a.locationId - b.locationId).slice(0, 12);
  return <section aria-labelledby="inventory-heading"><div className="overview-heading"><div><p className="eyebrow">ASSET COMPOSITION · READ ONLY</p><h2 id="inventory-heading">Inventory</h2></div><button className="small" onClick={openConnections}>Manage connections</button></div>
    <div className="overview-controls"><div><label htmlFor="inventory-character">Character</label><select id="inventory-character" value={characterId} onChange={event => { clear(); setCharacterId(Number(event.target.value)); }}>{characters.map(character => <option key={character.characterId} value={character.characterId}>{character.name}</option>)}</select></div><div><label htmlFor="inventory-entity">Asset owner</label><select id="inventory-entity" value={entity} onChange={event => { clear(); setEntity(event.target.value as 'character' | 'corporation'); }}><option value="character">Selected character</option><option value="corporation">Character’s corporation</option></select></div><div><label className="check" htmlFor="inventory-reference-enabled"><input id="inventory-reference-enabled" type="checkbox" checked={includeReference} onChange={event => { clear(); setIncludeReference(event.target.checked); }}/>Include public average-price reference</label></div>
      <button className="button secondary" disabled={busy} onClick={() => void load()}>
        {busy ? 'Loading inventory…' : includeReference
          ? result || retryLaterPage ? 'Refresh first asset page with reference' : 'Load inventory with reference'
          : result || retryLaterPage ? 'Refresh first asset page' : 'Load inventory'}
      </button>
      {retryLaterPage && <button className="small" disabled={busy} onClick={() => void load(retryPage)}>
        {`Retry asset page ${retryPage}`}
      </button>}
      {busy && <button className="small" onClick={clear}>Cancel</button>}
    </div>
    <p className="overview-hint">One asset page for one owner. Charts count returned asset records: one record may represent a stack or a single item. Quantities are shown per type only. The optional public average-price reference is loaded only when selected. Neither view establishes net worth, available sale proceeds, volume or a complete storage hierarchy.</p>
    {error && <div className="alert" role="alert">{error}{signedOut && <p><a href="/signin-with-chatgpt?return_to=%2F" target="_top">Sign in with ChatGPT</a></p>}</div>}<p className="overview-state" role="status">{busy ? includeReference ? 'Reading the selected asset page and public price reference…' : 'Reading the selected asset page…' : result ? result.message : error ? '' : 'Choose an asset owner, then load inventory.'}</p>
    {result && <><div className="overview-coverage"><strong>{result.entity === 'corporation' ? `Corporation ${result.corporationId ?? 'unavailable'}` : 'Selected character assets'}</strong><span>Page {result.coverage.page} of {result.coverage.pages ?? 'unknown'} · {result.summary === null ? 'Unknown returned record count' : `${result.coverage.records} records`}</span><span>{result.coverage.kind.replaceAll('_', ' ')}</span></div>
      {reference && <InventoryReferencePanel key={result.characterId + ":" + result.entity + ":" + result.coverage.page + ":" + result.generatedAt + ":" + generation} result={reference}/>}
      {result.summary ? <><article className="overview-card analytics-section"><h3>Returned asset page</h3><dl className="overview-metrics"><div><dt>Asset records</dt><dd>{result.summary.records.toLocaleString()}</dd></div><div><dt>Distinct item types</dt><dd>{result.summary.types.toLocaleString()}</dd></div><div><dt>Reported location entries</dt><dd>{result.summary.locations.toLocaleString()}</dd></div><div><dt>Singleton records</dt><dd>{result.summary.singletonRecords.toLocaleString()}</dd></div><div><dt>Records with unmapped public types</dt><dd>{result.summary.unmappedTypeRecords.toLocaleString()}</dd></div></dl><p className="overview-hint">Blueprint-copy records: {result.summary.blueprintCopyRecords}. ESI omits false copy flags; not a copy does not prove an original blueprint. {result.summary.blueprintCopyUnknownRecords > 0 && <>Copy status remains unknown for {result.summary.blueprintCopyUnknownRecords} records.</>}</p></article>
      <div className="overview-cards"><article className="overview-card"><h3>Inventory composition</h3><RecordDonut title="Asset records by category" unit="records" rows={result.categories.map(row => ({ label: row.categoryId === null ? row.name : `${row.name} · ${row.categoryId}`, count: row.records }))}/></article><article className="overview-card"><h3>Largest returned groups</h3><CountBars title="Top 12 groups by asset records" unit="records" rows={topGroups.map(row => ({ label: row.groupId === null ? row.name : `${row.name} · ${row.groupId}`, value: row.records }))}/><details><summary>All group counts ({result.groups.length})</summary><div className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Inventory group counts"><table className="workspace-table"><caption>All groups in this asset page</caption><thead><tr><th scope="col">Group</th><th scope="col">Category</th><th scope="col">Records</th><th scope="col">Distinct types</th></tr></thead><tbody>{result.groups.map(row => <tr key={row.groupId ?? 'unmapped'}><th scope="row">{row.name}</th><td>{row.categoryName}</td><td>{row.records.toLocaleString()}</td><td>{row.typeCount.toLocaleString()}</td></tr>)}</tbody></table></div></details></article></div>
      <article className="overview-card analytics-section"><h3>Reported locations</h3><p className="overview-hint">IDs and kinds are reported by EVE. Item locations can be ships or containers whose parents are outside this page. The app does not resolve names, ancestry, stations or docking access.</p><CountBars title="Top 12 reported locations by asset records" unit="records" rows={topLocations.map(row => ({ label: `${row.kind.replaceAll('_', ' ')} ${row.locationId}`, value: row.records }))}/><details><summary>All reported location counts ({result.locations.length})</summary><div className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Inventory reported locations"><table className="workspace-table"><caption>Reported locations — current asset page only</caption><thead><tr><th scope="col">Location ID</th><th scope="col">Reported kind</th><th scope="col">Records</th><th scope="col">Distinct types</th></tr></thead><tbody>{result.locations.map(row => <tr key={`${row.kind}-${row.locationId}`}><th scope="row">{row.locationId}</th><td>{row.kind.replaceAll('_', ' ')}</td><td>{row.records.toLocaleString()}</td><td>{row.typeCount.toLocaleString()}</td></tr>)}</tbody></table></div></details></article>
      <InventoryTypeExplorer key={result.characterId + ":" + result.entity + ":" + result.coverage.page + ":" + result.generatedAt + ":" + generation} result={result} sort={sort} onSort={setSort}/></> : <p className="overview-state">Inventory is unavailable for this selection. No holdings or record counts are inferred.{result.status === 'needs_permission' && <> <button className="small" onClick={openConnections}>Review access</button></>}</p>}
      <div className="analytics-pagination">{result.coverage.previousPage !== null && <button className="small" disabled={busy} onClick={() => void load(result.coverage.previousPage!)}>Previous asset page</button>}{result.coverage.nextPage !== null && <button className="small" disabled={busy} onClick={() => void load(result.coverage.nextPage!)}>Next asset page</button>}{result.coverage.pageLimitReached && <p>The application page limit is reached; additional records may be outside this view.</p>}</div>
      <details className="overview-freshness"><summary>Coverage &amp; source freshness</summary><p>Source: {result.freshness.state} · Fetched {utcTime(result.freshness.retrievedAt)}<br/>Cache expiry: {utcTime(result.freshness.cacheExpires)}<br/>Last modified: {utcTime(result.freshness.lastModified)}</p>{result.limitations.map((note, index) => <p key={index}>{note}</p>)}<p>Required read permission: <code>{result.scope}</code></p></details>
    </>}
  </section>;
}
