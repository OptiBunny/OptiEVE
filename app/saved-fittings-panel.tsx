'use client';
import EveRefresh from './eve-refresh';
import { useEffect, useLayoutEffect, useId, useMemo, useRef, useState } from 'react';
import { ConnectionResponseError, type Character } from './lib/connection-client';
import { savedFittingsRequest } from './lib/saved-fittings-client';
import type { SavedFittings, SavedFitting, SavedFittingType, FittingFlagGroup } from './lib/saved-fittings-types';
import { CountBars } from './analytics-charts';
import { utcTime } from './operations-charts';

const groupLabels: Record<FittingFlagGroup, string> = { high: 'High slot flags', medium: 'Medium slot flags', low: 'Low slot flags', rig: 'Rig slot flags', subsystem: 'Subsystem flags', service: 'Service slot flags', cargo: 'Cargo', drone_bay: 'Drone bay', fighter_bay: 'Fighter bay', invalid: 'Literal Invalid flag' };
function flagGroup(flag: string): FittingFlagGroup { return flag.startsWith('HiSlot') ? 'high' : flag.startsWith('MedSlot') ? 'medium' : flag.startsWith('LoSlot') ? 'low' : flag.startsWith('RigSlot') ? 'rig' : flag.startsWith('SubSystemSlot') ? 'subsystem' : flag.startsWith('ServiceSlot') ? 'service' : flag === 'Cargo' ? 'cargo' : flag === 'DroneBay' ? 'drone_bay' : flag === 'FighterBay' ? 'fighter_bay' : 'invalid'; }
function planName(row: SavedFitting) { return row.nameState === 'redacted' ? 'Name redacted' : row.name === '' ? 'Empty name' : row.name ?? 'Name unavailable'; }
function typeName(labels: Map<number, SavedFittingType>, typeId: number) { const row = labels.get(typeId); return `${row?.name ?? 'Type ' + typeId}${row?.nameTruncated ? ' (truncated)' : ''} · Type ${typeId}`; }
type TypeGroup = { typeId: number; fittings: number; itemRecords?: number };
export function FittingTypeGroups({ title, kind, rows, labels, select }: { title: string; kind: 'hull' | 'item'; rows: TypeGroup[]; labels: Map<number, SavedFittingType>; select: (typeId: number) => void }) {
  const [page, setPage] = useState(0), ranked = useMemo(() => [...rows].sort((a, b) => b.fittings - a.fittings || a.typeId - b.typeId), [rows]), bars = ranked.slice(0, 20), pages = Math.max(1, Math.ceil(ranked.length / 100)), current = Math.min(page, pages - 1), shown = ranked.slice(current * 100, (current + 1) * 100);
  return <article className="overview-card analytics-section"><CountBars title={`${title} · top ${bars.length} of ${rows.length} types`} unit="plans" rows={bars.map(row => ({ label: typeName(labels, row.typeId), value: row.fittings }))}/>
    <p className="overview-hint">{kind === 'hull' ? 'One count per saved plan, grouped by its reported ship or structure type. These are not owned ships.' : 'A type counts once per plan containing it, even when its item records repeat. Types overlap across plans; these counts are not a partition or quantity total.'} Charts always cover the full accepted response, ordered by plan count then type ID.</p>
    <div className="analytics-pagination">{bars.map(row => <button type="button" className="small" key={row.typeId} aria-label={`Filter ${kind} type ${row.typeId}`} onClick={() => select(row.typeId)}>{typeName(labels, row.typeId)} ({row.fittings})</button>)}</div>
    <details><summary>All {rows.length} {kind === 'hull' ? 'ship/structure' : 'item-presence'} groups · exact counts</summary><div className="workspace-table-scroll" tabIndex={0} role="region" aria-label={title + ' exact groups'}><table className="workspace-table"><caption>{title} · full response, page {current + 1} of {pages}</caption><thead><tr><th scope="col">Type</th><th scope="col">Saved plans</th>{kind === 'item' && <th scope="col">Item records</th>}<th scope="col">Local filter</th></tr></thead><tbody>{shown.map(row => <tr key={row.typeId}><th scope="row">{typeName(labels, row.typeId)}</th><td>{row.fittings}</td>{kind === 'item' && <td>{row.itemRecords}</td>}<td><button type="button" className="small" aria-label={`Show plans for ${kind} type ${row.typeId}`} onClick={() => select(row.typeId)}>Show matching plans</button></td></tr>)}</tbody></table></div><div className="analytics-pagination"><button type="button" className="small" disabled={current === 0} onClick={() => setPage(current - 1)}>Previous {kind} groups</button><span>Group page {current + 1} of {pages}</span><button type="button" className="small" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>Next {kind} groups</button></div></details>
  </article>;
}
export function FittingPlanItems({ fitting, labels }: { fitting: SavedFitting; labels: Map<number, SavedFittingType> }) {
  const [page, setPage] = useState(0), pages = Math.max(1, Math.ceil(fitting.items.length / 100)), current = Math.min(page, pages - 1), shown = fitting.items.slice(current * 100, (current + 1) * 100);
  const counts = (Object.keys(groupLabels) as FittingFlagGroup[]).map(key => ({ label: groupLabels[key], value: fitting.items.filter(row => flagGroup(row.flag) === key).length }));
  return <article className="overview-card analytics-section"><h3>Selected saved plan #{fitting.row}</h3><p>{planName(fitting)}{fitting.nameTruncated && ' (truncated)'} · {typeName(labels, fitting.shipTypeId)}</p><CountBars title="Reported item records by flag group · selected plan" unit="records" rows={counts}/>
    <p className="overview-hint">These are reported records, not occupied slots, capacity or fit validity. Duplicate records are retained. Signed quantities are shown exactly as reported and are never added across types. Literal Invalid is a provider flag, not our assessment of the plan.</p>
    <div className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Selected fitting item records"><table className="workspace-table"><caption>Selected plan item records · {fitting.items.length} returned, page {current + 1} of {pages}</caption><thead><tr><th scope="col">Response row</th><th scope="col">Type</th><th scope="col">Literal flag</th><th scope="col">Reported quantity</th></tr></thead><tbody>{shown.map(row => <tr key={row.row}><th scope="row">{row.row}</th><td>{typeName(labels, row.typeId)}</td><td>{row.flag}</td><td>{row.quantity}</td></tr>)}</tbody></table></div>
    {!fitting.items.length && <p>This saved plan has an accepted empty item list.</p>}<div className="analytics-pagination"><button type="button" className="small" disabled={current === 0} onClick={() => setPage(current - 1)}>Previous item records</button><span>Item page {current + 1} of {pages}</span><button type="button" className="small" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>Next item records</button></div>
  </article>;
}
function exactId(value: string) { return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null; }

export function SavedFittingsResults({ result, snapshot, isCurrent, canFilter = isCurrent }: {
  result: SavedFittings; snapshot: symbol; isCurrent: () => boolean; canFilter?: () => boolean;
}) {
  const id = useId(), [query, setQuery] = useState(''), [hull, setHull] = useState(''), [item, setItem] = useState(''), [page, setPage] = useState(0), [selectedRow, setSelectedRow] = useState<{ row: number; snapshot: symbol } | null>(null);
  const summary = result.summary;
  const labels = useMemo(() => new Map(result.types.map(row => [row.typeId, row])), [result.types]);
  const matching = useMemo(() => {
    const hullId = exactId(hull), itemId = exactId(item);
    const term = query.trim(), lower = term.toLowerCase(), native = term.toLocaleLowerCase();
    return result.fittings.filter(row => {
      if (hull && row.shipTypeId !== hullId) return false;
      if (item && !row.items.some(value => value.typeId === itemId)) return false;
      if (!term) return true;
      const label = `${row.name ?? ''} ${row.shipTypeId}`;
      return label.toLowerCase().includes(lower) || label.toLocaleLowerCase().includes(native);
    });
  }, [result.fittings, hull, item, query]);
  if (summary === null) return <p className="overview-state">Saved-plan and item-record counts are unavailable. No empty list or zero quantity is inferred.</p>;
  const selected = selectedRow && selectedRow.snapshot === snapshot ? matching.find(row => row.row === selectedRow.row) : undefined;
  const pages = Math.max(1, Math.ceil(matching.length / 100)), current = Math.min(page, pages - 1);
  const table = matching.slice(current * 100, (current + 1) * 100);
  function filter(kind: 'hull' | 'item', typeId: number) { if (!canFilter()) return; setQuery(''); setHull(kind === 'hull' ? String(typeId) : ''); setItem(kind === 'item' ? String(typeId) : ''); setPage(0); setSelectedRow(null); }
  function reset() { setQuery(''); setHull(''); setItem(''); setPage(0); setSelectedRow(null); }
  function inspect(row: number) { if (isCurrent() && matching.some(fitting => fitting.row === row)) setSelectedRow({ row, snapshot }); }
  return <>
    <article className="overview-card analytics-section"><h3>Full returned saved-fitting response</h3><dl className="overview-metrics"><div><dt>Saved plans</dt><dd>{summary.fittings}</dd></div><div><dt>Ship/structure types</dt><dd>{summary.shipTypes}</dd></div><div><dt>Item records</dt><dd>{summary.itemRecords}</dd></div><div><dt>Listed item types</dt><dd>{summary.itemTypes}</dd></div><div><dt>Empty item lists</dt><dd>{summary.emptyFittings}</dd></div><div><dt>Redacted / truncated names</dt><dd>{summary.redactedNames} / {summary.truncatedNames}</dd></div><div><dt>Unmapped ship / item types</dt><dd>{summary.unmappedShipTypes} / {summary.unmappedItemTypes}</dd></div></dl><p className="overview-hint">Saved plans do not establish equipment ownership, skills, fit validity, readiness, damage, capacity or value. There are no per-plan dates or history in this response.</p></article>
    <div className="overview-grid"><FittingTypeGroups title="Saved plans by ship/structure type" kind="hull" rows={result.hullCounts} labels={labels} select={typeId => filter('hull', typeId)}/><FittingTypeGroups title="Item types appearing in saved plans" kind="item" rows={result.itemPresence} labels={labels} select={typeId => filter('item', typeId)}/></div>
    <article className="overview-card analytics-section"><h3>Inspect saved plans</h3><div className="overview-controls operations-filters"><div><label htmlFor={id + '-query'}>Plan name or ship/structure type ID</label><input id={id + '-query'} type="search" maxLength={256} value={query} onChange={event => { setQuery(event.target.value); setPage(0); setSelectedRow(null); }}/></div><div><label htmlFor={id + '-hull'}>Exact ship/structure type ID</label><input id={id + '-hull'} inputMode="numeric" maxLength={16} value={hull} onChange={event => { setHull(event.target.value); setPage(0); setSelectedRow(null); }}/></div><div><label htmlFor={id + '-item'}>Exact listed item type ID</label><input id={id + '-item'} inputMode="numeric" maxLength={16} value={item} onChange={event => { setItem(event.target.value); setPage(0); setSelectedRow(null); }}/></div><button type="button" className="small" onClick={reset}>Reset fitting filters</button></div>
      <p role="status">{matching.length} matching plans of {summary.fittings} returned. Table shows {matching.length ? current * 100 + 1 : 0}–{Math.min((current + 1) * 100, matching.length)} in response order.</p>
      <div className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Filtered saved plans"><table className="workspace-table"><caption>Matching saved plans · response-local row numbers, not persistent fitting IDs</caption><thead><tr><th scope="col">Plan</th><th scope="col">Ship/structure type</th><th scope="col">Item records</th><th scope="col">Local inspection</th></tr></thead><tbody>{table.map(row => <tr key={row.row}><th scope="row">#{row.row} · {planName(row)}{row.nameTruncated && <small> (truncated)</small>}</th><td>{typeName(labels, row.shipTypeId)}</td><td>{row.items.length}</td><td><button type="button" className="small" aria-label={'Inspect saved plan row ' + row.row} onClick={() => inspect(row.row)}>Inspect plan</button></td></tr>)}</tbody></table></div>
      {!matching.length && <p>No returned plans match these local filters.</p>}<div className="analytics-pagination"><button type="button" className="small" disabled={current === 0} onClick={() => setPage(current - 1)}>Previous plans</button><span>Plan page {current + 1} of {pages}</span><button type="button" className="small" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}>Next plans</button></div><p className="overview-hint">Filters, group buttons, paging and plan inspection use this response only and make no request. Group buttons clear other filters. Loading again clears all local selections.</p>
    </article>
    {selected ? <FittingPlanItems key={selected.row} fitting={selected} labels={labels}/> : <p>Select a returned plan explicitly to inspect its item records. No plan is selected automatically.</p>}
  </>;
}
export default function SavedFittingsPanel({ characters, openConnections, initialCharacterId }: { characters: Character[]; openConnections: () => void; initialCharacterId?: number }) {
  const id = useId(), [characterId, setCharacterId] = useState(() => initialCharacterId === undefined ? characters[0]?.characterId ?? 0 : characters.some(row => row.characterId === initialCharacterId) ? initialCharacterId : 0);
  const [received, setResult] = useState<{ value: SavedFittings; snapshot: symbol } | null>(null), [pending, setPending] = useState<AbortController | null>(null), [feedbackContext, setFeedbackContext] = useState(''), [errorMessage, setError] = useState(''), [needsSignIn, setSignedOut] = useState(false), [generation, setGeneration] = useState(0);
  const request = useRef<AbortController | null>(null), accepted = useRef<symbol | null>(null), [acceptedContext, setAcceptedContext] = useState(''), mounted = useRef(true), currentGeneration = useRef(0), selection = useRef<{ value: string } | null>(null);
  const context = JSON.stringify([characterId, characters]);
  const busy = pending !== null && feedbackContext === context, error = feedbackContext === context ? errorMessage : '', signedOut = feedbackContext === context && needsSignIn;
  const [renderedContext, setRenderedContext] = useState({ value: context });
  if (renderedContext.value !== context) { setRenderedContext({ value: context }); setAcceptedContext(''); setResult(null); setFeedbackContext(context); setPending(null); setError(''); setSignedOut(false); }
  useLayoutEffect(() => { selection.current = renderedContext; return () => { if (selection.current !== renderedContext) return; selection.current = null; accepted.current = null; request.current?.abort(); request.current = null; }; }, [renderedContext]);
  const result = received !== null && acceptedContext === context ? received.value : null;
  const committed = useRef<typeof received>(null), reading = useRef(false);
  useLayoutEffect(() => { committed.current = received; }, [received]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; accepted.current = null; request.current?.abort(); }; }, []);
  function clear() { setFeedbackContext(context); request.current?.abort(); request.current = null; accepted.current = null; setAcceptedContext(''); setResult(null); setPending(null); setError(''); setSignedOut(false); setGeneration(++currentGeneration.current); }
  function cancel() {
    if (mounted.current && pending && pending === request.current && reading.current) clear();
  }
  async function load(refresh = false) {
    if (!mounted.current || selection.current !== renderedContext || !characters.some(row => row.characterId === characterId)) return;
    if (busy || (request.current && reading.current) || currentGeneration.current !== generation ||
        accepted.current !== (received?.snapshot ?? null)) return;
    if (!refresh) clear();
    const controller = new AbortController(); request.current = controller; reading.current = true; setPending(controller);
    try {
      const value = await savedFittingsRequest({ characterId }, controller.signal);
      if (mounted.current && selection.current === renderedContext && request.current === controller && !controller.signal.aborted) {
        // Row numbers are local to one response. Two responses can share the same timestamp.
        const snapshot = Symbol();
        accepted.current = snapshot;
        setAcceptedContext(context);
        setResult({ value, snapshot });
      }
    }
    catch (failure) { if (!mounted.current || selection.current !== renderedContext || request.current !== controller || controller.signal.aborted) return; if (refresh) clear(); setError((failure as Error).message); setSignedOut(failure instanceof ConnectionResponseError && failure.status === 401); }
    finally { if (mounted.current && selection.current === renderedContext && request.current === controller) { reading.current = false; setPending(null); } }
  }
  const ownsView = () => mounted.current && selection.current === renderedContext && currentGeneration.current === generation && result !== null;
  // Type IDs are stable across reads. Inspecting a row requires the accepted response.
  const canFilter = () => ownsView() && committed.current === received;
  const isCurrent = () => ownsView() && accepted.current === received?.snapshot;
  if (!characters.length) return <section className="panel"><h2>Saved fittings</h2><p>Connect a character to read saved fitting plans.</p><button type="button" className="button secondary" onClick={openConnections}>Set up a connection</button></section>;
  return <section aria-labelledby={id + '-heading'}><div className="overview-heading"><div><p className="eyebrow">SAVED FITTINGS · READ ONLY</p><h2 id={id + '-heading'}>Saved fittings</h2></div><button type="button" className="small" onClick={openConnections}>Manage connections</button></div>
    <div className="overview-controls"><div><label htmlFor={id + '-character'}>Character</label><select id={id + '-character'} value={characterId} onChange={event => { selection.current = null; setRenderedContext({ value: context }); clear(); setCharacterId(Number(event.target.value)); }}>{characterId === 0 && <option value={0}>Choose a connected character</option>}{characters.map(row => <option key={row.characterId} value={row.characterId}>{row.name}</option>)}</select></div><button type="button" className="button secondary" disabled={busy || !characters.some(row => row.characterId === characterId)} onClick={() => void load()}>{busy ? 'Loading saved fittings…' : result ? 'Refresh saved fittings' : 'Load saved fittings'}</button>{busy && <button type="button" className="small" onClick={cancel}>Cancel</button>}</div>
    <p className="overview-hint">Each load reads this character’s saved plans under its existing permission. It does not inspect assets, skills, prices or dogma, or save history.</p>
    <EveRefresh data={result} busy={busy} error={error}
      onRefresh={() => !busy && !reading.current && isCurrent() ? load(true) : undefined} cancel={() => request.current?.abort()}/>
    {error && <div className="alert" role="alert">{error}{signedOut && <p><a href="/signin-with-chatgpt?return_to=%2F" target="_top">Sign in with ChatGPT</a></p>}</div>}<p className="overview-state" role="status">{busy ? 'Reading the selected character’s saved plans…' : result ? result.message : 'Choose a character, then load saved fittings.'}</p>
    {result && received && <><div className="overview-coverage"><strong>Returned saved-fitting response</strong><span>{result.summary === null ? 'Saved-plan and item-record counts unavailable' : `${result.summary.fittings} saved plans · ${result.summary.itemRecords} item records`} · {result.status}</span></div><SavedFittingsResults key={generation} result={result} snapshot={received.snapshot} isCurrent={isCurrent} canFilter={canFilter}/>{result.status === 'needs_permission' && <button type="button" className="small" onClick={openConnections}>Review access</button>}
      <details className="overview-freshness"><summary>Coverage &amp; source freshness</summary><p>Source: {result.freshness.state} · Fetched {utcTime(result.freshness.retrievedAt)}<br/>Cache expiry: {utcTime(result.freshness.cacheExpires)}<br/>Source last modified: {utcTime(result.freshness.lastModified)}<br/>Assessed: {utcTime(result.generatedAt)}</p>{result.limitations.map((note, index) => <p key={index}>{note}</p>)}<p>Required saved read permission: <code>{result.scope}</code></p></details></>}
  </section>;
}
