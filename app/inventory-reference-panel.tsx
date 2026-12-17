'use client';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import useTablePagination from './use-table-pagination';
import type { InventoryReferenceAnalytics, InventoryReferenceState } from './lib/inventory-reference-types';
import { compareReferenceISK } from './lib/inventory-reference-client';
import { decimalMaximum, decimalWidth, formatISK } from './lib/analytics-client';
import { CountBars } from './analytics-charts';
import { utcTime } from './operations-charts';

const labels: Record<InventoryReferenceState, string> = { priced: 'Average price available', missing_price: 'Average price not listed', excluded_blueprint: 'Blueprint evidence excluded', excluded_unknown_type: 'Classification uncertain', price_unavailable: 'Price source unavailable' };
export default function InventoryReferencePanel({ result }: { result: InventoryReferenceAnalytics }) {
  const [query, setQuery] = useState(''), [state, setState] = useState('all'), [type, setType] = useState('all'), [requestedOffset, setOffset] = useState(0);
  const items = useMemo(() => new Map(result.inventory.types.map(item => [item.typeId, item])), [result]);
  const term = query.trim().toLowerCase();
  const matching = useMemo(() => result.types.filter(row => {
    if (state !== 'all' && state !== row.state || type !== 'all' && type !== String(row.typeId)) return false;
    if (!term) return true;
    const item = items.get(row.typeId)!;
    return `${item.name} ${row.typeId} ${item.categoryName}`.toLowerCase().includes(term);
  }), [result.types, items, state, type, term]);
  const options = useMemo(() => result.types.map(row =>
    <option key={row.typeId} value={row.typeId}>{items.get(row.typeId)!.name} · {row.typeId}</option>), [result.types, items]);
  const { pricedCount, top, maximum } = useMemo(() => {
    const priced = result.types.filter(row => row.state === 'priced');
    const top = priced.sort((a, b) => compareReferenceISK(b.referenceISK!, a.referenceISK!) || a.typeId - b.typeId).slice(0, 12);
    return { pricedCount: priced.length, top, maximum: decimalMaximum(top.map(row => row.referenceISK!)) };
  }, [result.types]);
  const offset = Math.min(requestedOffset, Math.max(0, Math.floor((matching.length - 1) / 100) * 100));
  const activeRows = useRef<typeof matching | null>(null);
  useLayoutEffect(() => {
    activeRows.current = matching;
    return () => { activeRows.current = null; };
  }, [matching]);
  const { table, shown, previous, next } = useTablePagination(matching, offset, target => {
    if (activeRows.current !== matching) return false;
    setOffset(target);
  });
  function reset() { setQuery(''); setState('all'); setType('all'); setOffset(0); }
  if (result.summary === null) return <article className="overview-card analytics-section" aria-label="Inventory reference subtotal"><h3>Inventory reference unavailable</h3><p>{result.message}</p><p>No reference subtotal is inferred without accepted inventory evidence.</p></article>;
  return <article className="overview-card analytics-section" aria-label="Inventory reference subtotal"><h3>Public average-price reference</h3><p>{result.message}</p><dl className="overview-metrics"><div><dt>Known reference subtotal (ISK)</dt><dd>{result.summary.referenceSubtotalISK === null ? 'Unknown — no priced types' : formatISK(result.summary.referenceSubtotalISK)}</dd></div><div><dt>Priced item types / returned types</dt><dd>{result.summary.pricedTypes} / {result.inventory.types.length}</dd></div><div><dt>Priced records / returned records</dt><dd>{result.summary.pricedRecords} / {result.inventory.coverage.records}</dd></div><div><dt>Priced types containing singletons</dt><dd>{result.summary.singletonBearingPricedTypes}</dd></div><div><dt>Reported zero average prices</dt><dd>{result.summary.zeroAveragePriceTypes}</dd></div></dl>
    <p className="overview-hint">This subtotal multiplies accepted per-type quantities by ESI’s global average-price reference. It is not net worth, a location-specific market quote, guaranteed resale proceeds or a complete inventory valuation. Singleton-bearing nonblueprints can contribute; this does not assess item condition, fittings or unique attributes. Blueprint evidence, uncertain classification and missing prices remain explicit. Different item quantities are never added together.</p>
    <CountBars title="Reference coverage by returned item type" unit="types" rows={result.coverage.map(row => ({ label: labels[row.state], value: row.types }))}/><div className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Inventory reference coverage"><table className="workspace-table"><caption>Coverage of {result.inventory.types.length} returned types and {result.inventory.coverage.records} returned asset records</caption><thead><tr><th scope="col">Reference evidence</th><th scope="col">Item types</th><th scope="col">Asset records</th></tr></thead><tbody>{result.coverage.map(row => <tr key={row.state}><th scope="row">{labels[row.state]}</th><td>{row.types}</td><td>{row.records}</td></tr>)}</tbody></table></div>
    <figure className="analytics-figure"><figcaption>Largest known per-type reference values</figcaption><p className="overview-hint">Showing {top.length} of {pricedCount} priced types; all returned types remain available below. Bars compare known reference values on one scale. Tiny nonzero amounts use a minimum-width marker; reported zero has no bar. Filters affect the type table only.</p><div className="cashflow-bars" tabIndex={0} role="region" aria-label="Known inventory reference values">{top.map(row => <div className="cashflow-row" key={row.typeId}><strong><button className="small" aria-label={`Show reference for ${items.get(row.typeId)!.name} · ${row.typeId}`} onClick={() => { reset(); setType(String(row.typeId)); }}>{items.get(row.typeId)!.name} · {row.typeId}</button></strong><div className="analytics-track" aria-hidden="true"><span style={{ width: (row.referenceISK === '0.00' ? 0 : Math.max(.2, decimalWidth(row.referenceISK!, maximum))) + '%' }}/></div><span>{formatISK(row.referenceISK!)} ISK</span></div>)}</div>{!pricedCount && <p>No priced item types in this returned page. Missing or excluded reference values are not zero.</p>}</figure>
    <h4>Reference values by item type</h4><div className="overview-controls operations-filters"><div><label htmlFor="inventory-reference-query">Find item type</label><input id="inventory-reference-query" type="search" maxLength={200} value={query} onChange={event => { setQuery(event.target.value); setOffset(0); }} placeholder="Type name, ID or category"/></div><div><label htmlFor="inventory-reference-state">Reference evidence</label><select id="inventory-reference-state" value={state} onChange={event => { setState(event.target.value); setOffset(0); }}><option value="all">All evidence states</option>{result.coverage.map(row => <option key={row.state} value={row.state}>{labels[row.state]} ({row.types} types)</option>)}</select></div><div><label htmlFor="inventory-reference-type">Exact item type</label><select id="inventory-reference-type" value={type} onChange={event => { setType(event.target.value); setOffset(0); }}><option value="all">All returned types</option>{options}</select></div><button className="small" onClick={reset}>Reset reference filters</button></div>
    <p role="status">{matching.length} matching types. Showing {matching.length ? offset + 1 : 0}–{offset + shown.length}. Subtotal and coverage above retain the full returned page.</p><div ref={table} className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Inventory reference type values"><table className="workspace-table"><caption>Reference types {matching.length ? offset + 1 : 0}–{offset + shown.length} of {matching.length} matches</caption><thead><tr><th scope="col">Item type</th><th scope="col">Evidence</th><th scope="col">Quantity of this type</th><th scope="col">Asset / singleton records</th><th scope="col">Public average (ISK per unit)</th><th scope="col">Reference value (ISK)</th></tr></thead><tbody>{shown.map(row => { const item = items.get(row.typeId)!; return <tr key={row.typeId}><th scope="row">{item.name}<br/><small>Type {row.typeId} · {item.categoryName}</small></th><td>{labels[row.state]}</td><td>{item.quantity.toLocaleString()}</td><td>{item.records} / {item.singletonRecords}</td><td>{row.averagePriceISK === null ? 'Not available' : formatISK(row.averagePriceISK)}</td><td>{row.referenceISK === null ? 'Not valued' : formatISK(row.referenceISK)}</td></tr>; })}</tbody></table></div>
    {!matching.length && <p>No returned item types match these reference filters.</p>}
    <div className="analytics-pagination">
      <button className="small" {...previous}>Previous 100 reference types</button>
      <button className="small" {...next}>Next 100 reference types</button>
    </div>
    <details className="overview-freshness"><summary>Independent inventory and price evidence</summary><p>Inventory source: {result.inventory.freshness.state} · Fetched {utcTime(result.inventory.freshness.retrievedAt)}<br/>Inventory cache expiry: {utcTime(result.inventory.freshness.cacheExpires)}</p><p>Public average prices: {result.prices.status === 'not_requested' ? 'Not requested — no eligible inventory types' : result.prices.status.replaceAll('_', ' ')} · {result.prices.freshness.state}<br/>Fetched: {utcTime(result.prices.freshness.retrievedAt)}<br/>Price cache expiry: {utcTime(result.prices.freshness.cacheExpires)}</p><p>{result.prices.message}</p><p>These feeds are cached independently. Their dates do not establish an atomic inventory and price snapshot.</p><p>{result.precisionPolicy}</p>{result.limitations.map((note, index) => <p key={index}>{note}</p>)}</details>
  </article>;
}
