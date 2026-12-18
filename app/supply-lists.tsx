import { useEffect, useMemo, useRef, useState } from 'react';
import { navigationAt, packLeg, validFreeSpace, validCargoValue } from './lib/supply-packing';
import { reportDeparture, type Transit } from './lib/supply-transit';
import { InTransit, MissingManifest, RouteReference } from './supply-transit';
import { supplyLocations } from './lib/supply-settings';
import { keyOf, money, quantity, siteName, sourceOf, unitCount, volume } from './lib/supply-labels';
import { DispatchHome, Outboxes, type Destination } from './supply-dispatch';
import { sortHauls, type HaulSort, type HaulColumn } from './lib/supply-sort';
import { supplyLegs } from './lib/supply-planner';
import type { SupplyCoverage, SupplyHaul, SupplyLeg, SupplyPlan, SupplyResult, SupplyUrgency } from './lib/supply-types';

// Zero is the read-only deadline while the parent verifies a replacement.
type Actions = { expires: number; canAct?: () => boolean };
type Props = Actions & { result: SupplyResult; plan: SupplyPlan; original: SupplyPlan; transit: Transit };
export type StockObservations = {
  scope: string;
  retain: number;
  history: { snapshot: number; time: number; counts: Map<number, number> }[];
};
type ObservationControls = {
  observations?: StockObservations;
  onObservations: (next: StockObservations) => void;
};
const lists = ['Start here', 'Outboxes', 'Hauling', 'Shopping', 'Surplus', 'Manufacturing'] as const;
export type SupplyList = typeof lists[number];
const levels: SupplyUrgency[] = ['Critical', 'High', 'Medium', 'Low'];
const coverageFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2, roundingMode: 'floor' });
const percent = (n: number | null) => n == null ? 'No factory target' : coverageFormat.format(n) + '% at factory';
const date = (v: string | number) => new Date(v).toLocaleString();
function quoteAge(asOf: string | undefined, generatedAt: string) {
  if (!asOf) return 'Sell quote time unknown';
  return 'Sell quote as of ' + date(asOf) + ' · ' + Math.max(0, Math.ceil((Date.parse(generatedAt) - Date.parse(asOf)) / 1000)) + ' s old at refresh';
}
const descriptions = {
  Shopping: ['Factory still short after incoming supply', 'Below 25%, factory covered', '25% to <100%, factory covered', '100%+ or no factory goal'],
  Hauling: ['Under 25%', '25% to <50%', '50% to <80%', '80% to <100% or outbound sales'],
  Manufacturing: ['Under 25%', '25% to <50%', '50% to <80%', '80%+ or reserves only'],
};

function Dot({ level }: { level: SupplyHaul['urgency'] }) {
  return <strong className="sm-dot" data-level={level}>{level}</strong>;
}

function Legend({ list, bands }: { list: keyof typeof descriptions; bands?: SupplyResult['selection']['priorityBands'] }) {
  const labels = bands && list !== 'Shopping' ? [
    'Under ' + bands.critical + '%', bands.critical + '% to <' + bands.high + '%',
    bands.high + '% to <' + bands.medium + '%',
    bands.medium + (list === 'Hauling' ? '% to <100% or outbound sales' : '%+ or reserves only'),
  ] : descriptions[list];
  return <div className="sm-legend">
    {levels.map((level, i) => <span key={level}><Dot level={level}/> {labels[i]}</span>)}
    {list === 'Hauling' && <>
      <span><Dot level="Storage replenishment"/> Take if passing, when space permits</span>
      <span>Consider a dedicated trip for Critical or High factory needs.</span>
      <span>✓ Stocked at 100%+ · no factory delivery</span>
    </>}
  </div>;
}

type CopyProps = Actions & { item: string; value: string | number | null; label: string };
// The open view can cross its deadline between render and a user action.
const expiredAtClick = (expires: number) => Date.now() >= expires;
function Copy(props: CopyProps) {
  // Keep the outcome, including a delayed clipboard response, with the
  // specific value the pilot copied.
  return <CopyButton key={JSON.stringify([props.label, props.item, props.value, props.expires === 0])} {...props}/>;
}
function CopyButton({ value, label, item, expires, canAct }: CopyProps) {
  const [status, setStatus] = useState('');
  const attempt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    attempt.current++;
    if (timer.current !== null) clearTimeout(timer.current);
  }, []);
  async function copy() {
    if (expiredAtClick(expires) || canAct?.() === false || value === null || value === 0) return;
    const current = ++attempt.current;
    if (timer.current !== null) clearTimeout(timer.current);
    setStatus('');
    try {
      await navigator.clipboard.writeText(String(value));
      if (attempt.current !== current || expiredAtClick(expires) || canAct?.() === false) return;
      setStatus('Copied');
      timer.current = setTimeout(() => {
        if (attempt.current === current) setStatus('');
      }, 2500);
    } catch {
      if (attempt.current === current) setStatus('Select the value to copy manually');
    }
  }
  const title = 'Copy ' + label + ' · ' + item;
  const action = label === 'loading list' ? 'Copy loading list' : title;
  return <button title={title} aria-live="polite" aria-label={status ? action + ' · ' + status : action}
    disabled={expires === 0 || value === null || value === 0} onClick={copy}>{status || 'Copy ' + label}</button>;
}

const numericColumns = [
  { key: 'units', label: 'Units' },
  { key: 'volume', label: 'Volume (m³)' }, { key: 'low', label: 'Market low (ISK)' },
  { key: 'density', label: 'ISK per m³' }, { key: 'total', label: 'Total ISK' },
] as const;
const columns: { key: HaulColumn; label: string }[] = [
  { key: 'name', label: 'Material' }, { key: 'priority', label: 'Priority' }, ...numericColumns,
];
const priorityOrder: HaulSort = { column: 'priority', descending: false };
type Ordering = { sort: HaulSort; setSort: (s: HaulSort) => void };

function PickupTable({ leg, result, expires, canAct, lines, sort, setSort }: Pick<Props, 'result'> & Actions & Ordering & {
  leg: SupplyLeg;
  lines?: ReturnType<typeof packLeg>['lines'];
}) {
  const title = lines ? 'Load now' : 'Available pickups';
  const { selection, evidence } = result;
  const rows = lines ? lines.filter(line => line.load).map(line => ({ row: line.row, units: line.load })) :
    leg.available.map(row => ({ row, units: row.quantity }));
  const display = sortHauls(rows, evidence.items, sort);
  const label = columns.find(c => c.key === sort.column)!.label;
  const direction = sort.column === 'name' ? sort.descending ? 'Z–A' : 'A–Z' : sort.descending ? 'Descending' : 'Ascending';
  const arrow = sort.descending ? '↓' : '↑';
  const choose = (column: HaulColumn) => setSort({ column, descending: column === sort.column && !sort.descending });
  if (!display.length) return null;
  return <section className="sm-pickups" aria-label={title + ' sorting'}>
    <div className="sm-bar">
      <b>{title}</b>
      <div className="sm-ordering">
        <span className="sm-order-label" role="status">{label} · {direction}</span>
        <button onClick={() => setSort(priorityOrder)}>Priority order</button>
      </div>
    </div>
    <p className="sm-caption">Hub {selection.marketStationId} · Lowest competing sell per unit · Gross value before fees</p>
    <div className="sm-sort-mobile">
      <label>Sort by<select value={sort.column} onChange={event => choose(event.target.value as HaulColumn)}>
        {columns.map(col => <option key={col.key} value={col.key}>{col.label}</option>)}
      </select></label>
      <button aria-label="Sort direction" title="Reverse the sort direction" onClick={() => choose(sort.column)}>
        {direction} <span aria-hidden="true">{arrow}</span>
      </button>
    </div>
    <table aria-label={title} className="sm-haul-table">
      <thead><tr>{columns.map(col => {
        const active = sort.column === col.key;
        return <th scope="col" key={col.key} data-col={col.key}
          aria-sort={active ? sort.descending ? 'descending' : 'ascending' : undefined}>
          <button onClick={() => choose(col.key)} aria-label={col.label}>
            {col.label} <span aria-hidden="true">{active ? arrow : '↕'}</span>
          </button>
        </th>;
      })}</tr></thead>
      <tbody>{display.map(entry => {
        const { row, units } = entry;
        const deliveries = Math.max(0, units - (row.quantity - row.deliveries));
        const source = sourceOf(row, result, units, deliveries);
        const partial = units < row.quantity;
        const extra = lines && !partial && rows[0].row !== row;
        return <tr key={keyOf(row)}>
          <th scope="row" data-col="name">
            <b>{row.name}</b>
            <div>{source}</div>
            <div>Final · {siteName(selection, row.to)}{row.purpose === 'local sale' && ' · Local sale'}</div>
            {partial && <span className="sm-fit">Partial load · {quantity(units)} of {quantity(row.quantity)}</span>}
            {extra && <span className="sm-fit">Fits in spare space</span>}
            <details><summary>Details & copy</summary>
              <p>{row.priority} · {percent(row.factoryPercent)}</p>
              <p>Unit volume · {entry.unitVolume}{entry.unitVolume !== 'Unknown' && ' m³'}</p>
              <p>{quoteAge(evidence.items.find(item => item.typeId === row.typeId)?.sellAsOf, evidence.generatedAt)}</p>
              {!lines && !selection.cargoLimitISK && <p>{row.trips === null ? 'Trips unknown' : quantity(row.trips) + ' trips alone at ' +
                volume(selection.capacityM3) + ' estimated capacity'}</p>}
              <div className="sm-actions">
                <Copy value={row.name} label="name" item={row.name} expires={expires} canAct={canAct}/>
                <Copy value={units} label={lines ? 'quantity' : 'available quantity'} item={row.name} expires={expires} canAct={canAct}/>
                <Copy value={entry.price} label="market low" item={row.name} expires={expires} canAct={canAct}/>
              </div>
            </details>
          </th>
          <td data-col="priority"><Dot level={row.urgency}/></td>
          {numericColumns.map(({ key, label }) => {
            const value = key === 'units' ? quantity(units) : entry[key];
            return <td key={key} data-col={key}>
              <span className="sm-cell-label">{label}</span>
              <span className={value === 'Unknown' ? 'sm-unknown' : undefined}>{value}</span>
            </td>;
          })}
        </tr>;
      })}</tbody>
    </table>
  </section>;
}

function Packing({ leg, result, expires, canAct, nav, sort, setSort, transit }: Pick<Props, 'result' | 'transit'> & Actions & Ordering & { leg: SupplyLeg; nav: Navigation }) {
  const limitISK = result.selection.cargoLimitISK;
  const match = leg.from === nav.dock;
  // A refresh alone cannot show whether incoming freight was unloaded.
  const reportedHere = transit.reports.some(r => r.from === leg.from || r.to === leg.from);
  const estimate = match && !reportedHere ? nav.hold : undefined;
  const offered = estimate?.freeM3 ?? null;
  const automatic = offered !== null && estimate?.basis === 'hull' && !estimate.assumedOnline && !estimate.older;
  const [manual, setManual] = useState<string | null>(null);
  const [reported, setReported] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [calculated, setCalculated] = useState(false);
  const free = manual ?? ((automatic || accepted) ? offered ?? '' : '');
  const aboardISK = reported ?? estimate?.aboardISK ?? '';
  const valid = validFreeSpace(free) && (!limitISK || validCargoValue(aboardISK));
  const ready = expires !== 0 && ((manual === null && reported === null) || calculated) && valid;
  const load = useMemo(() => ready ?
    packLeg(leg, result.evidence.items, free, limitISK ? { limitISK, aboardISK } : undefined) : null,
  [ready, leg, result.evidence.items, free, limitISK, aboardISK]);
  const dock = (id: number) => siteName(result.selection, id);
  const later = load?.lines.filter(line => line.left) ?? [];
  const observed = match && !reportedHere ? result.evidence.navigation?.hold : undefined;
  const oldest = result.evidence.items.flatMap(item => item.sellAsOf ? [item.sellAsOf] : []).sort()[0];
  const age = observed?.asOf ? Math.max(0, Math.round((Date.parse(result.evidence.generatedAt) - Date.parse(observed.asOf)) / 1000)) : null;
  function calculate() {
    if (valid && !expiredAtClick(expires) && canAct?.() !== false) setCalculated(true);
  }
  function reportLoad() {
    if (load?.clipboard && canAct?.() !== false) reportDeparture(transit, expires, leg, limitISK, load);
  }
  return <section className="sm-packing" aria-label="Load planner">
    {estimate && offered !== null ? <>
      <div className="sm-bar">
        <b>{estimate.older ? 'Older cargo estimate' : estimate.basis === 'profile' ? 'Profile estimate' : 'Ship estimate'}</b>
        <strong>{offered} m³ available</strong>
      </div>
      <p>{estimate.capacityM3} m³ capacity − {estimate.usedM3} m³ aboard · {estimate.reason}</p>
      {(manual !== null || !automatic && !accepted) && <button disabled={expires === 0} onClick={() => {
        if (!expiredAtClick(expires) && canAct?.() !== false) { setAccepted(true); setManual(null); setCalculated(false); }
      }}>Use estimate</button>}
    </> : <p>{reportedHere ? 'A trip was reported here. Check the next ship’s actual space and cargo before adding another pickup.' :
      !match ? 'This pickup differs from the verified dock. Check space at departure.' :
      observed?.basis === 'unknown' ? 'Check the hold in EVE before loading.' : observed ? 'Cargo estimate expired. Refresh or enter free space.' :
        'No complete matching ship inventory. Enter the free space shown in EVE.'}</p>}
    {observed?.asOf && observed.basis !== 'unknown' && <p className="sm-caption">Assets observed {date(observed.asOf)} · {age} s old at refresh
      {estimate?.older ? ' · Check for changes since this snapshot.' : ''}</p>}
    {limitISK && <div className="sm-limit">
      <div className="sm-bar"><b>Per ship · {money(limitISK)}</b><span>Planning limit only · no safety guarantee</span></div>
      <p>Hub {result.selection.marketStationId} · lowest competing sell per unit · {oldest ? 'Oldest quote · ' : ''}{quoteAge(oldest, result.evidence.generatedAt)}</p>
      <p>{reported !== null ? 'Manual value · confirm all cargo already aboard.' :
        estimate?.aboardISK != null ? 'Estimated from the matching ship and hub prices.' :
          'Value unknown. Confirm the full value already aboard, including unpriced items. Enter 0 only for an empty ship.'}</p>
    </div>}
    <div className="sm-actions">
      <label>Free cargo space (m³)<input disabled={expires === 0} autoComplete="off" inputMode="decimal" value={free} placeholder="Enter from EVE"
        maxLength={26} aria-invalid={!!free && !validFreeSpace(free)}
        onChange={event => { setManual(event.target.value); setCalculated(false); }}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); calculate(); } }}/></label>
      {limitISK && <label>Value already aboard (ISK)<input disabled={expires === 0} autoComplete="off" inputMode="decimal" maxLength={16}
        value={aboardISK} placeholder="Confirm total" aria-invalid={!!aboardISK && !validCargoValue(aboardISK)}
        onChange={event => { setReported(event.target.value); setCalculated(false); }}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); calculate(); } }}/></label>}
      <button className="sm-primary" onClick={calculate} disabled={expires === 0 || !valid}>Calculate load</button>
    </div>
    {limitISK && !!aboardISK && !validCargoValue(aboardISK) && <p role="alert">Use 0 to one trillion ISK with up to two decimals.</p>}
    {!!free && !validFreeSpace(free) ? <p role="alert">Use a nonnegative amount up to one trillion with at most 12 decimal places.</p> :
      <p className="sm-caption">{manual !== null ? 'Manual override · ' : ''}Enter remaining space to override. Cargo already aboard is counted once.</p>}
    {load && <div className="sm-packed" aria-live="polite">
      <div className="sm-bar">
        <b>Load now · {load.used} m³ used · {load.free} m³ free</b>
        {load.clipboard && <Copy key={load.clipboard} label="loading list" item={dock(leg.to)} value={load.clipboard} expires={expires} canAct={canAct}/>}
      </div>
      {load.budget && <p><b>{money(load.budget.loadISK)} to load · {money(load.budget.remainingISK)} remaining</b>
        {' · '}{money(aboardISK)} already aboard{load.budget.overLimit && ' · Already over limit. No additional cargo.'}</p>}
      {load.clipboard ? <p>Load at {dock(leg.from)} → {dock(leg.to)}. The list combines quantities by item for this leg.</p>
        : <p>{later.some(line => line.valueLimited) ? 'The next whole unit exceeds the remaining ISK limit.'
          : later.some(line => line.unpriced || line.volume === null) ? 'Check missing prices or unit volumes before loading.'
          : 'No confirmed whole unit fits this space.'}</p>}
      <PickupTable canAct={canAct} result={result} leg={leg} lines={load.lines} expires={expires} sort={sort} setSort={setSort}/>
      {!!load.clipboard && <details><summary>Plain text loading list</summary><pre>{load.clipboard}</pre></details>}
      {!!load.clipboard && <div className="sm-actions">
        <button onClick={reportLoad}>Report this load departed</button>
        <span>Only if these exact quantities left on this leg. Wait for the save confirmation before closing.</span>
      </div>}
      <p><b>{later.length ? 'Remaining at pickup' : 'All confirmed pickups fit.'}</b></p>
      {later.map(({ row, left, deliveries, volume: used, unpriced }) => <p key={keyOf(row)}>{quantity(left)} × {row.name} · {sourceOf(row, result, left, row.deliveries - deliveries)}
        {' · '}{dock(row.to)}{used === null ? ' · Unit volume unknown' : ''}{unpriced && ' · No dated hub price, held out'}</p>)}
    </div>}
  </section>;
}

type Navigation = ReturnType<typeof navigationAt>;
function Hauls(props: Props & { route?: Destination }) {
  const n = props.result.evidence.navigation;
  const [now, setNow] = useState(() => Date.now());
  const nav = navigationAt(n, now);
  useEffect(() => {
    const update = () => setNow(Date.now());
    if (!Number.isFinite(nav.expires)) return;
    const timer = setTimeout(update, Math.max(0, nav.expires - Date.now()) + 1);
    document.addEventListener('visibilitychange', update);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', update); };
  }, [nav.expires]);
  return <Routes key={[props.route?.from, props.route?.to].join('/')} {...props} nav={nav}/>;
}

function Routes({ result, plan, original, transit, expires, canAct, nav, route }: Props & { nav: Navigation; route?: Destination }) {
  const { selection: s, evidence } = result;
  const [sort, setSort] = useState<HaulSort>(priorityOrder);
  const [override, setPickup] = useState<number | null | undefined>(route?.from);
  const pickup = override === undefined ? nav.dock : override;
  const [skipStaging, setSkipStaging] = useState(false);
  const canSkip = pickup === s.factoryId && s.stagingId !== undefined &&
    original.hauling.some(h => h.from === s.factoryId && h.to === s.marketStationId && h.purpose !== 'local sale');
  const direct = skipStaging && canSkip;
  // Changing the table order cannot change the route, trip estimates or
  // packing order. Rebuild them only for a new plan or staging decision.
  const { legs, all } = useMemo(() => {
    const legs = supplyLegs(s, plan.hauling, direct);
    const all = plan.hauling === original.hauling ? legs : supplyLegs(s, original.hauling, direct);
    if (all !== legs) for (const ref of all) {
      if (!legs.some(l => l.from === ref.from && l.to === ref.to))
        legs.push({ ...ref, available: [], onward: [], volumeM3: 0, trips: null, spareM3: null, small: [] });
    }
    return { legs, all };
  }, [s, plan.hauling, original.hauling, direct]);
  const dock = (id: number) => siteName(s, id);
  const sites = new Set([...legs.map(leg => leg.from), ...supplyLocations(s)]);
  if (nav.dock) sites.add(nav.dock);
  const [next, setNext] = useState<number | null>(route?.to ?? null);
  function chooseLeg(from: number | null, to: number | null) {
    setPickup(from);
    setNext(to);
    if (from !== s.factoryId || to !== s.marketStationId) setSkipStaging(false);
  }
  const choices = legs.filter(l => l.from === pickup);
  // Only preselect the first direction when the pilot has not chosen one.
  // A refresh or a change to staging may remove a previously selected leg.
  const leg = next === null ? choices[0] : choices.find(l => l.to === next);
  const reference = leg && all.find(l => l.from === leg.from && l.to === leg.to);
  const back = leg && legs.find(other => other.from === leg.to && other.to === leg.from);
  const cargo = nav.ship ? evidence.items.filter(item => item.cargo) : [];
  const validUntil = Math.min(expires, nav.expires);
  return <section>
    <div className="sm-actions">
      <label>Docked at<select value={pickup ?? ''} onChange={event => chooseLeg(Number(event.target.value) || null, null)}>
        <option value="">Choose pickup site</option>
        {[...sites].map(id => <option key={id} value={id}>{dock(id)}{id === nav.dock && ' · detected'}</option>)}
      </select></label>
      <label>Next stop<select value={leg?.to ?? ''} disabled={!choices.length} onChange={event => chooseLeg(pickup, Number(event.target.value))}>
        {!leg && <option value="" disabled>{next === null ? 'No route selected' : 'Choose another stop'}</option>}
        {choices.map(l => <option key={l.to} value={l.to}>{dock(l.to)} · {l.available.length ? volume(l.volumeM3) : 'No pickup'}</option>)}
      </select></label>
    </div>
    {canSkip &&
      <label className="sm-check"><input type="checkbox" checked={direct} onChange={event => {
        setSkipStaging(event.target.checked); setNext(event.target.checked ? s.marketStationId : s.stagingId!);
      }}/>Go directly to the hub for this trip · skip staging {s.stagingId}</label>}
    <p className="sm-caption">{nav.dock ? 'EVE location · ' + dock(nav.dock) : nav.status === 'undocked' ? 'Undocked' :
      evidence.navigation?.locationExpires ? 'Location expired' : 'Location unavailable'}
      {nav.locationExpires && ' · valid until ' + date(nav.locationExpires)}
      {pickup && pickup !== nav.dock ? ' · Manual pickup' : !pickup && ' · Select a pickup manually'}
      {nav.ship ? ' · ' + (evidence.navigation?.shipName ?? 'Ship') + ' #' + nav.ship + ' until ' + date(nav.shipExpires!) : ' · Ship unverified'}</p>
    {nav.dock && nav.ship && evidence.navigation?.hold?.basis === 'unknown' && <p className="sm-caption">
      {evidence.navigation.hold.reason}{evidence.navigation.hold.asOf && ' · Assets observed ' + date(evidence.navigation.hold.asOf)}
    </p>}
    {leg && !!leg.available.length && <Packing canAct={canAct} sort={sort} setSort={setSort} nav={nav} transit={transit}
      key={[leg.from, leg.to, direct, transit.reports.length, nav.dock, nav.ship, evidence.generatedAt].join('/')} leg={leg} result={result} expires={validUntil}/>}
    {pickup && !leg && (next === null ? <p>No pickup confirmed at this site. Choose another origin to plan ahead.</p> :
      <p role="status">{dock(pickup)} → {dock(next)} is no longer available. Select another route before loading.</p>)}
    {!!cargo.length && <details><summary>Last observed in this ship · excluded from pickups</summary>
      <p>Personal asset snapshot of tracked items only. Current quantities, destination and free space are unknown.</p>
      {cargo.map(item => <p key={item.typeId}>{item.name} × {quantity(item.cargo!.quantity)} · {date(item.cargo!.asOf)}</p>)}
    </details>}
    {leg && <article key={leg.from + '/' + leg.to}>
      <div className="sm-bar"><b>{dock(leg.from)} → {dock(leg.to)}</b><strong>Pickup total · {volume(leg.volumeM3)}</strong></div>
      {!leg.available.length && <p>No pickup confirmed in this direction.</p>}
      <PickupTable canAct={canAct} result={result} leg={leg} expires={validUntil} sort={sort} setSort={setSort}/>
      {reference && !!reference.available.length && <RouteReference leg={reference} result={result}/>}
      {!transit.reports.some(r => !r.manifest && r.from === leg.from && r.to === leg.to) &&
        <fieldset disabled={validUntil === 0}>
          <MissingManifest key={leg.from + '/' + leg.to} leg={leg} result={result} transit={transit} expires={validUntil}/>
        </fieldset>}
      {leg.trips !== null && leg.spareM3 !== null && !s.cargoLimitISK && <details><summary>Estimated trips at profile capacity</summary>
        <p>{quantity(leg.trips)} {leg.trips === 1 ? 'trip' : 'trips'} starting each load with {volume(s.capacityM3)} free.
          The last load leaves {volume(leg.spareM3)}.
          {leg.small.length > 0 && ' Pickups that fit alongside other cargo include ' +
            [...new Set(leg.small.map(row => row.name))].join(', ') + '.'}</p>
      </details>}
      {!!leg.onward.length && <div className="sm-onward">
        <strong>Proposed onward freight · excluded from pickup total</strong>
        {leg.onward.map(row => <p key={keyOf(row)}>
          <Dot level={row.urgency}/> {row.name} × {quantity(row.quantity)} · {volume(row.volumeM3)} · Final {dock(row.to)}.
          Awaiting arrival from {dock(row.from)}.
        </p>)}
      </div>}
      <div className="sm-return"><b>Return to {dock(leg.from)}</b>
        {back?.available.length ? <>
          <span> · {volume(back.volumeM3)}</span>
          {back.available.map(row => <p key={keyOf(row)}><Dot level={row.urgency}/> {row.name} × {quantity(row.quantity)} · {volume(row.volumeM3)} · {sourceOf(row, result)} · Final {dock(row.to)}</p>)}
          <button onClick={() => chooseLeg(back.from, back.to)}>Plan return load</button>
        </> : ' · No return pickup confirmed.'}
      </div>
    </article>}
    <details><summary>All routes · {legs.length} directions</summary>
      <p>Only confirmed physical pickups count. Recheck after arrival. A missing stack cannot establish transit or consumption.</p>
      {legs.map(l => <button key={l.from + '/' + l.to} className="sm-route" onClick={() => chooseLeg(l.from, l.to)}>
        {dock(l.from)} → {dock(l.to)} · {l.available.length ? volume(l.volumeM3) : 'No pickup confirmed'}
      </button>)}
    </details>
  </section>;
}

function upperLimit(limit: SupplyCoverage['factoryMax']) {
  if (!limit) return null;
  return <p>Factory upper limit · {limit.unit === 'units' ? unitCount(Number(limit.amount)) : money(limit.amount)}
    {limit.manual ? ' · Material override' : ' · Profile default'} · Retain {quantity(limit.keep)} units before commitments</p>;
}

function Surplus({ result: { evidence, selection }, plan, expires, canAct, target }: Props & { target?: number }) {
  const config = selection.surplus;
  if (!config) return <p>Enable Surplus in Edit setup to check the upper limit and local listings.</p>;
  const site = config.saleStationId ?? selection.factoryId;
  return <section aria-label="Surplus">
    <p>Default limit {money(config.thresholdISK)} per type · actionable first, then highest factory value.</p>
    {!plan.surplus.length && <p>No confirmed excess above the upper limit.</p>}
    {plan.surplus.map(row => {
      const item = evidence.items.find(m => m.typeId === row.typeId)!;
      const sale = row.action === 'Sell locally', storage = row.action === 'Haul to storage';
      return <article key={row.typeId} tabIndex={-1} data-selected={target === row.typeId} id={'dispatch-Surplus-' + row.typeId}>
        <div className="sm-bar"><b>{row.name}</b>{storage ? <Dot level="Storage replenishment"/> : <strong>{row.action}</strong>}</div>
        {upperLimit(plan.coverage.find(c => c.typeId === row.typeId)?.factoryMax)}
        {sale && <p>{site === selection.factoryId ? 'List at factory ' : 'Move to local station and list at '}{site}
          {' · '}{quantity(row.quantity)} × {money(item.localSellISK ?? null)} · Gross {money(row.grossISK)}</p>}
        {storage && <p>Move {quantity(row.quantity)} from factory {selection.factoryId} to storage {row.storageId}.</p>}
        {row.action === 'Haul to market' && <p>Move {quantity(row.quantity)} from factory {selection.factoryId}
          {selection.stagingId && ' via ' + selection.stagingId} to market {selection.marketStationId}.</p>}
        <p>{row.reason}</p>
        <div className="sm-actions">
          <Copy value={row.name} label="name" item={row.name} expires={expires} canAct={canAct}/>
          {sale && <Copy value={item.localSellISK ?? null} label="price" item={row.name} expires={expires} canAct={canAct}/>}
          {!!row.quantity && <Copy value={row.quantity} label="quantity" item={row.name} expires={expires} canAct={canAct}/>}
        </div>
        <details><summary>Factory value {money(row.valueISK)} · Protected {quantity(row.protectedUnits)}</summary>
          <p>Working stock {quantity(row.onHand)} × {money(selection.pricingBasis === 'buy' ? item.highestBuy : item.lowestSell)}
            {' · '}{selection.pricingBasis === 'buy' ? 'Highest buy' : 'Lowest sell'} at market station {selection.marketStationId}</p>
          <p>Available surplus {quantity(row.available)} · Held for reassessment {quantity(row.remaining)}</p>
          {item.recipe && <p>Own sell order in system {config.factorySystemId} · {item.ownLocalSell == null ? 'Unknown' : item.ownLocalSell ? 'Already listed' : 'None found'}</p>}
        </details>
      </article>;
    })}
    <details><summary>How surplus is calculated</summary>
      <p>Keep the larger of the working target and the upper limit rounded up to whole units at the selected planning price.
        Add commitments once. Exclude storage, staged cargo, deliveries, jobs and transit. A new local order rounds down
        at the selected local price under the {money(config.orderCapISK)} gross cap.</p>
    </details>
  </section>;
}

function Products({ result, plan, expires, canAct }: Props) {
  const { selection: s, evidence } = result;
  return <section aria-label="Finished goods for the trade hub">
    <h3>Finished goods for the trade hub · {s.marketStationId}</h3>
    {!plan.finished.length && <p>Choose Make and set Product use to finished goods or dual use in Edit setup.</p>}
    {plan.finished.map(row => {
      const item = evidence.items.find(m => m.typeId === row.typeId)!;
      const product = item.product;
      const loads = plan.hauling.filter(h => h.typeId === row.typeId && h.to === s.marketStationId && h.priority === 'Surplus');
      return <article key={row.typeId}>
        <div className="sm-bar"><b>{row.name}</b><strong>At hub {quantity(row.atHub)}</strong></div>
        <p>{row.reason}</p>
        {loads.map(h => <p key={keyOf(h)}>{siteName(s, h.from)} · {sourceOf(h, result)} · {unitCount(h.quantity)} · {volume(h.volumeM3)}
          {s.stagingId && h.from === s.factoryId ? ' · Direct or via ' + siteName(s, s.stagingId) : ''} → {siteName(s, s.marketStationId)}</p>)}
        <p>Hub sell {money(item.lowestSell)} · Own listed units {quantity(product?.hubListed ?? null)} · Pending output {quantity(product?.pending ?? null)}</p>
        <div className="sm-actions">
          <Copy value={row.name} label="name" item={row.name} expires={expires} canAct={canAct}/>
          <Copy value={item.lowestSell} label="hub price" item={row.name} expires={expires} canAct={canAct}/>
          {loads.map(h => <Copy key={keyOf(h)} value={h.quantity} label={'quantity at ' + h.from + (h.division ? ' · division ' + h.division : '')} item={row.name} expires={expires} canAct={canAct}/>)}
        </div>
        <details><summary>Evidence & stock by site</summary>
          <p>Delivered output {quantity(product?.delivered ?? null)} · Protected {quantity(row.protectedUnits)} · Active input {product?.activeInput == null ? 'Unknown' : product.activeInput ? 'Yes' : 'No'}</p>
          <p>Delivery records establish production history. Only physical stock is available for pickup.</p>
          {item.stock.map(stock => <p key={stock.locationId}>{siteName(s, stock.locationId)} · Working {quantity(stock.available)}
            {stock.freight?.map(f => <span key={f.division}> · Staged in division {f.division} × {quantity(f.quantity)}</span>)}</p>)}
        </details>
      </article>;
    })}
  </section>;
}

// A manual observation is useful for comparison, never evidence of a sale,
// transfer or job start. Keep only the selected free totals in this view.
function Usage({ result: { evidence, selection }, plan, transit, expires, observations, onObservations }: Props & ObservationControls) {
  const scope = JSON.stringify([evidence.binding, selection]);
  const { retain, history } = observations?.scope === scope ? observations : { retain: 1, history: [] };
  const settings = selection.forecast!;
  const rows = plan.coverage.filter(c => c.forecast);
  function capture() {
    if (expiredAtClick(expires) || transit.reports.length || transit.snapshot === history[0]?.snapshot) return;
    const time = Date.parse(evidence.generatedAt);
    const counts = new Map<number, number>();
    for (const c of rows) if (c.factoryAvailable !== null) counts.set(c.typeId, c.factoryAvailable);
    if (counts.size) onObservations({ scope, retain, history: [{ snapshot: transit.snapshot, time, counts }, ...history].slice(0, retain) });
  }
  return <details>
    <summary>Consumption estimates · {settings.windowDays} days · {rows.filter(c => c.forecast?.applied).length} applied</summary>
    <p>Factory job starts in the selected window, counted once. Coverage uses free stock after planned demand.
      Inbound supply and unconfirmed trips are excluded from days remaining.</p>
    <p>Average daily use × (days of cover + {settings.leadDays} days of lead time) plus {settings.safetyPercent}% safety stock.
      Manual ceilings and site bands take precedence. Check recorded job coverage before relying on an estimate.</p>
    <div className="sm-actions">
      <label>Keep observations<select disabled={expires === 0} value={retain} onChange={event => {
        const n = Number(event.target.value);
        if ([1, 5, 10].includes(n)) onObservations({ scope, retain: n, history: history.slice(0, n) });
      }}>{[1, 5, 10].map(n => <option key={n} value={n}>Last {n}</option>)}</select></label>
      <button onClick={capture} disabled={expires === 0 || !!transit.reports.length || transit.snapshot === history[0]?.snapshot ||
        !rows.some(c => c.factoryAvailable !== null)}>Record free stock</button>
      <button disabled={expires === 0 || !history.length} onClick={() => onObservations({ scope, retain, history: [] })}>Clear observations</button>
    </div>
    <p>Manual comparisons only. Observations stay in this open plan and clear when you leave it.
      Stock changes alone do not prove consumption. Reconcile departures before recording.</p>
    {rows.map(c => {
      const usage = evidence.items.find(m => m.typeId === c.typeId)?.usage;
      const f = c.forecast!;
      return <article key={c.typeId}>
        <div className="sm-bar"><b>{c.name}</b><strong>{transit.reports.length ? 'Reconcile trips first' : f.remainingDays === null ?
          'Days remaining unknown' : 'About ' + coverageFormat.format(f.remainingDays) + ' days left'}</strong></div>
        <p>{quantity(usage?.starts ?? null)} {usage?.starts === 1 ? 'start' : 'starts'} · Estimated use {quantity(usage?.units ?? null)} units · {money(f.valueISK)}
          {usage?.units != null && ' · ' + coverageFormat.format(usage.units / settings.windowDays) + ' units/day'}</p>
        <p>Suggested stock · Factory {quantity(f.factory)} · Per stocked reserve {quantity(f.reserve)} · {f.reason}</p>
        <p>{usage?.reason}</p>
        {history.map(h => h.counts.has(c.typeId) && <p key={h.snapshot}>Recorded {date(h.time)} · {quantity(h.counts.get(c.typeId)!)} free at factory</p>)}
      </article>;
    })}
  </details>;
}

function Coverage({ result: { evidence, selection }, plan }: Props) {
  const deferred = plan.coverage.flatMap(c => (c.deferredTransfers ?? []).map(move => ({ c, move })));
  const markers = plan.coverage.filter(c => c.markerSites?.length);
  return <>
    {!!deferred.length && <details className="sm-warnings">
      <summary>Deferred reserve transfers · {deferred.length}</summary>
      <p>These units count toward the destination’s needs but stay at pickup until the transfer qualifies.
        The uncovered gap excludes these units and precedes orders and jobs.</p>
      {deferred.map(({ c, move }) => <p key={[c.typeId, move.from, move.to].join('/')}>
        <b>{c.name}</b> · {siteName(selection, move.from)} → {siteName(selection, move.to)} · {unitCount(move.quantity)}
        {' · '}{move.valueISK === null ? 'Market price unavailable' : money(move.valueISK)} · Minimum {money(move.minimumISK ?? selection.minimumTransferISK ?? null)}
        {move.to === selection.factoryId && <> · Factory {quantity(c.factoryAvailable)} free · {quantity(c.factoryShort)} uncovered</>}
      </p>)}
    </details>}
    {!!markers.length && <details>
      <summary>Effectively out · {markers.length} {markers.length === 1 ? 'material' : 'materials'} with markers</summary>
      {markers.map(c => <p key={c.typeId}><b>{c.name}</b> · {c.markerSites!.map(id => siteName(selection, id)).join(', ')}
        {' · '}1 eligible unit physically present per site · Effectively out · 0 available for replenishment</p>)}
    </details>}
    <details>
    <summary>Stock, shortages & calculations · {plan.coverage.length} materials</summary>
    <p>Free factory stock excludes held units. Coverage uses free stock after outstanding needs, before transfers, divided by the factory target.
      A zero target uses outstanding demand instead. ISK targets divide by the
      {selection.pricingBasis === 'buy' ? ' highest competing buy' : ' lowest competing sell'} at station {selection.marketStationId}.
      Targets round up. Refill ceilings round down.
      Factory and reserve gaps include proposed and deferred transfers. Net need also credits eligible orders and job output once.</p>
    <p>Transit and unexplained changes are unknown. This snapshot cannot confirm cargo movements, consumption or days remaining.
      Delivery hangars contain physical items. Open orders and jobs cannot be hauled.</p>
    {plan.coverage.map(c => {
      const item = evidence.items.find(i => i.typeId === c.typeId)!;
      const rule = selection.rules.find(r => r.typeIds.length === 1 && r.typeIds[0] === c.typeId)
        ?? selection.rules.find(r => r.typeIds.includes(c.typeId));
      return <article key={c.typeId}>
        <div className="sm-bar"><b>{c.name} · {c.policy}</b><strong>Net need {quantity(c.shortage)}</strong></div>
        <p>Factory {selection.factoryId} · {quantity(c.factoryAvailable)} free · {quantity(c.factoryTarget)} target · {quantity(c.factoryShort)} gap</p>
        {upperLimit(c.factoryMax)}
        {c.reorder !== undefined && <p>Refill below {quantity(c.reorder)} units after commitments.</p>}
        <p>Production {quantity(c.demand)} · Recipe inputs {quantity(c.ingredients)} · Upcoming {quantity(c.upcoming)} · Held {quantity(c.reserved)}</p>
        {c.reserves.map(s => <p key={s.locationId}>Reserve {s.locationId} · {quantity(s.available)} free · {s.band ?
          <>{rule?.purpose === 'finished' ? <>Storage ceiling {quantity(s.band.ceiling)} units · No replenishment</> :
            <>Refill below {quantity(s.band.minimum)} to {quantity(s.band.ceiling)} units · {s.band.triggered ? 'Refill triggered after allocations' : 'No routine refill'}</>}
            {' · '}{quantity(s.band.pending)} pending · {quantity(s.band.room)} space after transfers</> :
          <>{quantity(c.reserveTarget)} target</>} · {quantity(s.short)} gap</p>)}
        <p>Unfilled buys {quantity(c.pendingBuy)} · Job output {quantity(c.incoming)} · Lowest sell {money(item.lowestSell)} · Highest buy {money(item.highestBuy)}
          {item.marketExpires && ' · Quote expires ' + date(item.marketExpires)}</p>
        {rule?.purpose === 'finished' ? <p>Finished goods have no replenishment target. Planned inputs still count.</p>
          : rule?.unit === 'ISK' && <p>ISK goals · {money(rule.factory)} at factory · {money(rule.reserve)} per reserve</p>}
        {rule?.purpose && selection.marketStationId !== selection.factoryId &&
          <p>Hub orders and jobs are excluded from factory supply. At market station {selection.marketStationId}, only freight assigned to the factory counts.</p>}
        {item.stock.map(s => <div key={s.locationId}>
          <p>{siteName(selection, s.locationId)} · Working stock {quantity(s.available)}
            {c.markerSites?.includes(s.locationId) && ' · Effectively out · 0 available'}
            {s.working?.map(r => <span key={r.division}> · Division {r.division} × {quantity(r.quantity)}</span>)}
            {' · '}Deliveries {selection.deliveryIds.includes(s.locationId) ? quantity(s.deliveries) : 'excluded'} · Incoming jobs {quantity(s.incoming)}</p>
          {s.freight?.map(r => {
            const route = selection.freight!.find(f => f.siteId === s.locationId && f.division === r.division)!;
            return <p key={r.division}>{route.to === selection.factoryId ? 'Inbound' : 'Outbound'} · Division {r.division}
              {' × '}{quantity(r.quantity)} → {siteName(selection, route.to)}</p>;
          })}
        </div>)}
      </article>;
    })}
  </details></>;
}

export default function SupplyLists(props: Props & ObservationControls & { list: SupplyList; setList: (key: SupplyList) => void }) {
  const { result: { selection, evidence }, plan, expires, canAct, list, setList } = props;
  const [route, setRoute] = useState<Destination>();
  const [target, setTarget] = useState<number>();
  const tabs = useRef<HTMLDivElement>(null);
  function open(key: SupplyList, leg?: Destination, material?: number) {
    setRoute(leg); setTarget(material); setList(key);
    requestAnimationFrame(() => {
      const row = material && document.getElementById('dispatch-' + key + '-' + material);
      const focus = row || tabs.current?.querySelector<HTMLButtonElement>('[aria-pressed=true]');
      focus?.focus({ preventScroll: true });
      (row || tabs.current)?.scrollIntoView({ block: 'nearest' });
    });
  }

  return <div className="sm-results">
    <div ref={tabs} className="sm-tabs" role="group" aria-label="Industry dispatch">
      {lists.map(key => <button key={key} aria-pressed={key === list} onClick={() => open(key)}>{key}</button>)}
    </div>
    {list === 'Hauling' ? <fieldset disabled={expires === 0}><InTransit result={props.result} transit={props.transit}/></fieldset> :
      !!props.transit.reports.length && <p className="sm-caption">Reported departures are separate from inventory at refresh.
        {' '}<button onClick={() => open('Hauling')}>Review in transit</button></p>}
    {!!plan.issues.length && list !== 'Outboxes' && <details className="sm-warnings">
      <summary>Check before acting · {plan.issues.length} {plan.issues.length === 1 ? 'issue' : 'issues'}</summary>
      <ul>{plan.issues.map(issue => <li key={issue}>{issue}</li>)}</ul>
    </details>}
    {list === 'Start here' && <DispatchHome {...props} open={open}/>}
    {list === 'Outboxes' && <><Outboxes {...props} open={open}/><Products {...props}/></>}
    {(list === 'Shopping' || list === 'Manufacturing' || list === 'Hauling') && <Legend list={list} bands={selection.priorityBands}/>}
    {list === 'Shopping' && <>
      <div className="sm-budget">
        <span>Wallet <b>{money(evidence.walletISK)}</b></span><span>Allocated <b>{money(plan.allocatedISK)}</b></span>
        <span>Remaining <b>{money(plan.remainingISK)}</b></span>
      </div>
      {plan.shopping.map((row, i) => <article key={row.typeId} tabIndex={-1} data-selected={target === row.typeId} id={'dispatch-Shopping-' + row.typeId}>
        <div className="sm-bar"><b>{i + 1}. {row.name}</b><Dot level={row.urgency}/></div>
        <p>Proposed bid <strong>{money(row.bidISK)}</strong> · Lowest sell {money(row.lowestSell)} · {row.reason}</p>
        <p>Next lot <Dot level={row.nextLotUrgency}/> × {quantity(Math.min(row.quantity, row.lot))} · Total {quantity(Math.ceil(row.quantity / row.lot))} lots ({quantity(row.quantity)} units)
          {!!(row.quantity % row.lot) && ' · Final partial lot ' + unitCount(row.quantity % row.lot)}</p>
        <div className="sm-actions">
          <strong>{row.affordableLots === null ? 'Affordable quantity unknown' :
            'Affordable ' + quantity(row.affordableLots) + ' lots · ' + quantity(row.fundedQuantity) + ' units · ' + money(row.fundedISK)}</strong>
          <Copy value={row.name} label="name" item={row.name} expires={expires} canAct={canAct}/>
          <Copy value={row.bidISK} label="bid" item={row.name} expires={expires} canAct={canAct}/>
          <Copy value={row.fundedQuantity} label="quantity" item={row.name} expires={expires} canAct={canAct}/>
        </div>
        <details><summary>Allocation & fees · Station {selection.marketStationId}</summary>
          <p>{row.priority} · {percent(row.factoryPercent)} · Short {quantity(row.shortage)} units</p>
          <p>{quantity(row.factoryLots)} factory lots · {quantity(row.reserveLots)} reserve lots {row.reserveUrgency && <Dot level={row.reserveUrgency}/>}</p>
          <p>Best buy {money(row.highestBuy)} · Estimated broker fee {selection.feeBps / 100}% · Minimum {money(selection.minimumFeeISK)}</p>
          <p>Full fee {money(row.feeISK)} · Total {money(row.totalISK)}</p>
          <Copy value={row.lowestSell} label="lowest sell" item={row.name} expires={expires} canAct={canAct}/>
        </details>
      </article>)}
    </>}
    {list === 'Hauling' && <Hauls {...props} route={route}/>}
    {list === 'Manufacturing' && <>
      {plan.manufacturing.map((row, i) => <article key={row.typeId} tabIndex={-1} data-selected={target === row.typeId} id={'dispatch-Manufacturing-' + row.typeId}>
        <div className="sm-bar"><b>{i + 1}. {row.name}</b><Dot level={row.urgency}/></div>
        <p><strong>{quantity(row.runs)} runs → {quantity(row.output)} units</strong> · Blueprint {row.blueprint} · {row.reason}</p>
        <div className="sm-actions">
          <Copy value={row.name} label="name" item={row.name} expires={expires} canAct={canAct}/>
          <Copy value={row.runs} label="runs" item={row.name} expires={expires} canAct={canAct}/>
          <Copy value={row.output} label="output" item={row.name} expires={expires} canAct={canAct}/>
        </div>
        <details><summary>Inputs & blueprint</summary>
          <p>{row.priority} · {percent(row.factoryPercent)} · Short {quantity(row.shortage)} · Jobs incoming {quantity(row.incoming)}</p>
          <p>Blueprint {row.blueprintTypeId} · {row.blueprint}{row.blueprint === 'copy' &&
            ' · ' + (evidence.sources.some(s => s.label === selection.inventory + ' blueprint matches' && s.status === 'fresh')
              ? 'at least ' : '') + quantity(row.copyRuns) + ' copy runs'}</p>
          <p>Inputs · {row.inputs.map(r => quantity(r.quantity) + ' ' + r.name).join(' · ')}</p>
          <p>Check run limits, skills, material efficiency and facilities in EVE.</p>
        </details>
      </article>)}
    </>}
    {(list === 'Shopping' && !plan.shopping.length || list === 'Manufacturing' && !plan.manufacturing.length) &&
      <p>No confirmed tasks on this list. Check any missing evidence above.</p>}
    {list === 'Surplus' && <Surplus {...props} target={target}/>}
    {selection.forecast && <Usage {...props}/>}
    <Coverage {...props}/>
    <details><summary>Sources & freshness</summary>
      {evidence.sources.map((row, i) => <p key={i}>{row.label} · {expires === 0 && row.status === 'fresh'
        ? 'fresh at last check' : row.status} · {row.expires ? 'Expiry ' + date(row.expires) : 'Expiry unknown'}</p>)}
    </details>
  </div>;
}
