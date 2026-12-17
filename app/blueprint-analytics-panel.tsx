'use client';
import EveRefresh from './eve-refresh';
import { useMemo, useRef, useState } from 'react';
import useAnalyticsRead from './use-analytics-read';
import { ConnectionResponseError, type Character } from './lib/connection-client';
import { blueprintAnalyticsRequest } from './lib/blueprint-analytics-client';
import { blueprintReconciliationRequest } from './lib/blueprint-reconciliation-client';
import type { BlueprintAnalytics, BlueprintKind } from './lib/blueprint-analytics-types';
import { compareBlueprintEfficiency } from './lib/blueprint-efficiency-comparison';
import type { BlueprintCollection } from './lib/blueprint-collection-types';
import type { BlueprintReconciliation, BlueprintReconciliationProgress } from './lib/blueprint-reconciliation-types';
import BlueprintReconciliationPanel, { BlueprintReconciliationProgressView } from './blueprint-reconciliation-panel';
import { CountBars } from './analytics-charts';
import { RecordDonut, tableOffset, utcTime } from './operations-charts';

type BlueprintResult = BlueprintAnalytics | BlueprintCollection;
const labels: Record<BlueprintKind, string> = { original: 'Original', copy: 'Copy', original_stack: 'Original stack' };
const stopLabels: Record<BlueprintCollection['coverage']['stopReason'], string> = {
  complete: 'Finished reading the reported pages', missing_page_count: 'The provider did not report a usable page count',
  page_limit: 'The application page limit was reached', row_limit: 'The application record limit was reached',
  provider_error: 'A provider read failed', invalid_page: 'A page could not be validated', pagination_changed: 'The reported page count changed during loading',
  snapshot_changed: 'The cached page snapshot changed during loading', corporation_changed: 'The character’s corporation changed during loading',
  conflicting_duplicate: 'The same item appeared with conflicting data', cancelled: 'Loading was cancelled', deadline: 'The collection time limit was reached',
};
function isCollection(value: BlueprintResult): value is BlueprintCollection { return 'pagesRead' in value.coverage; }
function Pagination({ offset, count, setOffset, unit }: { offset: number; count: number; setOffset: (value: number) => void; unit: string }) {
  return <div className="analytics-pagination"><button className="small" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 100))}>Previous {unit}</button><button className="small" disabled={offset + 100 >= count} onClick={() => setOffset(offset + 100)}>Next {unit}</button></div>;
}
function Efficiency({ title, values }: { title: string; values: { level: number; count: number }[] }) {
  const [requested, setOffset] = useState(0), offset = tableOffset(requested, values.length);
  const total = useMemo(() => values.reduce((sum, row) => sum + row.count, 0), [values]);
  const shown = useMemo(() => [...values].sort((a, b) => b.count - a.count || a.level - b.level).slice(0, 24).sort((a, b) => a.level - b.level), [values]);
  return <article className="overview-card"><h3>{title}</h3><CountBars title={`${title} by returned records`} unit="records" rows={shown.map(row => ({ label: `Level ${row.level}`, value: row.count }))}/>
    {values.length > 24 && <p className="overview-hint">Chart shows the 24 most frequent reported levels. All levels are available in the paged exact table.</p>}
    <details><summary>All {title.toLowerCase()} counts</summary><div className="workspace-table-scroll" tabIndex={0} role="region" aria-label={title + ' counts'}><table className="workspace-table"><caption>{title} — levels {values.length ? offset + 1 : 0}–{Math.min(offset + 100, values.length)} of {values.length}; accepted records, including original stacks</caption><thead><tr><th scope="col">Reported level</th><th scope="col">Records</th><th scope="col">Share of accepted records</th></tr></thead><tbody>{values.slice(offset, offset + 100).map(row => <tr key={row.level}><th scope="row">{row.level.toLocaleString()}</th><td>{row.count.toLocaleString()}</td><td>{total ? (row.count / total * 100).toFixed(1) : '0.0'}%</td></tr>)}</tbody></table></div><Pagination offset={offset} count={values.length} setOffset={setOffset} unit={title.toLowerCase() + ' levels'}/></details>
  </article>;
}
function TypeCounts({ values }: { values: BlueprintAnalytics['typeCounts'] }) {
  const [query, setQuery] = useState(''), [requested, setOffset] = useState(0);
  const term = query.trim().toLowerCase();
  const matching = useMemo(() => values.filter(row => `${row.name} ${row.typeId}`.toLowerCase().includes(term)), [values, term]);
  const offset = tableOffset(requested, matching.length);
  return <details><summary>All blueprint type counts ({values.length})</summary><label htmlFor="blueprint-type-count-search">Find blueprint type counts</label><input id="blueprint-type-count-search" type="search" maxLength={200} value={query} onChange={event => { setQuery(event.target.value); setOffset(0); }} placeholder="Type name or ID"/>
    <div className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Blueprint type counts"><table className="workspace-table"><caption>Blueprint types {matching.length ? offset + 1 : 0}–{Math.min(offset + 100, matching.length)} of {matching.length} — accepted records only</caption><thead><tr><th scope="col">Type</th><th scope="col">Records</th></tr></thead><tbody>{matching.slice(offset, offset + 100).map(row => <tr key={row.typeId}><th scope="row">{row.name} · {row.typeId}</th><td>{row.records.toLocaleString()}</td></tr>)}</tbody></table></div><Pagination offset={offset} count={matching.length} setOffset={setOffset} unit="blueprint type counts"/>
  </details>;
}
function BlueprintComparison({ result, typeId, kind }: { result: BlueprintResult; typeId: number; kind: BlueprintKind }) {
  const [requested, setOffset] = useState(0);
  const { records, combinations, runs } = useMemo(() => compareBlueprintEfficiency(result.blueprints, typeId, kind), [result, typeId, kind]);
  const name = useMemo(() => result.typeCounts.find(row => row.typeId === typeId)?.name, [result, typeId]);
  if (!records) return <p role="status">No matching records for type {typeId} · {labels[kind]} in this response. Choose a current row to compare.</p>;
  const offset = tableOffset(requested, combinations.length);
  return <div className="overview-card">
    <h4>{name} · Type {typeId} · {labels[kind]}</h4>
    <p>{records.toLocaleString()} matching {records === 1 ? 'record' : 'records'} in {isCollection(result) ? 'the accepted blueprint collection' : 'this returned blueprint page'}. A combination appears when no matching record improves one efficiency without reducing the other.</p>
    {runs && <dl className="overview-metrics">
      <div><dt>Fewest remaining copy runs</dt><dd>{runs.minimum.toLocaleString()}</dd></div>
      <div><dt>Median remaining copy runs</dt><dd>{runs.median}</dd></div>
      <div><dt>Most remaining copy runs</dt><dd>{runs.maximum.toLocaleString()}</dd></div>
    </dl>}
    <div className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Efficiency combinations">
      <table className="workspace-table"><caption>Efficiency combinations {offset + 1}–{Math.min(offset + 100, combinations.length)} of {combinations.length}</caption>
        <thead><tr><th scope="col">Material efficiency</th><th scope="col">Time efficiency</th><th scope="col">Records with both levels</th></tr></thead>
        <tbody>{combinations.slice(offset, offset + 100).map(row => <tr key={row.material}><th scope="row">{row.material}</th><td>{row.time}</td><td>{row.records.toLocaleString()}</td></tr>)}</tbody>
      </table>
    </div>
    {combinations.length > 100 && <Pagination offset={offset} count={combinations.length} setOffset={setOffset} unit="efficiency combinations"/>}
  </div>;
}
export default function BlueprintAnalyticsPanel({ characters, openConnections }: { characters: Character[]; openConnections: () => void }) {
  const [characterId, setCharacterId] = useState(characters[0]?.characterId ?? 0), [entity, setEntity] = useState<'character' | 'corporation'>('character');
  const read = useAnalyticsRead<BlueprintResult>();
  const { result, busy } = read;
  const [reconciliation, setReconciliation] = useState<BlueprintReconciliation | null>(null), [progress, setProgress] = useState<BlueprintReconciliationProgress | null>(null), [error, setError] = useState(''), [signedOut, setSignedOut] = useState(false);
  const [query, setQuery] = useState(''), [kind, setKind] = useState('all'), [sort, setSort] = useState('name'), [requested, setOffset] = useState(0);
  const [comparison, setComparison] = useState<Pick<BlueprintAnalytics['blueprints'][number], 'typeId' | 'kind'> | null>(null);
  const comparisonHeading = useRef<HTMLHeadingElement>(null);
  const [generation, setGeneration] = useState(0);
  function resetExplorers() {
    setGeneration(value => value + 1);
    setQuery(''); setKind('all'); setOffset(0); setComparison(null);
  }
  function clear() { read.clear(); setReconciliation(null); setProgress(null); setError(''); setSignedOut(false); resetExplorers(); }
  async function load(page = 1, refresh = false) {
    const controller = read.begin(refresh, clear);
    if (!controller) return;
    try {
      const value = entity === 'corporation'
        ? await blueprintReconciliationRequest({ characterId }, { signal: controller.signal, onProgress: next => { if (read.owns(controller)) setProgress(next); } })
        : await blueprintAnalyticsRequest({ characterId, entity: 'character', page }, controller.signal);
      if (read.owns(controller)) {
        if ('assetsOnly' in value) {
          // Either source can be the only one with accepted pages.
          if (refresh && value.corporationId !== reconciliation?.corporationId) resetExplorers();
          setReconciliation(value);
          read.publish(controller, value.blueprints);
        } else read.publish(controller, value);
      }
    } catch (failure) {
      if (!read.owns(controller)) return;
      if (refresh) clear(); setError((failure as Error).message); setSignedOut(failure instanceof ConnectionResponseError && failure.status === 401);
    } finally { if (read.finish(controller)) setProgress(null); }
  }
  const collection = result && isCollection(result) ? result : null, single = result && !isCollection(result) ? result : null;
  const term = query.trim().toLowerCase();
  // The client validates that each type has one label shared by its records and type counts.
  const byName = useMemo(() => [...(result?.blueprints ?? [])].sort((a, b) =>
    a.name.localeCompare(b.name) || a.typeId - b.typeId || a.row - b.row), [result]);
  // Keep the accepted name and row order for ties. Searches and kind filters
  // can then take a subset without sorting the whole collection again.
  const ordered = useMemo(() => {
    if (sort === 'material') return [...byName].sort((a, b) => b.materialEfficiency - a.materialEfficiency);
    if (sort === 'time') return [...byName].sort((a, b) => b.timeEfficiency - a.timeEfficiency);
    return byName;
  }, [byName, sort]);
  const matching = useMemo(() => {
    if (!result || (!term && kind === 'all')) return ordered;
    const ids = term ? new Set(result.typeCounts.filter(row =>
      `${row.name} ${row.typeId}`.toLowerCase().includes(term)).map(row => row.typeId)) : null;
    return ordered.filter(row => (kind === 'all' || kind === row.kind) && (!ids || ids.has(row.typeId)));
  }, [ordered, result, term, kind]);
  const offset = tableOffset(requested, matching.length), shown = matching.slice(offset, offset + 100);
  if (!characters.length) return <section className="panel"><h2>Blueprint analytics</h2><p>Connect a character to explore its blueprint composition and reported efficiency.</p><button className="button secondary" onClick={openConnections}>Set up a connection</button></section>;
  return <section aria-labelledby="blueprint-analytics-heading"><div className="overview-heading"><div><p className="eyebrow">BLUEPRINT LIBRARY · READ ONLY</p><h2 id="blueprint-analytics-heading">Blueprint analytics</h2></div><button className="small" onClick={openConnections}>Manage connections</button></div>
    <div className="overview-controls"><div><label htmlFor="blueprint-analytics-character">Character</label><select id="blueprint-analytics-character" value={characterId} onChange={event => { clear(); setCharacterId(Number(event.target.value)); }}>{characters.map(character => <option key={character.characterId} value={character.characterId}>{character.name}</option>)}</select></div><div><label htmlFor="blueprint-analytics-entity">Blueprint owner</label><select id="blueprint-analytics-entity" value={entity} onChange={event => { clear(); setEntity(event.target.value as 'character' | 'corporation'); }}><option value="character">Selected character</option><option value="corporation">Character’s corporation</option></select></div><button className="button secondary" disabled={busy} onClick={() => void load()}>{busy ? 'Loading blueprints…' : entity === 'corporation' ? result ? 'Refresh corporation blueprint charts' : 'Load corporation blueprint charts' : result ? 'Refresh first blueprint page' : 'Load blueprint analytics'}</button>{busy && <button className="small" onClick={() => read.cancelPending(clear)}>Cancel</button>}</div>
    <p className="overview-hint">{entity === 'corporation' ? 'Each load reads corporation blueprint pages and corporation asset pages within the limits, then compares their accepted records. Assets can reveal additional blueprint items, but not their research levels or remaining runs. ' : 'One blueprint page for the selected character. '}Charts count records; an original-stack record may contain several originals. Units and finite copy runs stay per row. No production capacity, material stock, value or job availability is inferred.</p>
    <EveRefresh data={reconciliation ?? result} busy={busy} error={error}
      onRefresh={() => result ? load(single?.coverage.page ?? 1, true) : undefined} cancel={read.cancel}/>
    {error && <div className="alert" role="alert">{error}{signedOut && <p><a href="/signin-with-chatgpt?return_to=%2F" target="_top">Sign in with ChatGPT</a></p>}</div>}
    <p className="overview-state" role="status">{busy ? entity === 'corporation' ? 'Collecting and comparing corporation blueprints and assets…' : 'Reading the selected blueprint page…' : reconciliation ? reconciliation.message : result ? result.message : 'Choose a blueprint owner, then load analytics.'}</p>
    {busy && entity === 'corporation' && <BlueprintReconciliationProgressView value={progress}/>}
    {reconciliation && <BlueprintReconciliationPanel key={generation} result={reconciliation}/>}
    {collection && <div className="analytics-section"><h3>Blueprint endpoint research charts</h3><p className="overview-hint">The following charts and rows use the accepted blueprint endpoint records only. Assets-only items appear above with unknown research metadata; they are not included in these efficiency or kind distributions.</p></div>}
    {result && <><div className="overview-coverage"><strong>{result.entity === 'corporation' ? 'Selected corporation blueprints' : 'Selected character blueprints'}</strong><span>{collection ? `Read ${collection.coverage.pagesRead} of ${collection.coverage.pagesExpected ?? 'unknown'} reported pages · ${collection.coverage.uniqueRecords.toLocaleString()} unique records` : single ? `Page ${single.coverage.page} of ${single.coverage.pages ?? 'unknown'} · ${single.summary === null ? 'Unknown returned record count' : `${single.coverage.rows} records`}` : ''}</span><span>{collection ? collection.coverage.kind === 'all_reported_pages' ? 'All reported API pages read' : collection.coverage.kind === 'unknown' ? 'Coverage is uncertain' : collection.coverage.kind === 'partial' ? 'Partial collection' : 'Unavailable' : result.coverage.kind.replaceAll('_', ' ')}</span></div>
      {collection && <div className="overview-card analytics-section"><h3>Collection coverage</h3><p>{stopLabels[collection.coverage.stopReason]}{collection.coverage.failedPage !== null ? ` (page ${collection.coverage.failedPage})` : ''}. Snapshot consistency: {collection.coverage.consistency}.</p><p>{collection.coverage.rowsReceived.toLocaleString()} records received in accepted pages; {collection.coverage.uniqueRecords.toLocaleString()} unique records; {collection.coverage.duplicateRecords.toLocaleString()} duplicates omitted.</p><p className="overview-hint">Reading every advertised API page does not prove a complete owned library. EVE can limit available records or omit blueprints in password-protected containers. Changing cached pages can also omit or repeat items.</p>{collection.coverage.providerCeilingPossible && <p className="alert" role="note">Possible EVE provider ceiling: at least 25,000 records were returned. ESI has historically limited corporation blueprints at that threshold; additional owned blueprints may be absent even after every reported page is read.</p>}{collection.coverage.kind !== 'all_reported_pages' && collection.summary && <p className="overview-hint">Charts show only the accepted unique records below. This collection must not be treated as the whole corporation library.</p>}</div>}
      {result.summary ? <><article className="overview-card analytics-section"><h3>{collection ? 'Blueprint endpoint records' : 'Returned blueprint page'}</h3><dl className="overview-metrics"><div><dt>Blueprint records</dt><dd>{result.summary.records.toLocaleString()}</dd></div><div><dt>Distinct blueprint types</dt><dd>{result.summary.types.toLocaleString()}</dd></div><div><dt>Original records</dt><dd>{result.summary.originalRecords.toLocaleString()}</dd></div><div><dt>Copy records</dt><dd>{result.summary.copyRecords.toLocaleString()}</dd></div><div><dt>Original-stack records</dt><dd>{result.summary.originalStackRecords.toLocaleString()}</dd></div><div><dt>Unmapped public type records</dt><dd>{result.summary.unknownTypeRecords.toLocaleString()}</dd></div></dl></article>
      <div className="overview-cards"><article className="overview-card"><h3>Blueprint composition</h3><RecordDonut title="Blueprint records by kind" unit="records" rows={result.kindCounts.map(row => ({ label: labels[row.kind], count: row.count }))}/></article><article className="overview-card"><h3>Most represented types</h3><CountBars title="Top 12 blueprint types by records" unit="records" rows={result.typeCounts.slice(0, 12).map(row => ({ label: `${row.name} · ${row.typeId}`, value: row.records }))}/><TypeCounts key={generation} values={result.typeCounts}/></article></div>
      <div className="overview-cards"><Efficiency key={`material:${generation}`} title="Material efficiency" values={result.materialEfficiencyCounts}/><Efficiency key={`time:${generation}`} title="Time efficiency" values={result.timeEfficiencyCounts}/></div>
      <article className="overview-card analytics-section"><h3>Browse blueprint records</h3><div className="overview-controls operations-filters"><div><label htmlFor="blueprint-analytics-search">{collection ? 'Filter collected blueprints' : 'Filter blueprints in this page'}</label><input id="blueprint-analytics-search" type="search" maxLength={200} placeholder="Blueprint type name or ID" value={query} onChange={event => { setQuery(event.target.value); setOffset(0); }}/></div><div><label htmlFor="blueprint-analytics-kind">Blueprint kind</label><select id="blueprint-analytics-kind" value={kind} onChange={event => { setKind(event.target.value); setOffset(0); }}><option value="all">All returned kinds</option><option value="original">Originals</option><option value="copy">Copies</option><option value="original_stack">Original stacks</option></select></div><div><label htmlFor="blueprint-analytics-sort">Sort blueprint records</label><select id="blueprint-analytics-sort" value={sort} onChange={event => { setSort(event.target.value); setOffset(0); }}><option value="name">Type name</option><option value="material">Highest material efficiency</option><option value="time">Highest time efficiency</option></select></div></div><p className="overview-hint">Filters and sorting affect this table only; charts cover {collection ? 'all accepted unique records in this collection' : 'the full returned page'}. Row numbers refer only to this response. Original runs are unlimited; this does not mean unlimited concurrent jobs or immediately available blueprints.</p>
        <h4 tabIndex={-1} ref={comparisonHeading}>Compare efficiency by blueprint type and kind</h4>
        {comparison
          ? <BlueprintComparison key={generation + ':' + comparison.typeId + ':' + comparison.kind} result={result} {...comparison}/>
          : <p className="overview-hint">Choose Compare on a record to see efficiency trade-offs and, for copies, the range of remaining runs.</p>}
        <div className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Blueprint records"><table className="workspace-table"><caption>Matching blueprint records {matching.length ? offset + 1 : 0}–{offset + shown.length} of {matching.length}</caption><thead><tr><th scope="col">Response row</th><th scope="col">Blueprint type</th><th scope="col">Kind</th><th scope="col">Blueprint units</th><th scope="col">Material efficiency</th><th scope="col">Time efficiency</th><th scope="col">Copy runs / original</th><th scope="col">Comparison</th></tr></thead><tbody>{shown.map(row => <tr key={row.row}><td>{row.row}</td><th scope="row">{row.name}<br/><small>Type {row.typeId}{!row.catalogMapped && ' · Unmapped public type'}</small></th><td>{labels[row.kind]}</td><td>{row.units.toLocaleString()}</td><td>{row.materialEfficiency.toLocaleString()}</td><td>{row.timeEfficiency.toLocaleString()}</td><td>{row.copyRuns === null ? 'Unlimited (original)' : row.copyRuns.toLocaleString()}</td><td><button className="small" aria-label={`Compare ${row.name}, type ${row.typeId}, ${labels[row.kind]} records`} onClick={() => { setComparison({ typeId: row.typeId, kind: row.kind }); comparisonHeading.current?.focus(); }}>Compare</button></td></tr>)}</tbody></table></div><Pagination offset={offset} count={matching.length} setOffset={setOffset} unit="blueprint rows"/>
      </article></> : <p className="overview-state">Blueprint analytics is unavailable for this selection. No holdings or counts are inferred.{result.status === 'needs_permission' && <> <button className="small" onClick={openConnections}>Review access</button></>}</p>}
      {single && <div className="analytics-pagination">{single.coverage.previousPage !== null && <button className="small" disabled={busy} onClick={() => void load(single.coverage.previousPage!)}>Previous blueprint page</button>}{single.coverage.nextPage !== null && <button className="small" disabled={busy} onClick={() => void load(single.coverage.nextPage!)}>Next blueprint page</button>}{single.coverage.pageLimitReached && <p>The application page limit is reached; additional records may be outside this view.</p>}</div>}
      <details className="overview-freshness"><summary>Coverage &amp; source freshness</summary><p>Source: {result.freshness.state} · Fetched {utcTime(result.freshness.retrievedAt)}<br/>Cache expiry: {utcTime(result.freshness.cacheExpires)}<br/>Last modified: {utcTime(result.freshness.lastModified)}</p>{result.limitations.map((note, index) => <p key={index}>{note}</p>)}<p>Required read permission: <code>{result.scope}</code></p></details>
    </>}
  </section>;
}
