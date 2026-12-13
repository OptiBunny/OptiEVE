'use client';
import { useLayoutEffect, useId, useMemo, useRef, useState } from 'react';
import useTablePagination from './use-table-pagination';
import type { InventoryAnalytics } from './lib/inventory-analytics-types';

export type InventoryTypeSort = 'records' | 'name';
type Filters = { query: string; category: string; group: string; type: string; offset: number };
const initial: Filters = { query: '', category: 'all', group: 'all', type: 'all', offset: 0 };
const key = (value: number | null) => value === null ? 'unmapped' : String(value);
const label = (name: string, value: number | null, kind: string) => `${name} · ${value === null ? 'unmapped ' + kind : kind + ' ' + value}`;

/** Local exploration of one validated asset page; quantities never cross type IDs. */
export default function InventoryTypeExplorer({ result, sort, onSort }: { result: InventoryAnalytics; sort: InventoryTypeSort; onSort: (sort: InventoryTypeSort) => void }) {
  const id = useId(), [filters, setFilters] = useState<Filters>(initial), mounted = useRef(true), current = useRef({ result, filters });
  useLayoutEffect(() => { current.current = { result, filters }; }, [result, filters]);
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const isCurrent = () => mounted.current && current.current.result === result && current.current.filters === filters;
  function change(next: Filters) { if (!isCurrent()) return false; current.current = { result, filters: next }; setFilters(next); }
  const { category: categoryKey, group: groupKey, type: typeKey } = filters;
  const needle = filters.query.trim().toLowerCase();
  // Page turns change only the visible rows. Cache the data and static options
  // separately from the event handlers, which must see the current filters.
  const { groups, subset, top, subsetRecords, categoryOptions, groupOptions, typeOptions } = useMemo(() => {
    const groups = result.groups.filter(group => categoryKey === 'all' || key(group.categoryId) === categoryKey);
    const subset = result.types.filter(type => (categoryKey === 'all' || key(type.categoryId) === categoryKey)
      && (groupKey === 'all' || key(type.groupId) === groupKey)
      && `${type.name} ${type.typeId} ${type.groupName} ${type.categoryName}`.toLowerCase().includes(needle));
    return {
      groups, subset,
      top: [...subset].sort((a, b) => b.records - a.records || a.typeId - b.typeId).slice(0, 12),
      subsetRecords: subset.reduce((sum, type) => sum + type.records, 0),
      categoryOptions: result.categories.map(category => <option key={key(category.categoryId)} value={key(category.categoryId)}>{label(category.name, category.categoryId, 'category')}</option>),
      groupOptions: groups.map(group => <option key={key(group.groupId)} value={key(group.groupId)}>{label(group.name, group.groupId, 'group')}</option>),
      typeOptions: subset.map(type => <option key={type.typeId} value={String(type.typeId)}>{label(type.name, type.typeId, 'type')}</option>),
    };
  }, [result, categoryKey, groupKey, needle]);
  const { matching, matchingRecords } = useMemo(() => {
    const matching = subset.filter(type => typeKey === 'all' || String(type.typeId) === typeKey);
    matching.sort((a, b) => sort === 'name' ? a.name.localeCompare(b.name) || a.typeId - b.typeId
      : b.records - a.records || a.name.localeCompare(b.name) || a.typeId - b.typeId);
    return { matching, matchingRecords: matching.reduce((sum, type) => sum + type.records, 0) };
  }, [subset, typeKey, sort]);
  const maximum = top[0]?.records ?? 0;
  const { table, shown, previous, next } = useTablePagination(matching, filters.offset, offset => change({ ...filters, offset }));
  const selectType = (value: string) => { if (value === 'all' || subset.some(type => String(type.typeId) === value)) change({ ...filters, type: value, offset: 0 }); };
  if (result.summary === null) return <article className="overview-card analytics-section"><h3>Inventory type evidence unavailable</h3><p>No type or record totals are inferred without an accepted asset page.</p></article>;
  return <article className="overview-card analytics-section" aria-label="Inventory item-type explorer"><h3>Browse item types</h3>
    <p className="overview-hint">Explore only this returned asset page. Category, exact group and search select the chart subset. A chart label or exact-type choice narrows the table only. Full-page composition, location charts and any public reference subtotal above remain unchanged.</p>
    <div className="overview-controls operations-filters"><div><label htmlFor={id + '-search'}>Filter types in this page</label><input id={id + '-search'} type="search" maxLength={200} placeholder="Type name, ID or group" value={filters.query} onChange={event => { if (event.target.value.length <= 200) change({ ...filters, query: event.target.value, type: 'all', offset: 0 }); }}/></div>
      <div><label htmlFor={id + '-category'}>Category</label><select id={id + '-category'} value={filters.category} onChange={event => { const value = event.target.value; if (value === 'all' || result.categories.some(category => key(category.categoryId) === value)) change({ ...filters, category: value, group: 'all', type: 'all', offset: 0 }); }}><option value="all">All returned categories</option>{categoryOptions}</select></div>
      <div><label htmlFor={id + '-group'}>Exact group</label><select id={id + '-group'} value={filters.group} onChange={event => { const value = event.target.value; if (value === 'all' || groups.some(group => key(group.groupId) === value)) change({ ...filters, group: value, type: 'all', offset: 0 }); }}><option value="all">All groups in selected category</option>{groupOptions}</select></div>
      <div><label htmlFor={id + '-type'}>Exact type in chart subset</label><select id={id + '-type'} value={filters.type} onChange={event => selectType(event.target.value)}><option value="all">All matching types</option>{typeOptions}</select></div>
      <div><label htmlFor={id + '-sort'}>Sort table types</label><select id={id + '-sort'} value={sort} onChange={event => { const value = event.target.value; if (isCurrent() && (value === 'records' || value === 'name')) { change({ ...filters, offset: 0 }); onSort(value); } }}><option value="records">Most asset records</option><option value="name">Type name</option></select></div>
      <button type="button" className="small" onClick={() => change({ ...initial })}>Reset type filters</button></div>
    <figure className="analytics-figure"><figcaption>Matching item types by returned asset records</figcaption><p>{subset.length} matching types represent {subsetRecords} returned records. Showing {top.length} of {subset.length} types; {subset.length - top.length} omitted from bars. All matching types remain available in the exact selector and table.</p>
      <div className="analytics-bars" role="group" aria-label="Matching inventory type record chart">{top.map(type => <div className="analytics-bar-row" key={type.typeId}><button type="button" className="small" aria-label={`Inspect ${type.name} · type ${type.typeId}`} aria-pressed={filters.type === String(type.typeId)} onClick={() => selectType(String(type.typeId))}>{label(type.name, type.typeId, 'type')}</button><svg viewBox="0 0 300 16" style={{ width: '100%', height: '16px' }} role="img" aria-label={`${type.records} returned asset records`}><title>{`${type.name} · type ${type.typeId}: ${type.records} returned asset records`}</title><rect x="0" y="3" width={maximum ? type.records / maximum * 300 : 0} height="10" fill="#81cbe8"/></svg><strong>{type.records.toLocaleString()} <small>records</small></strong></div>)}</div>
      {!subset.length && <p>{result.types.length ? 'No returned types match these local filters.' : 'This accepted page returned zero types and zero asset records.'} Other pages and unreturned holdings remain unknown.</p>}
    </figure>
    <p className="overview-hint">Charts sum returned asset records, not physical units or stacks. Quantities remain separate for each type; different types are never added together. No type-to-location membership, net worth, available sale quantity or complete storage hierarchy is inferred. Singleton and blueprint-copy counters retain their reported meanings and may overlap.</p>
    <p id={id + '-range'} role="status">{matching.length} matching table types of {result.types.length} returned types · {matchingRecords} matching returned records. Showing {matching.length ? filters.offset + 1 : 0}–{filters.offset + shown.length}. Type selection affects this table, not the chart subset.</p>
    <div ref={table} className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Inventory item types" aria-describedby={id + '-range'}><table className="workspace-table"><caption>Matching types {matching.length ? filters.offset + 1 : 0}–{filters.offset + shown.length} of {matching.length} · current asset page only</caption><thead><tr><th scope="col">Type</th><th scope="col">Group / category</th><th scope="col">Asset records</th><th scope="col">Quantity of this type</th><th scope="col">Singleton records</th><th scope="col">Copy / unknown copy status</th></tr></thead><tbody>{shown.map(type => <tr key={type.typeId}><th scope="row">{type.name}<br/><small>Type {type.typeId}</small></th><td>{label(type.groupName, type.groupId, 'group')}<br/><small>{label(type.categoryName, type.categoryId, 'category')}</small></td><td>{type.records.toLocaleString()}</td><td>{type.quantity.toLocaleString()}</td><td>{type.singletonRecords.toLocaleString()}</td><td>{type.blueprintCopyRecords} / {type.blueprintCopyUnknownRecords}</td></tr>)}</tbody></table></div>
    {!matching.length && subset.length > 0 && <p>No returned types match the exact-type choice.</p>}
    <div className="analytics-pagination"><button className="small" {...previous}>Previous type rows</button><button className="small" {...next}>Next type rows</button></div>
  </article>;
}
