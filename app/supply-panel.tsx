'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Character } from './lib/connection-client';
import { fetchProfiles, fetchSupply, fetchSupplyRefresh, fetchTrips, searchSupply, SupplyClientError } from './lib/supply-client';
import EveRefresh from './eve-refresh';
import { checkSupplySettings, supplyAccess, type SupplyAction, type SupplyProfiles } from './lib/supply-settings';
import { planSupply } from './lib/supply-planner';
import { remainingPlan, type Departure } from './lib/supply-transit';
import { tripScope, type TripAction, type TripList, type TripScope } from './lib/supply-trip-data';
import type { SupplyRequest, SupplyRule, SupplyResult, SupplyPlan } from './lib/supply-types';
import SupplyLists, { type SupplyList } from './supply-lists';

type Props = {
  characters: Character[]; demo: boolean; openConnections: () => void;
  writes: TripWriteState[];
  setWrites: React.Dispatch<React.SetStateAction<TripWriteState[]>>;
};
type Rule = { [K in keyof SupplyRule]-?: string };
type Route = { siteId: string; division: string; to: string };
type Draft = { [K in Exclude<keyof SupplyRequest, 'characterId' | 'corporationId' | 'rules' | 'otherOwnedOrdersReviewed' | 'surplus' | 'freight'>
  | keyof NonNullable<SupplyRequest['surplus']>]-?: string };
type View = { result: SupplyResult; plan: SupplyPlan; expires: number; snapshot: number; trips: TripList; current: string[] };
type TripWrite = Exclude<TripAction, { operation: 'list' }>;
export type TripWriteState =
  | { action: TripWrite; failure?: string; retryable?: boolean }
  | { action: TripScope; confirmation: string };
const blank: Draft = { inventory: 'character', wallet: 'character', walletDivision: '1', hangarDivisions: '',
  factoryId: '', stagingId: '', marketStationId: '', marketRegionId: '', reserveIds: '', deliveryIds: '', pickupIds: '',
  feeBps: '', minimumFeeISK: '', capacityM3: '', cargoLimitISK: '', factoryRegionId: '', factorySystemId: '',
  thresholdISK: '2000000000', orderCapISK: '1000000000', saleStationId: '' };
const emptyRoute = { siteId: '', division: '', to: '' };
const rule: Rule = { typeIds: '', policy: 'buy', purpose: '', unit: 'units', demand: '0', upcoming: '0', reserved: '0', factory: '0', reserve: '0', lot: '1' };
const number = (s: string) => /^\d+$/.test(s) ? Number(s) : NaN;
const ids = (s: string) => s.trim() ? s.trim().split(/[,\s]+/).map(number) : [];
const message = (e: unknown) => e instanceof SupplyClientError ? e.message :
  e instanceof RangeError ? 'Reduce the quantities or check the recipe inputs.' : 'Unable to load Supply Manager. Try again.';
const empty = { characterId: 0, selected: null, profiles: [] };

function dispatchSources(s: SupplyRequest) {
  const owner = 'Corporation ' + s.corporationId;
  const divisions = (s.hangarDivisions?.length === 1 ? 'division ' : 'divisions ') + s.hangarDivisions?.join(', ');
  if (s.inventory === 'corporation' && s.wallet === 'corporation')
    return owner + ' · Stock ' + divisions + ' · Wallet division ' + s.walletDivision;
  const stock = s.inventory === 'corporation' ? owner + ' stock · Working ' + divisions : 'Personal stock';
  const wallet = s.wallet === 'corporation' ? owner + ' wallet · Division ' + s.walletDivision : 'Personal wallet';
  return stock + ' · ' + wallet;
}

function capacityText(value: number) {
  const [digits, exponent] = String(value).split('e-');
  return exponent ? '0.' + '0'.repeat(Number(exponent) - 1) + digits.replace('.', '') : digits;
}

function fittedCapacity(input: string) {
  if (!input) return null;
  if (!/^\d+(?:\.\d+)?$/.test(input)) return NaN;
  const [whole, fraction = ''] = input.split('.');
  const part = fraction.replace(/0+$/, '');
  const canonical = whole.replace(/^0+(?=\d)/, '') + (part ? '.' + part : '');
  // Profiles store a number. Reject a decimal that would round up to a
  // different load or lose precision when restored from the saved profile.
  const value = Number(input);
  return value > 0 && value <= 1e12 && part.length <= 12 && capacityText(value) === canonical ? value : NaN;
}

function requestFor(c: Character, fields: Draft, rows: Rule[], reviewed: boolean, surplus: boolean, routes: Route[]): SupplyRequest {
  return {
    characterId: c.characterId, corporationId: c.corporationId,
    inventory: fields.inventory as SupplyRequest['inventory'], wallet: fields.wallet as SupplyRequest['wallet'],
    ...(fields.inventory === 'corporation' ? { hangarDivisions: ids(fields.hangarDivisions) } : {}),
    ...(fields.inventory === 'corporation' && routes.length ? { freight: routes.map(r =>
      ({ siteId: number(r.siteId), division: number(r.division), to: number(r.to) })) } : {}),
    ...(fields.wallet === 'corporation' ? { walletDivision: number(fields.walletDivision) } : {}),
    factoryId: number(fields.factoryId), marketStationId: number(fields.marketStationId), marketRegionId: number(fields.marketRegionId),
    ...(fields.stagingId === '' ? {} : { stagingId: number(fields.stagingId) }),
    ...(surplus ? { surplus: {
      factoryRegionId: number(fields.factoryRegionId), factorySystemId: number(fields.factorySystemId),
      thresholdISK: fields.thresholdISK, orderCapISK: fields.orderCapISK,
      ...(fields.saleStationId ? { saleStationId: number(fields.saleStationId) } : {}),
    } } : {}),
    reserveIds: ids(fields.reserveIds), deliveryIds: ids(fields.deliveryIds), pickupIds: ids(fields.pickupIds),
    feeBps: number(fields.feeBps), minimumFeeISK: fields.minimumFeeISK,
    ...(fields.cargoLimitISK ? { cargoLimitISK: fields.cargoLimitISK } : {}),
    capacityM3: fittedCapacity(fields.capacityM3),
    otherOwnedOrdersReviewed: reviewed,
    rules: rows.map(r => ({ typeIds: ids(r.typeIds), policy: r.policy as SupplyRule['policy'], unit: r.unit as SupplyRule['unit'],
      ...(r.policy === 'make' && r.purpose ? { purpose: r.purpose as SupplyRule['purpose'] } : {}),
      factory: r.factory, reserve: r.reserve, demand: number(r.demand), upcoming: number(r.upcoming),
      reserved: number(r.reserved), lot: number(r.lot) })),
  };
}

function readFields<T extends Record<string, string>>(defaults: T, saved: object): T {
  return Object.fromEntries(Object.entries(defaults).map(([k, v]) => {
    const value: unknown = saved[k as keyof typeof saved];
    return [k, k === 'capacityM3' && typeof value === 'number' ? capacityText(value) : String(value ?? v)];
  })) as T;
}

function Materials({ rows, labels, update }: { rows: Rule[]; labels?: Record<number, string>; update: (next: Rule[]) => void }) {
  const entered = new Set(rows.flatMap(row => ids(row.typeIds)).filter(id => Number.isSafeInteger(id) && id > 0)).size;
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<{ typeId: number; name: string }[]>([]);
  const [names, setNames] = useState<Record<number, string>>({});
  const [status, setStatus] = useState('');
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function search() {
    pending.current?.abort();
    const current = pending.current = new AbortController();
    setStatus('Searching…');
    setResults([]);
    try {
      const items = await searchSupply(query.trim(), current.signal);
      if (current.signal.aborted) return;
      setResults(items);
      setStatus(items.length ? '' : 'No matches in the published catalog.');
    } catch (e) { if (!current.signal.aborted) setStatus(message(e)); }
  }
  return <section>
    <h3>02　Materials & targets</h3>
    <p className="sm-caption">{entered} distinct types entered · 24 per plan including Make ingredients.
      Shared ingredients and overrides count once.</p>
    <p>Search by name or enter type IDs. Group targets apply to each member. An individual rule replaces its group settings.
      Ingredients default to Buy. Use Buy for reaction products and a zero reserve for factory-only targets.</p>
    <div className="sm-actions">
      <label>Material name<input value={query} maxLength={100} onChange={e => {
        pending.current?.abort(); setQuery(e.target.value); setResults([]); setStatus('');
      }} onKeyDown={e => { if (e.key === 'Enter' && query.trim().length > 1) { e.preventDefault(); void search(); } }}/></label>
      <button disabled={query.trim().length < 2} onClick={search}>Search catalog</button>
      <button disabled={rows.length >= 48} onClick={() => update([...rows, rule])}>+ Add by ID or group</button>
    </div>
    <span role="status">{status}</span>
    {results.length > 0 && <div className="sm-matches">{results.map(item =>
      <button key={item.typeId} disabled={rows.length >= 48} onClick={() => {
        update([...rows, { ...rule, typeIds: String(item.typeId) }]);
        setNames({ ...names, [item.typeId]: item.name }); setResults([]); setQuery('');
      }}>+ {item.name} · {item.typeId}</button>)}</div>}
    {rows.map((r, i) => {
      const change = (k: keyof Rule, value: string) => update(rows.map((other, j) => i === j ? { ...r, [k]: value } : other));
      const field = (k: keyof Rule, label: string) => <label>{label}<input value={r[k]} maxLength={k === 'typeIds' ? 350 : 18}
        inputMode={k === 'typeIds' ? 'text' : 'decimal'} onChange={e => change(k, e.target.value)}/></label>;
      return <fieldset key={i} className="sm-rule">
        <legend>{'Rule ' + (i + 1)} · {ids(r.typeIds).map(id => names[id] || labels?.[id] || ('Type ' + id)).join(', ') || 'New material'}</legend>
        <div className="sm-fields">
          {field('typeIds', 'Type IDs')}
          <label>Policy<select value={r.policy} onChange={e => change('policy', e.target.value)}>
            <option value="buy">Buy</option><option value="make">Make</option><option value="ignore">Ignore</option></select></label>
          {r.policy === 'make' && <label>Product use<select value={r.purpose} onChange={e => change('purpose', e.target.value)}>
            <option value="">Production material</option><option value="finished">Finished goods for the trade hub</option>
            <option value="dual">Dual use · keep targets, export extra</option>
          </select></label>}
          <label>Target unit<select value={r.unit} onChange={e => change('unit', e.target.value)}>
            <option value="units">Units</option><option>ISK</option></select></label>
          {field('factory', 'Factory target')}{field('reserve', 'Per reserve')}{field('lot', 'Purchase lot')}
          {field('demand', 'Production need')}{field('upcoming', 'Upcoming need')}{field('reserved', 'Held at factory')}
          <button onClick={() => update(rows.filter((_, j) => j !== i))}>Remove rule</button>
        </div>
        {r.policy === 'make' && r.purpose && <p>Trade hub products use delivered job evidence and physical stock.
          {r.purpose === 'finished' ? ' Finished goods skip working targets. Choose dual use for production inputs.' :
            ' Dual use protects stock targets and production needs.'} Neither uses local sales or the surplus threshold.</p>}
      </fieldset>;
    })}
    <p>Targets are buffers after demand. Enter extra production needs, upcoming needs and physically held units separately.
      Exclude installed inputs and ingredients calculated by Make. Each reserve gets its own target. Lots and needs use whole units.</p>
  </section>;
}

export default function SupplyPanel({ characters, demo, openConnections, writes, setWrites }: Props) {
  const [list, setList] = useState<SupplyList>('Start here');
  const [routes, setRoutes] = useState<Route[]>([]);
  const [selected, setSelected] = useState(characters[0]?.characterId);
  const [profiles, setProfiles] = useState<SupplyProfiles>(empty);
  const [fields, setFields] = useState(blank);
  const [rows, setRows] = useState<Rule[]>([]);
  const [reviewed, setReviewed] = useState(false);
  const [surplus, setSurplus] = useState(false);
  const [name, setName] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [loading, setBusy] = useState(demo || !characters.length ? '' : 'Opening profiles…');
  const [notice, setNotice] = useState('');
  const [view, renderView] = useState<View | null>(null);
  const accepted = useRef<View | null>(null);
  const editing = useRef(false);
  const [expired, setExpired] = useState(false);
  const sequence = useRef(0);
  const writing = useRef(false);
  const [expanded, setExpanded] = useState(true);
  const reading = useRef<AbortController | null>(null);
  const [failed, setFailed] = useState(false);
  const pending = useRef<AbortController | null>(null);
  // A setup action belongs to the draft and confirmation that rendered it.
  // Invalidate immediately, even before React commits the next controls.
  const [setupKey, setSetupKey] = useState(() => Symbol());
  const activeSetup = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    activeSetup.current = setupKey;
    return () => { activeSetup.current = null; };
  }, [setupKey]);
  const retireSetup = useCallback(() => {
    activeSetup.current = null;
    setSetupKey(Symbol());
  }, []);
  const character = characters.find(c => c.characterId === selected);
  const status = writes.find(({ action }) => action.characterId === selected &&
    action.corporationId === character?.corporationId && action.inventory === fields.inventory);
  const write = status && !('confirmation' in status) ? status : undefined;
  const confirmation = status && 'confirmation' in status ? status.confirmation : '';
  const busy = loading || (write && !write.failure ?
    (write.action.operation === 'report' ? 'Saving departure… Keep OptiEVE open until saved.' : 'Clearing report…') : '');
  const activeIndex = profiles.profiles.findIndex(p => p.id === profiles.selected);
  const active = profiles.profiles[activeIndex];
  const selection = view?.result.selection;
  // Names can look identical after browser whitespace handling or Unicode shaping.
  // This number is only a display cue. Actions always use the saved ID and revision.
  const profileLabels = profiles.profiles.map((profile, index) => '#' + (index + 1) + ' · ' +
    (profile.settings ? profile.name + ' · Factory ' + profile.settings.factoryId : 'Unavailable profile'));
  const unavailable = !!active && !active.settings;
  // Timers and trip callbacks can still refer to the preceding render while
  // React commits a profile change, selective refresh or departure.
  const setView = useCallback((next: View | null) => {
    accepted.current = next;
    editing.current = false;
    renderView(next);
  }, []);
  function showSetup(open: boolean) {
    retireSetup();
    editing.current = open;
    if (open) reading.current?.abort();
    setExpanded(open);
  }
  function currentView() {
    return !!view && view === accepted.current && !editing.current;
  }
  function reset() {
    retireSetup();
    setFailed(false);
    if (confirmation) setWrites(all => all.filter(entry => entry !== status));
    setView(null); setConfirm(false); setNotice('');
  }
  const apply = useCallback((list: SupplyProfiles, c: Character, note: string) => {
    const profile = list.profiles.find(p => p.id === list.selected);
    const saved = profile?.settings;
    if (list.characterId !== c.characterId || (saved && !supplyAccess(saved, c))) throw new Error();
    retireSetup();
    setSelected(c.characterId); setProfiles(list); setReviewed(false); setConfirm(false);
    setSurplus(!!saved?.surplus);
    setRoutes(saved?.freight?.map(r => readFields(emptyRoute, r)) ?? []);
    setList('Start here');
    setFields(saved ? readFields(blank, { ...saved, ...saved.surplus }) : blank);
    setRows(saved ? saved.rules.map(r => readFields(rule, r)) : []);
    setName(saved ? profile!.name : ''); setView(null); setExpanded(!saved); setNotice(note);
  }, [retireSetup, setView]);

  useEffect(() => {
    if (demo || !characters.length) return;
    const controller = pending.current = new AbortController();
    fetchProfiles({ operation: 'list' }, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      const c = characters.find(row => row.characterId === result.characterId);
      if (!c) throw new Error();
      apply(result, c, result.selected ? 'Saved selection restored. Refresh to check access and stock.' : '');
    }).catch(() => {
      if (!controller.signal.aborted) setNotice('Could not restore saved profiles. You can still plan for this session.');
    }).finally(() => { if (!controller.signal.aborted) setBusy(''); });
    return () => { accepted.current = null; controller.abort(); pending.current?.abort(); };
  }, [characters, demo, apply]);

  if (!character || demo) return <section className="panel supply"><p className="sm-context">Supply Manager</p><h1>Industry dispatch</h1>
    {demo ? <>
      <p>The local preview uses sample data. To plan with your own inventory, connect a character in the Windows app or a hosted installation.</p>
      <a className="button secondary" href="/demo">Explore the synthetic manufacturing demo</a>
    </> : <>
      <p>Connect an EVE character to plan purchases, transfers and production. This workspace uses the character’s existing access.</p>
      <button onClick={openConnections}>Open connections</button>
    </>}</section>;

  function canSubmitSetup() {
    return activeSetup.current === setupKey && !busy && !write && !writing.current && !reading.current;
  }
  async function profilesAction(action: SupplyAction) {
    if (!canSubmitSetup()) return;
    pending.current?.abort();
    const controller = pending.current = new AbortController();
    const c = characters.find(row => row.characterId === action.characterId)!;
    reset(); setBusy('Updating profiles…');
    if (action.operation === 'list') apply({ ...empty, characterId: c.characterId }, c, '');
    try {
      const list = await fetchProfiles(action, controller.signal);
      if (!controller.signal.aborted) apply(list, c, action.operation === 'save' ? 'Profile saved.' :
        action.operation === 'delete' ? 'Profile deleted.' : '');
    } catch (e) {
      if (!controller.signal.aborted) {
        setNotice(message(e));
        if (e instanceof SupplyClientError && e.status === 422) setExpanded(true);
      }
    }
    finally { if (!controller.signal.aborted) setBusy(''); }
  }
  function run(action: 'refresh' | 'save' | 'new' | 'automatic') {
    if (action === 'automatic') {
      if (!currentView() || busy || write || writing.current || reading.current) return;
    } else if (!canSubmitSetup()) return;
    const prior = action === 'automatic' ? view : null;
    const s = prior?.result.selection ?? requestFor(character!, fields, rows, reviewed, surplus, routes);
    const problem = Number.isNaN(s.capacityM3)
      ? 'Enter a positive fitted capacity up to 1 trillion m³ with at most 12 decimal places. Use fewer digits if the value would round.'
      : checkSupplySettings(s);
    const allowed = !problem && supplyAccess(s, character);
    if (allowed && (action === 'save' || action === 'new')) {
      void profilesAction({ operation: 'save', name, settings: s, characterId: selected,
        ...(action === 'save' && active ? { id: active.id, revision: active.revision } : {}) });
      return;
    }
    if (prior) setNotice('');
    else reset();
    if (problem) { setNotice(problem); setExpanded(true); return; }
    if (!allowed) { setNotice('Check access to the selected inventory and wallet in Connections.'); return; }
    pending.current?.abort();
    const controller = reading.current = pending.current = new AbortController();
    const fail = (note: string) => { setView(null); setNotice(note); setFailed(true); };
    setBusy('Checking saved trips…');
    let restored = false;
    const request = { ...tripScope(s), operation: 'list' } as const;
    return fetchTrips(request, controller.signal).then(async trips => {
      if (controller.signal.aborted) return;
      if (prior && trips.revision !== prior.trips.revision) {
        fail('The connection or pending trips changed. Refresh the plan before loading cargo.');
        return;
      }
      restored = true;
      setBusy('Checking stock, orders, jobs and prices…');
      const { result, inventoryRead } = prior ? await fetchSupplyRefresh(prior.result, controller.signal)
        : { result: await fetchSupply(s, controller.signal), inventoryRead: true };
      if (controller.signal.aborted) return;
      // Another window can report a load while the stock reads are in flight.
      // The revision also binds this read to the same owner and connection.
      restored = false;
      setBusy('Verifying pending trips…');
      const verified = await fetchTrips(request, controller.signal);
      if (controller.signal.aborted) return;
      if (verified.revision !== trips.revision) {
        fail('Pending trips changed while stock was loading. Refresh the plan before loading cargo.');
        return;
      }
      restored = true;
      const { evidence } = result;
      const expires = Math.min(Date.parse(evidence.generatedAt) + 300000, ...evidence.sources
        .filter(row => row.status === 'fresh' && row.expires).map(row => Date.parse(row.expires!)));
      if (expires <= Date.now()) { fail('The snapshot has already expired. Please refresh.'); return; }
      // Only a new inventory observation can move a departure from the
      // current pick list to manual reconciliation against refreshed stock.
      const retained = !inventoryRead && prior;
      const snapshot = retained ? retained.snapshot : ++sequence.current;
      const current = retained ? retained.current : [];
      // The new plan is usable even when only the wallet deadline changed
      // and the physical inventory snapshot is still the same.
      setExpired(false);
      setView({ result, plan: planSupply(s, evidence), expires, snapshot, trips, current });
      setExpanded(false);
      if (trips.trips.length && !retained) setNotice('Restored pending trips. Check Hauling before loading.');
    }).catch(e => {
      if (!controller.signal.aborted && e instanceof SupplyClientError && e.status === 422) setExpanded(true);
      if (!controller.signal.aborted) fail(restored ? message(e) :
        'Could not verify pending trips. Recommendations are paused. Check access and choose Refresh plan to retry.');
    })
      .finally(() => {
        if (reading.current === controller) reading.current = null;
        if (pending.current === controller) setBusy('');
      });
  }
  const update = (key: keyof Draft, value: string) => {
    reset(); setFields({ ...fields, [key]: value });
    if (['inventory', 'wallet', 'factoryId', 'marketStationId', 'marketRegionId', 'factorySystemId', 'factoryRegionId', 'saleStationId'].includes(key))
      setReviewed(false);
  };
  function updateMaterials(next: Rule[]) {
    reset();
    if (reviewed && (next.length !== rows.length || next.some((row, i) =>
      row.typeIds !== rows[i].typeIds || row.policy !== rows[i].policy || row.purpose !== rows[i].purpose))) {
      setReviewed(false);
    }
    setRows(next);
  }
  const entry = (key: keyof Draft, label: string, placeholder = '') =>
    <label>{label}<input value={fields[key]} maxLength={160} placeholder={placeholder}
      onChange={e => update(key, e.target.value)}/></label>;
  const source = (key: 'inventory' | 'wallet', label: string, personal: string, corp: string) =>
    <label>{label}<select value={fields[key]} onChange={e => update(key, e.target.value)}>
      <option value="character" disabled={!character.scopes.includes(personal)}>Personal</option>
      <option value="corporation" disabled={!character.scopes.includes(corp)}>Corporation · {character.corporationId}</option>
    </select></label>;
  const time = (stamp: number | string) => new Date(stamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const reports = view ? view.trips.trips.map(trip => ({
    ...trip, snapshot: view.current.includes(trip.id) ? view.snapshot : 0,
  })) : [];
  async function changeTrip(action: TripWrite, recovering = false) {
    if (writing.current || (recovering ? write?.action !== action || !write.retryable : !!write)) return;
    writing.current = true;
    setWrites(all => [...all.filter(entry => entry !== status), { action }]);
    setNotice('');
    // Let an explicit save finish even if the user navigates away while
    // the app is running. A response can update only its original view.
    const signal = new AbortController().signal;
    try {
      let updated: TripList;
      if (recovering && action.operation === 'report') {
        const latest = await fetchTrips({ ...tripScope(action), operation: 'list' }, signal);
        // A lost reply can follow a committed write. Never rebase an old
        // report onto another connection or overwrite a competing edit.
        if (latest.trips.some(t => t.id === action.trip.id)) updated = latest;
        else if (latest.revision === action.revision) updated = await fetchTrips(action, signal);
        else throw new SupplyClientError('Pending trips changed. Refresh first.', 409);
      } else updated = await fetchTrips(action, signal);
      // The panel that started the request may be gone. Replace only this
      // pending write, dropping the manifest and revision on success.
      const confirmation = action.operation === 'report' ? 'Departure saved. Reopen with the same pilot, corporation and inventory to restore the hold.' : 'Report cleared.';
      setWrites(all => all.map(entry => entry.action === action ? { action: tripScope(action), confirmation } : entry));
      if (view && view === accepted.current && view.trips.revision === action.revision) {
        const current = action.operation === 'report' ? [...view.current, action.trip.id] :
          view.current.filter(id => id !== action.id);
        setView({ ...view, trips: updated, current });
      }
    } catch (error) {
      setView(null);
      let failure: string;
      let retryable = false;
      if (action.operation === 'report' && error instanceof SupplyClientError && [409, 413].includes(error.status)) {
        failure = error.status === 413 ?
          'Report too large or pending list full. Refresh and reconcile earlier trips before retrying. This hold was not saved.' :
          'The connection or trip list changed. Refresh and check pending departures before reporting this load again.';
      } else if (action.operation === 'report') {
        retryable = true;
        failure = 'Departure save unconfirmed. Keep OptiEVE open and retry before relying on this hold.';
      } else failure = 'Could not confirm removal. Refresh the plan to check which trips are still pending.';
      // A disconnect can already have discarded this operation. Never
      // restore it to a new connection when a late response arrives.
      setWrites(all => all.map(entry => entry.action === action ? { action, failure, retryable } : entry));
    } finally { writing.current = false; }
  }
  function report(entry: Departure) {
    if (!view || !currentView() || reading.current || expired) return;
    const { snapshot, ...payload } = entry;
    if (snapshot !== view.snapshot) return;
    void changeTrip({ ...tripScope(view.trips), operation: 'report', revision: view.trips.revision,
      trip: { ...payload, id: crypto.randomUUID() } });
  }
  function clear(entry: Departure) {
    if (!currentView() || reading.current) return;
    const trip = reports.find(row => row === entry);
    if (trip && view) void changeTrip({ ...tripScope(view.trips), operation: 'clear', revision: view.trips.revision, id: trip.id });
  }
  return <section className="panel supply" aria-label="Supply Manager">
    <div className="sm-heading">
      <div>
        <p className="sm-context">Supply Manager · <bdi>{character.name}</bdi>
          {active?.settings && <> · Profile #{activeIndex + 1} · <bdi>{active.name}</bdi></>}
          {selection && <> · Factory {selection.factoryId} · {dispatchSources(selection)}</>}
        </p>
        <h1>Industry dispatch</h1>
        <p className="sm-caption">{view ? 'Updated ' + time(view.result.evidence.generatedAt) + ' · Use by ' + time(view.expires) :
          'Refresh to check current stock and prices'} · Advisory only</p>
      </div>
      {view && !expanded && !busy && <div className="sm-actions">
        <button onClick={() => showSetup(true)}>Edit setup</button>
        <button className="sm-primary" onClick={() => run('refresh')}>Refresh plan</button>
      </div>}
    </div>
    <div role="status" className="sm-note">{busy || write?.failure || [confirmation, notice].filter(Boolean).join(' ')}</div>
    <EveRefresh data={view?.result.evidence} busy={!!busy} paused={expanded || !!write}
      validUntil={view?.expires} onExpire={() => {
        if (view && view.result === accepted.current?.result) setExpired(true);
      }}
      error={failed ? notice : ''} onRefresh={() => run('automatic')} cancel={() => reading.current?.abort()}/>
    {view && expired && !busy && !expanded &&
      <p role="status">Snapshot expired. Refresh the plan before using these quantities.</p>}
    <fieldset disabled={!!busy || !!write} hidden={!!view && !expanded || !!write?.failure}>
      <div className="sm-actions">
        <label>Character<select value={selected} onChange={e => profilesAction({ operation: 'list', characterId: Number(e.target.value) })}>
          {characters.map(c => <option key={c.characterId} value={c.characterId}>{c.name}</option>)}</select></label>
        <label>Saved profile<select value={profiles.selected ?? ''} onChange={e => {
          if (!canSubmitSetup()) return;
          const p = profiles.profiles.find(p => p.id === e.target.value);
          if (!p) apply({ ...profiles, selected: null }, character, '');
          else if (!p.settings) apply({ ...profiles, selected: p.id }, character, '');
          else void profilesAction({ operation: 'select', id: p.id, revision: p.revision, characterId: selected });
        }}>
          <option value="">New setup</option>{profiles.profiles.map((p, i) =>
            <option key={p.id} value={p.id}>{profileLabels[i]}</option>)}
        </select></label>
        <button aria-expanded={expanded} onClick={() => showSetup(!expanded)}>{expanded ? 'Hide setup' : 'Edit setup'}</button>
        {active && <button onClick={() => {
          if (!canSubmitSetup()) return;
          retireSetup(); setConfirm(!confirm);
        }}>{confirm ? 'Cancel deletion' : 'Delete profile'}</button>}
        {confirm && active && <p role="status">Delete the saved profile “{profileLabels[activeIndex]}” for {character.name}? Pending trips will stay saved.</p>}
        {confirm && active && <button className="sm-danger" onClick={() =>
          profilesAction({ operation: 'delete', characterId: selected, id: active.id, revision: active.revision })}>Confirm deletion</button>}
      </div>
      {unavailable && <p role="alert">This profile is unavailable. Check your corporation and access in Connections or choose a new setup.</p>}
      <div hidden={!expanded || unavailable}>
        <h3>01　Inventory & locations</h3>
        <div className="sm-fields">
          {source('inventory', 'Inventory', 'esi-assets.read_assets.v1', 'esi-assets.read_corporation_assets.v1')}
          {fields.inventory === 'corporation' && entry('hangarDivisions', 'Working hangar divisions', '1–7, comma separated')}
          {source('wallet', 'Wallet', 'esi-wallet.read_character_wallet.v1', 'esi-wallet.read_corporation_wallets.v1')}
          {fields.wallet === 'corporation' && entry('walletDivision', 'Wallet division', '1–7')}
          {entry('marketRegionId', 'Region ID')}{entry('marketStationId', 'Market station ID')}{entry('factoryId', 'Factory ID')}
          {entry('stagingId', 'Staging site ID', 'Direct if blank')}
          {entry('reserveIds', 'Reserve IDs', 'Optional')}{entry('pickupIds', 'Pickup IDs', 'Optional')}
          {entry('deliveryIds', 'Delivery hangar site IDs', 'Optional')}{entry('capacityM3', 'Fitted general hold (m³)', 'Optional estimate')}
          {entry('cargoLimitISK', 'Cargo limit per ship (ISK)', 'Optional per trip')}
          {entry('feeBps', 'Broker rate (bp)', '100 bp = 1%')}{entry('minimumFeeISK', 'Minimum fee (ISK)')}
        </div>
        <p>Use a station with a public market. Personal stock uses the item hangar. Factory, market, staging and reserves are also pickup sites.
          Staging splits market trips into two legs. Local factory and reserve trips stay direct.
          Enter comma-separated site IDs, up to eight distinct locations. Only selected delivery hangars count.
          Enter your usual fitted general hold for trip estimates. Exclude specialized bays. Verify docking, hangar access and fees in EVE.</p>
        {fields.inventory === 'corporation' && <>
          <h3>Staged freight · optional</h3>
          <p>Give each separate freight division one route. Use an existing site and a different final factory, market or storage ID.
            All tracked materials there follow this route. Keep these divisions out of working stock.</p>
          {routes.map((r, i) => <fieldset className="sm-rule" key={i}>
            <legend>Freight {i + 1}</legend>
            <div className="sm-fields">
              {(['siteId', 'division', 'to'] as const).map((field, j) => <label key={field}>
                {['Pickup site ID', 'Freight division (1–7)', 'Final site ID'][j]}
                <input inputMode="numeric" maxLength={16} value={r[field]} onChange={event => {
                  reset(); setRoutes(routes.map((v, k) => k === i ? { ...v, [field]: event.target.value } : v));
                }}/>
              </label>)}
              <button onClick={() => { reset(); setRoutes(routes.filter((_, k) => k !== i)); }}>Remove route</button>
            </div>
          </fieldset>)}
          <button disabled={routes.length >= 8} onClick={() => { reset(); setRoutes([...routes, emptyRoute]); }}>+ Add freight division</button>
        </>}
        <Materials key={selected + '-' + profiles.selected} labels={profiles.names} rows={rows} update={updateMaterials}/>
        <h3>03　Surplus</h3>
        <label className="sm-check"><input type="checkbox" checked={surplus} onChange={event => {
          reset(); setSurplus(event.target.checked); setReviewed(false);
        }}/>Check excess factory stock and local sell orders on refresh</label>
        {surplus && <>
          <p>Replenish to the factory target. Keep stock through the upper limit plus committed inputs.
            Move purchased excess to a single reserve. For Make rules with a confirmed blueprint,
            check existing sell orders across the factory system before proposing a local listing or export.</p>
          <div className="sm-fields">
            {entry('factoryRegionId', 'Factory region ID')}{entry('factorySystemId', 'Factory system ID')}
            {entry('thresholdISK', 'Upper limit (ISK per type)')}{entry('orderCapISK', 'Local order cap (ISK)')}
            {entry('saleStationId', 'Local sale station ID', 'Factory if blank')}
          </div>
        </>}
        <h3>04　Save this setup</h3>
        <div className="sm-actions">
          <label>Profile name<input value={name} onChange={e => { retireSetup(); setName(e.target.value); setNotice(''); }} maxLength={48}/></label>
          <button disabled={!name.trim() || (!active && profiles.profiles.length >= 8)} onClick={() => run('save')}>
            {active ? 'Update profile' : 'Save profile'}</button>
          {active && <button disabled={!name.trim() || profiles.profiles.length >= 8} onClick={() => run('new')}>Save as new</button>}
        </div>
        <p>Optional. Save up to eight profiles per character in this app. The last selected profile opens automatically.
          Profiles for the same pilot, corporation and inventory share pending trips.
          If you change corporations, check outstanding loads in EVE before loading again, even for personal inventory.
          Disconnecting a character removes their profiles and pending trips.</p>
      </div>
      {!unavailable && <div className="sm-refresh">
        <label><input type="checkbox" checked={reviewed} onChange={e => { reset(); setReviewed(e.target.checked); }}/>
          I checked that no other orders I own affect these station prices. Required for quotes and ISK targets.</label>
        <button className="sm-primary" onClick={() => run('refresh')}>Refresh plan</button>
      </div>}
    </fieldset>
    {write?.failure && !busy && <div className="sm-actions">
      {write.retryable && <button onClick={() => void changeTrip(write.action, true)}>Retry saving departure</button>}
      <button onClick={() => {
        setWrites(all => all.filter(entry => entry !== write));
        setView(null);
        setNotice('Verify the pending reports before loading. An unsaved departure must be reported again.');
      }}>{write.retryable ? 'Stop retrying and check trips' : 'Check trips again'}</button>
    </div>}
    {view && !expanded && <div hidden={expired} inert={!!busy} aria-busy={!!busy}>
      <SupplyLists {...view} original={view.plan} transit={{ reports, snapshot: view.snapshot, report, clear }}
        plan={remainingPlan(view.result, view.plan, { reports, snapshot: view.snapshot })} list={list} setList={setList}/>
    </div>}
  </section>;
}
