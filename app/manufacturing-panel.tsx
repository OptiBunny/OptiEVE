'use client';
import EveRefresh from './eve-refresh';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Character } from './lib/connection-client';
import { manufacturingRequest } from './lib/manufacturing-client';
import { demoCharacters, demoContext, demoPlan, manufacturingDemoRequest } from './lib/manufacturing-demo';
import { manufacturingShortfalls, manufacturingUnitCost, validateManufacturingPlan } from './lib/manufacturing-estimate';
import type { ManufacturingPlan } from './lib/manufacturing-estimate';
import type { DemoScenario, ManufacturingBlueprintResponse, ManufacturingCard, ManufacturingCatalogResponse, ManufacturingContext, ManufacturingJob, ManufacturingProductionResponse, ManufacturingRequest, ManufacturingResponse, ManufacturingSearchResponse } from './lib/manufacturing-types';
import './manufacturing.css';

type Mode = 'assess' | 'compare' | 'plan';
type ContextDraft = { characterId: string; entity: 'character' | 'corporation'; wallet: string; hangars: string; region: string; station: string; system: string; structure: string; useStock: boolean; locations: string; reviewed: boolean; orders: string; privatePages: string; marketPages: string };
type JobDraft = { key: string; type: string; source: 'owned' | 'prospective'; item: string; page: string; runs: string; me: string; multiplier: string; kind: 'original' | 'copy' | 'unknown'; remaining: string; blueprintAccess: boolean; facilityAccess: boolean; sale: Record<keyof ManufacturingPlan['sale'], string>; job: Record<keyof ManufacturingPlan['job'], string>; overhead: Record<keyof ManufacturingPlan['overhead'], string> };
type Result = Exclude<ManufacturingResponse, ManufacturingSearchResponse | ManufacturingBlueprintResponse | ManufacturingCatalogResponse>;

function blueprintSlice(data: ManufacturingBlueprintResponse, index: number) {
  const last = Math.max(0, Math.ceil(data.items.length / 100) - 1);
  return { data, index: Math.max(0, Math.min(index, last)) };
}
const money = (value: string | null) => value === null ? 'Unknown' : `${value.replace(/\B(?=(\d{3})+(?!\d))/g, ',')} ISK`;
const quantity = (value: number | null) => value === null ? 'Unknown' : value.toLocaleString();
const contextDraft = (demo: boolean, characterId = ''): ContextDraft => ({ characterId: demo ? String(demoContext.characterId) : characterId, entity: 'character', wallet: '1', hangars: '1', region: demo ? String(demoContext.marketRegionId) : '', station: demo ? String(demoContext.marketStationId) : '', system: demo ? String(demoContext.manufacturingSystemId) : '', structure: '', useStock: demo, locations: demo ? '60000001' : '', reviewed: demo, orders: '', privatePages: '3', marketPages: '2' });
function blankJob(key: string, demo: boolean): JobDraft {
  const p = demo ? demoPlan() : null;
  return { key, type: demo ? '10001' : '', source: demo ? 'owned' : 'prospective', item: demo ? '70000001' : '', page: '1', runs: String(p?.runs ?? 1), me: String(p?.materialEfficiency ?? 0), multiplier: p?.facilityMaterialMultiplier ?? '1', kind: p?.blueprint.kind ?? 'unknown', remaining: '', blueprintAccess: p?.blueprint.accessConfirmed ?? false, facilityAccess: p?.facilityAccessConfirmed ?? false, sale: { salesTaxRate: p?.sale.salesTaxRate ?? '', listedBrokerRate: '', listedBrokerMinimumISK: '', listedUnitPriceISK: '' }, job: { quotedInstallationISK: p?.job.quotedInstallationISK ?? '', jobCostMultiplier: '', facilityTaxRate: '', sccSurchargeRate: '', alphaTaxRate: '', additionalTaxRate: '' }, overhead: { haulingISK: p?.overhead.haulingISK ?? '', blueprintCashISK: p?.overhead.blueprintCashISK ?? '', blueprintOpportunityISK: p?.overhead.blueprintOpportunityISK ?? '', otherCashISK: p?.overhead.otherCashISK ?? '', otherOpportunityISK: p?.overhead.otherOpportunityISK ?? '' } };
}
function integer(value: string, label: string, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  if (!/^\d+$/.test(value.trim())) throw new Error(`${label} must be a whole number.`);
  const result = Number(value); if (!Number.isSafeInteger(result) || result < min || result > max) throw new Error(`${label} must be between ${min} and ${max}.`); return result;
}
function identifiers(value: string, label: string, maximum = 50, upper = Number.MAX_SAFE_INTEGER) {
  const items = value.trim() ? value.trim().split(/[\s,]+/).map(item => integer(item, label, 1, upper)) : [];
  if (items.length > maximum || new Set(items).size !== items.length) throw new Error(`${label}: use at most ${maximum} different IDs.`); return items;
}
function readContext(draft: ContextDraft): ManufacturingContext {
  const context: ManufacturingContext = { characterId: integer(draft.characterId, 'Character'), resourceEntity: draft.entity, marketRegionId: integer(draft.region, 'Market region'), marketStationId: integer(draft.station, 'Market station'), manufacturingSystemId: integer(draft.system, 'Manufacturing system'), useOwnedMaterials: draft.useStock, otherOwnedOrdersReviewed: draft.reviewed, maxPrivatePages: integer(draft.privatePages, 'Private read page limit', 1, 50), maxMarketPages: integer(draft.marketPages, 'Market read page limit', 1, 4) };
  if (draft.entity === 'corporation') { context.walletDivision = integer(draft.wallet, 'Wallet division', 1, 7); if (draft.useStock) { context.hangarDivisions = identifiers(draft.hangars, 'Hangar divisions', 7, 7); if (!context.hangarDivisions.length) throw new Error('Select at least one corporation hangar division.'); } }
  if (draft.structure.trim()) context.manufacturingStructureId = integer(draft.structure, 'Manufacturing structure');
  if (draft.useStock) { context.stockLocationIds = identifiers(draft.locations, 'Stock locations', 10); if (!context.stockLocationIds.length) throw new Error('Select explicit stock location IDs before using owned materials.'); }
  if (draft.orders.length > 20_000) throw new Error('Additional owned orders: use at most 20,000 characters.');
  if (draft.orders.trim()) context.additionalOwnedOrderIds = identifiers(draft.orders, 'Additional owned orders', 1000);
  return context;
}
function readJob(draft: JobDraft): ManufacturingJob {
  const decimals = <T extends Record<string, string>>(values: T) => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim() || null]));
  const plan: ManufacturingPlan = { runs: integer(draft.runs, 'Runs', 1, 1000000), materialEfficiency: integer(draft.me, 'Material efficiency', 0, 10), facilityMaterialMultiplier: draft.multiplier.trim(), blueprint: { kind: draft.kind, accessConfirmed: draft.blueprintAccess }, facilityAccessConfirmed: draft.facilityAccess, sale: decimals(draft.sale), job: decimals(draft.job), overhead: decimals(draft.overhead) };
  if (draft.kind === 'copy' && draft.remaining.trim()) plan.blueprint.remainingRuns = integer(draft.remaining, 'Remaining copy runs', 0, 1e12);
  validateManufacturingPlan(plan);
  const job: ManufacturingJob = { key: draft.key, blueprintTypeId: integer(draft.type, 'Blueprint type'), blueprintSource: draft.source, plan };
  if (draft.source === 'owned') { job.blueprintItemId = integer(draft.item, 'Owned blueprint item'); job.blueprintPage = integer(draft.page, 'Blueprint page', 1, 500); }
  return job;
}
function Field({ label, value, onChange, hint, id, numeric = true, maxLength }: { label: string; value: string; onChange: (value: string) => void; hint?: string; id: string; numeric?: boolean; maxLength?: number | null }) {
  return <label className="manufacturing-field" htmlFor={id}><span>{label}</span><input id={id} value={value} onChange={event => onChange(event.target.value)} inputMode={numeric ? 'decimal' : 'text'} maxLength={maxLength === null ? undefined : maxLength ?? (numeric ? 35 : 2000)} autoComplete="off" spellCheck={false} aria-describedby={hint ? `${id}-hint` : undefined} />{hint && <small id={`${id}-hint`}>{hint}</small>}</label>;
}
function Check({ label, value, onChange }: { label: string; value: boolean; onChange: (value: boolean) => void }) { return <label className="manufacturing-check"><input type="checkbox" checked={value} onChange={event => onChange(event.target.checked)} /><span>{label}</span></label>; }
function Metrics({ values }: { values: [string, string][] }) { return <dl className="manufacturing-metrics">{values.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>; }
function Status({ value }: { value: string }) { return <span className={`manufacturing-badge manufacturing-${value}`}>{value.replaceAll('_', ' ')}</span>; }
function Materials({ card }: { card: ManufacturingCard }) {
  return <div className="manufacturing-table-wrap"><table><caption>Materials for {card.productName}</caption><thead><tr><th>Material</th><th>Required</th><th>Allocated stock</th><th>Buy</th><th>Purchase cost</th></tr></thead><tbody>{card.materials.map(material => <tr key={material.typeId}><th scope="row">{material.name}</th><td>{quantity(material.requiredQuantity)}</td><td>{quantity(material.usedQuantity)}</td><td>{quantity(material.missingQuantity)}</td><td>{money(material.buyISK)}</td></tr>)}</tbody></table></div>;
}
function ShoppingList({ lines }: { lines: ManufacturingProductionResponse['shoppingList'] }) {
  const { quoted, unranked, covered } = manufacturingShortfalls(lines);
  const groups = [
    { label: 'Quoted shortfalls, highest total purchase cost first', rows: quoted },
    { label: 'Unranked shortfalls or incomplete stock evidence', rows: unranked },
    { label: 'No purchase needed', rows: covered },
  ];
  return <div className="manufacturing-table-wrap"><table>
    <caption>Combined shopping list — stock allocated once</caption>
    <thead><tr><th>Material</th><th>Required</th><th>Stock allocated</th><th>Buy</th><th>Total purchase cost</th><th>Coverage</th></tr></thead>
    {groups.filter(group => group.rows.length).map(group => <tbody key={group.label}>
      <tr><th scope="rowgroup" colSpan={6}>{group.label}</th></tr>
      {group.rows.map(line => <tr key={line.typeId}><th scope="row">{line.name}</th>
        <td>{quantity(line.requiredQuantity)}</td><td>{quantity(line.ownedAllocatedQuantity)}</td>
        <td>{quantity(line.missingQuantity)}</td><td>{money(line.purchaseISK)}</td><td>{line.coverage}</td></tr>)}
    </tbody>)}
  </table></div>;
}

function UnitCosts({ card }: { card: ManufacturingCard }) {
  const perOutput = (total: string | null) => {
    const value = manufacturingUnitCost(total, card.outputQuantity);
    return value === null ? 'Unknown' : value + ' ISK';
  };
  return <>
    <Metrics values={[
      ['Break-even net proceeds per output', perOutput(card.economicCostISK)],
      ['Additional cash per output', perOutput(card.cashRequiredISK)],
    ]} />
    <p className="manufacturing-note">Each value uses the modeled batch of {quantity(card.outputQuantity)} outputs. To break even, sales must return the economic cost after taxes and fees. Fractions show the exact per-unit amount.</p>
  </>;
}

function Card({ card, comparisonLabel }: { card: ManufacturingCard; comparisonLabel?: string }) {
  return <article className="manufacturing-result-card"><header><div><span className="eyebrow">{comparisonLabel ?? `${quantity(card.runs)} runs · ${quantity(card.outputQuantity)} outputs`}</span><h3>{card.productName}</h3></div><Status value={card.readiness} /></header><Metrics values={[["Additional cash", money(card.cashRequiredISK)], ['Instant-sale economic profit', money(card.profitISK)], ['Available wallet', money(card.availableWalletISK)], ['Economic cost', money(card.economicCostISK)]]} /><UnitCosts card={card} /><p className="manufacturing-note">{card.affordable === null ? 'Affordability is unknown.' : card.affordable ? 'Wallet covers this modeled cash requirement.' : 'Wallet does not cover this modeled cash requirement.'} Owned materials retain their sale value; they are not free inputs.</p>{card.listedProfitISK !== null && <p className="manufacturing-note">Hypothetical listed-sale profit: {money(card.listedProfitISK)}. Asking prices do not establish demand or a future sale.</p>}<Materials card={card} /><details><summary>Evidence, missing inputs and limits ({card.reasons.length})</summary><p>Recipe: {card.recipeCurrent ? 'current' : 'not verified current'} · Stock coverage: {card.stockCoverage} · Owned-order exclusions: {card.ownOrdersComplete ? 'complete' : 'incomplete'}</p><ul>{card.reasons.map((reason, index) => <li key={index}>{reason}</li>)}</ul><ul>{card.freshness.map((source, index) => <li key={index}>{source.label}: {source.status}{source.cacheExpires ? ` · expires ${new Date(source.cacheExpires).toLocaleString()}` : ''}</li>)}</ul></details></article>;
}
function Results({ result, jobs }: { result: Result; jobs: JobDraft[] }) {
  if (result.operation === 'assess') return <Card card={result.assessment} />;
  if (result.operation === 'compare') {
    // Match the editor by key before sorting. Removing a job renumbers the
    // editors, while the keys deliberately stay stable.
    const candidates = result.candidates.map(card => ({
      card, job: jobs.findIndex(job => job.key === card.key) + 1,
      rank: result.rankedKeys.indexOf(card.key) + 1,
    })).sort((a, b) => (a.rank || jobs.length + 1) - (b.rank || jobs.length + 1) || a.job - b.job);
    return <><div className="manufacturing-notice"><h3>Independent alternatives</h3><ul>{result.conditions.map((condition, index) => <li key={index}>{condition}</li>)}</ul>{!result.rankedKeys.length && <p>No candidate has enough evidence for a conditional profit ranking.</p>}</div>
      {candidates.map(({ card, job, rank }) => <Card key={card.key} card={card} comparisonLabel={`Job ${job} · ${rank ? `Rank ${rank}` : 'Unranked'}`} />)}</>;
  }
  return <><article className="manufacturing-result-card"><header><h3>Shared production plan</h3><Status value={result.readiness} /></header><Metrics values={[["Total additional cash", money(result.totals.cashRequiredISK)], ['Total economic profit', money(result.totals.economicProfitISK)], ['Shared spending wallet', money(result.totals.walletISK)], ['Net instant-sale revenue', money(result.totals.netRevenueISK)]]} /><p className="manufacturing-note">Materials: {money(result.totals.materialCashISK)} · Jobs and cash overhead: {money(result.totals.jobAndOverheadCashISK)}. {result.totals.affordable === null ? 'Combined affordability is unknown.' : result.totals.affordable ? 'The shared wallet covers the combined cash requirement.' : 'The shared wallet cannot cover the combined cash requirement.'}</p><ShoppingList lines={result.shoppingList} /><div className="manufacturing-table-wrap"><table><caption>Combined outputs — shared demand</caption><thead><tr><th>Product</th><th>Quantity</th><th>Gross revenue</th><th>Coverage</th></tr></thead><tbody>{result.outputs.map(item => <tr key={item.typeId}><th scope="row">{item.name}</th><td>{quantity(item.quantity)}</td><td>{money(item.grossRevenueISK)}</td><td>{item.coverage}</td></tr>)}</tbody></table></div><ul className="manufacturing-note">{result.conditions.map((condition, index) => <li key={index}>{condition}</li>)}</ul></article>{result.jobs.map((card, index) => <details className="manufacturing-job-result" key={card.key}><summary>Job {index + 1}: {card.productName} · {card.readiness}</summary><Card card={card} /></details>)}</>;
}

export default function ManufacturingPanel({ characters, openConnections, demo = false }: { characters: Character[]; openConnections: () => void; demo?: boolean }) {
  const available = demo ? demoCharacters : characters, signature = available.map(item => `${item.characterId}:${item.corporationId}:${[...item.scopes].sort().join(',')}`).join('|');
  return <ManufacturingWorkspace key={`${demo}:${signature}`} characters={available} openConnections={openConnections} demo={demo} />;
}
function ManufacturingWorkspace({ characters: available, openConnections, demo }: { characters: Character[]; openConnections: () => void; demo: boolean }) {
  const firstId = available[0]?.characterId;
  const [context, setContext] = useState(() => contextDraft(demo, firstId ? String(firstId) : ''));
  const [mode, setMode] = useState<Mode>('assess'), [scenario, setScenario] = useState<DemoScenario>('complete');
  const [jobs, setJobs] = useState<JobDraft[]>(() => [blankJob('job-1', demo)]), nextKey = useRef(2);
  const [activeJob, setActiveJob] = useState('job-1'), [query, setQuery] = useState(demo ? 'Demo' : ''), [page, setPage] = useState('1');
  const [search, setSearch] = useState<ManufacturingSearchResponse | null>(null);
  const [picker, setPicker] = useState<ReturnType<typeof blueprintSlice> | null>(null);
  const blueprints = picker?.data ?? null, localPage = picker?.index ?? 0;
  const [catalog, setCatalog] = useState<ManufacturingCatalogResponse | null>(null), [error, setError] = useState('');
  const [running, setRunning] = useState<{ label: string; controller: AbortController } | null>(null);
  const busy = running?.label;
  const [snapshot, setSnapshot] = useState<{ value: Result; expired: boolean } | null>(null);
  const result = snapshot?.value ?? null;
  const cards = !result ? [] : result.operation === 'assess' ? [result.assessment] : result.operation === 'compare' ? result.candidates : result.jobs;
  const quoteDeadline = Math.min(...cards.map(card => card.quoteValidUntil === null ? Infinity : Date.parse(card.quoteValidUntil)));
  const generation = useRef(0), pending = useRef<AbortController | null>(null), mounted = useRef(true);
  const [version, setVersion] = useState(0);
  const accepted = useRef<{ request: ManufacturingRequest; label: string; data: ManufacturingResponse } | null>(null);
  const invalidate = useCallback(() => {
    accepted.current = null;
    pending.current?.abort();
    pending.current = null;
  }, []);
  const clear = useCallback(() => {
    setVersion(++generation.current);
    invalidate();
    setRunning(null); setSnapshot(null); setSearch(null); setPicker(null); setCatalog(null); setError('');
  }, [invalidate]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; invalidate(); };
  }, [invalidate]);
  function canSubmit() {
    return mounted.current && version === generation.current && !running && !pending.current;
  }
  function cancel() {
    if (running && running.controller === pending.current) clear();
  }
  const editContext = <K extends keyof ContextDraft>(key: K, value: ContextDraft[K]) => {
    clear();
    setContext(previous => {
      if ((key === 'characterId' || key === 'entity') && previous[key] !== value) {
        return { ...previous, [key]: value, wallet: '', hangars: '', structure: '', useStock: false, locations: '', reviewed: false, orders: '' };
      }
      return { ...previous, [key]: value };
    });
    if (key === 'orders' || key === 'reviewed' || key === 'privatePages' || key === 'marketPages') return;
    setJobs([blankJob('job-1', demo)]);
    setActiveJob('job-1');
    setPage('1');
  };
  const editJob = (key: string, patch: Partial<JobDraft>) => { clear(); setJobs(previous => previous.map(job => job.key === key ? { ...job, ...patch } : job)); };
  function changeMode(value: Mode) {
    if (value === mode) return;
    clear(); setMode(value); setJobs([blankJob('job-1', demo)]); setActiveJob('job-1'); setPage('1');
  }
  async function run(request: ManufacturingRequest, label: string, automatic = false) {
    if (!automatic) {
      if (!canSubmit()) return;
      clear();
    }
    const controller = new AbortController();
    pending.current = controller;
    setRunning({ label, controller });
    try { const response = demo ? await manufacturingDemoRequest(request, scenario, controller.signal) : await manufacturingRequest(request, controller.signal); if (pending.current !== controller || controller.signal.aborted) return;
      accepted.current = { request, label, data: response };
      if (response.operation === 'search') setSearch(response);
      else if (response.operation === 'blueprints') {
        setPicker(current => blueprintSlice(response, current?.index ?? 0));
      } else if (response.operation === 'catalog') setCatalog(response);
      else setSnapshot({ value: response, expired: false });
    } catch (cause) { if (pending.current === controller && !controller.signal.aborted) {
      if (automatic) clear();
      setError(cause instanceof Error ? cause.message : 'Manufacturing could not be loaded.');
    } }
    finally {
      if (pending.current === controller) {
        // A refresh replaces the picker or result without editing the draft.
        // Retire controls that reference the previous response as well.
        setVersion(++generation.current);
        setRunning(null); pending.current = null;
      }
    }
  }
  function attempt(action: () => void) {
    if (!canSubmit()) return;
    try { action(); } catch (cause) { clear(); setError(cause instanceof Error ? cause.message : 'Check the selected inputs.'); }
  }
  function assess() { attempt(() => { const selected = readContext(context), selectedJobs = jobs.map(readJob); if (mode === 'assess') { const { key: _key, ...job } = selectedJobs[0]; void _key; void run({ operation: 'assess', input: { ...selected, ...job } }, 'Assessing job'); } else void run({ operation: mode, input: { context: selected, jobs: selectedJobs } }, mode === 'compare' ? 'Comparing candidates' : 'Building production plan'); }); }
  function applyBlueprint(type: number, owned?: ManufacturingBlueprintResponse['items'][number]) {
    if (!canSubmit()) return;
    const target = jobs.find(job => job.key === activeJob) ?? jobs[0]; editJob(target.key, { type: String(type), source: owned ? 'owned' : 'prospective', item: owned ? String(owned.itemId) : '', page: owned ? String(blueprints?.page ?? 1) : '1', kind: owned?.kind ?? 'unknown', remaining: owned?.remainingRuns === null || owned?.remainingRuns === undefined ? '' : String(owned.remainingRuns), me: owned?.materialEfficiency === null || owned?.materialEfficiency === undefined ? target.me : String(owned.materialEfficiency), blueprintAccess: false }); }
  function moveSlice(step: -1 | 1) {
    if (busy) return;
    setPicker(current => current && current === picker ? blueprintSlice(current.data, current.index + step) : current);
  }
  const refreshData = result ?? blueprints;
  function refresh() {
    const current = accepted.current;
    if (!current || current.data !== refreshData || busy || pending.current) return;
    return run(current.request, current.label, true);
  }
  const noOwner = !available.length;
  return <section className="manufacturing-workspace" aria-label={demo ? 'Synthetic manufacturing demo' : 'Manufacturing workspace'}>
    <div className="manufacturing-heading"><div><p className="eyebrow">Plan before you build</p><h2>Manufacturing</h2><p>Assess one blueprint, compare alternatives, or combine jobs with one shared budget.</p></div><span className="manufacturing-badge">{demo ? 'Synthetic demo' : 'Read only'}</span></div>
    {demo && <div className="manufacturing-notice"><strong>Synthetic demo · no EVE connection</strong><p>All pilots, recipes, stock, prices and wallets here are invented. Nothing is sent to EVE or saved. These examples demonstrate the planning rules, not real trading opportunities.</p><label htmlFor="manufacturing-scenario">Example evidence</label><select id="manufacturing-scenario" value={scenario} onChange={event => { clear(); setScenario(event.target.value as DemoScenario); setContext(contextDraft(true)); setJobs([blankJob('job-1', true)]); setActiveJob('job-1'); }}><option value="complete">Complete evidence · shared stock</option><option value="missing">Missing evidence · unknown values</option><option value="scarce">Scarce resources · limited wallet and depth</option></select></div>}
    <div className="manufacturing-modes" aria-label="Manufacturing mode">{([['assess', 'One job'], ['compare', 'Compare candidates'], ['plan', 'Production plan']] as const).map(([value, label]) => <button type="button" key={value} aria-pressed={mode === value} onClick={() => changeMode(value)}>{label}</button>)}</div>
    {noOwner && <div className="manufacturing-notice"><p>Connect a character to load owned blueprints and assess a live scenario. Public recipe search is available without an EVE authorization.</p><button className="small" type="button" onClick={openConnections}>Open connections</button></div>}
    <fieldset className="manufacturing-section"><legend>1 · Shared resource context</legend><p className="manufacturing-note">Changing the owner, funding, stock or location clears job selections. Editing order exclusions or read limits keeps your jobs and clears the previous estimate.</p><div className="manufacturing-grid">
      <label className="manufacturing-field" htmlFor="manufacturing-character"><span>Character</span><select id="manufacturing-character" value={context.characterId} onChange={event => editContext('characterId', event.target.value)}><option value="">Select character</option>{available.map(character => <option key={character.characterId} value={character.characterId}>{character.name}</option>)}</select></label>
      <label className="manufacturing-field" htmlFor="manufacturing-entity"><span>Resource owner</span><select id="manufacturing-entity" value={context.entity} onChange={event => editContext('entity', event.target.value as ContextDraft['entity'])}><option value="character">Character wallet and stock</option><option value="corporation">Corporation wallet and stock</option></select></label>
      {context.entity === 'corporation' && <><Field id="manufacturing-wallet" label="Corporation wallet division" value={context.wallet} onChange={value => editContext('wallet', value)} hint="Choose one division, 1–7. Required roles and read scopes are checked." />{context.useStock && <Field id="manufacturing-hangars" label="Corporation hangar divisions" value={context.hangars} onChange={value => editContext('hangars', value)} numeric={false} hint="Comma-separated divisions, 1–7. Only this stock is eligible." />}</>}
      <Field id="manufacturing-region" label="Market region ID" value={context.region} onChange={value => editContext('region', value)} /><Field id="manufacturing-station" label="Market station ID" value={context.station} onChange={value => editContext('station', value)} hint="One station for purchases and instant-sale demand." /><Field id="manufacturing-system" label="Manufacturing solar system ID" value={context.system} onChange={value => editContext('system', value)} /><Field id="manufacturing-structure" label="Manufacturing structure ID (optional)" value={context.structure} onChange={value => editContext('structure', value)} hint="A structure lookup does not prove service availability or access." />
    </div><Check label="Use explicitly selected owned stock" value={context.useStock} onChange={value => editContext('useStock', value)} />{context.useStock && <Field id="manufacturing-locations" label="Eligible stock location IDs" value={context.locations} onChange={value => editContext('locations', value)} numeric={false} hint="Comma-separated locations; unselected stock and inaccessible containers are excluded." />}<details><summary>Owned-order review and exclusions</summary><p className="manufacturing-note">Visible orders for the selected owner are excluded automatically. Review other characters and corporations before confirming; unlinked owned orders cannot be inferred.</p><Field id="manufacturing-orders" label="Additional owned order IDs" value={context.orders} onChange={value => editContext('orders', value)} numeric={false} maxLength={null} hint="Optional comma-separated IDs to exclude from market depth. Use at most 1,000 different IDs." /><Check label="I reviewed other owned orders and provided any additional exclusions" value={context.reviewed} onChange={value => editContext('reviewed', value)} /></details>
      <details><summary>Data read limits</summary><p className="manufacturing-note">Larger limits may reach more inventory and order pages. Every assessment or batch shares a 55-second deadline; reaching a page or time limit does not establish complete coverage. Missing or partial evidence stays explicit. Reads start only when you assess, compare or build a plan.</p><div className="manufacturing-grid"><Field id="manufacturing-private-pages" label="Private read page limit" value={context.privatePages} onChange={value => editContext('privatePages', value)} hint="1–50 pages per paginated private reader; default 3. Increase deliberately for larger inventories or order lists." /><Field id="manufacturing-market-pages" label="Market read page limit" value={context.marketPages} onChange={value => editContext('marketPages', value)} hint="1–4 pages per market quote; default 2. A higher limit does not guarantee full market depth." /></div></details>
    </fieldset>
    <fieldset className="manufacturing-section"><legend>2 · Choose blueprints</legend><div className="manufacturing-grid"><Field id="manufacturing-search" label="Product name" value={query} onChange={value => { clear(); setQuery(value); }} numeric={false} hint={demo ? 'Try “Demo”, “cargo” or “sensor”.' : 'Search the pinned public recipe catalog.'} /><label className="manufacturing-field" htmlFor="manufacturing-target"><span>Apply selection to</span><select id="manufacturing-target" value={activeJob} onChange={event => { clear(); setActiveJob(event.target.value); }}>{jobs.map((job, index) => <option value={job.key} key={job.key}>Job {index + 1}{job.type ? ` · blueprint ${job.type}` : ''}</option>)}</select></label></div><div className="manufacturing-actions"><button type="button" className="small" disabled={!!busy || !query.trim()} onClick={() => void run({ operation: 'search', query: query.trim(), limit: 20 }, 'Searching recipes')}>Search recipes</button><button type="button" className="small" disabled={!!busy} onClick={() => void run({ operation: 'catalog' }, 'Checking catalog')}>Check catalog version</button></div>
    {catalog && <div className="manufacturing-notice" role="status"><Status value={catalog.status} /><p>Pinned build {catalog.pinnedBuild} · Latest {catalog.latestBuild ?? 'unknown'}</p><p>{catalog.message}</p></div>}
    {search && <div className="manufacturing-picker" aria-label="Recipe search results"><p>{search.totalMatches} matching products. Selecting a recipe does not establish ownership.</p>{search.items.map(item => <div key={item.typeId}><span>{item.name}</span>{item.blueprintTypeIds.map(id => <button className="small" type="button" key={id} onClick={() => applyBlueprint(id)}>Use blueprint {id}</button>)}</div>)}{search.nextOffset !== null && <button type="button" className="small" onClick={() => void run({ operation: 'search', query: search.query, offset: search.nextOffset!, limit: 20 }, 'Searching next recipes')}>Next recipe results</button>}</div>}
    <details><summary>Browse an owned blueprint page</summary><div className="manufacturing-inline"><Field id="manufacturing-blueprint-page" label="ESI blueprint page" value={page} onChange={value => { clear(); setPage(value); }} /><button type="button" className="small" disabled={!!busy || noOwner} onClick={() => attempt(() => void run({ operation: 'blueprints', characterId: integer(context.characterId, 'Character'), resourceEntity: context.entity, page: integer(page, 'Blueprint page', 1, 500) }, 'Loading owned blueprints'))}>Load owned blueprints</button></div>{blueprints && <div className="manufacturing-picker" aria-label="Owned blueprint results"><p>ESI page {blueprints.page} of {blueprints.pages ?? 'unknown'} · {blueprints.coverage} · {blueprints.items.length} records. Only this page was loaded.</p>{blueprints.items.slice(localPage * 100, (localPage + 1) * 100).map(item => <div key={item.itemId}><span>{item.name}<small>{item.kind} · ME {item.materialEfficiency ?? 'unknown'} · {item.remainingRuns === null ? 'copy runs unknown / not applicable' : `${item.remainingRuns} copy runs`}</small></span><button type="button" className="small" disabled={!!busy} onClick={() => applyBlueprint(item.typeId, item)}>Use owned blueprint {item.itemId}</button></div>)}{blueprints.items.length === 0 && <p>No blueprints returned for this page.</p>}<div className="manufacturing-actions">{localPage > 0 && <button type="button" className="small" disabled={!!busy} onClick={() => moveSlice(-1)}>Previous 100 rows</button>}{(localPage + 1) * 100 < blueprints.items.length && <button type="button" className="small" disabled={!!busy} onClick={() => moveSlice(1)}>Next 100 rows</button>}{(blueprints.pages === null || blueprints.page < blueprints.pages) && <button type="button" className="small" disabled={!!busy} onClick={() => { if (!canSubmit()) return; setPage(String(blueprints.page + 1)); void run({ operation: 'blueprints', characterId: blueprints.characterId, resourceEntity: blueprints.resourceEntity, page: blueprints.page + 1 }, 'Loading next blueprint page'); }}>Load next ESI page</button>}</div></div>}</details></fieldset>
    <fieldset className="manufacturing-section"><legend>3 · Job assumptions</legend><p className="manufacturing-note">Blank fees and costs stay unknown. Enter zero explicitly where a cost does not apply. Rates use fractions: 0.04 means 4%. All costs are totals for that job.</p>{jobs.map((job, index) => <JobEditor key={job.key} job={job} index={index} onChange={patch => editJob(job.key, patch)} onRemove={jobs.length > 1 ? () => { clear(); setJobs(previous => previous.filter(item => item.key !== job.key)); if (activeJob === job.key) setActiveJob(jobs.find(item => item.key !== job.key)!.key); } : undefined} />)}{mode !== 'assess' && <button type="button" className="small" disabled={jobs.length >= 5} onClick={() => { clear(); const key = `job-${nextKey.current++}`, added = blankJob(key, demo); if (demo) { const fixture = jobs.length % 3; added.type = String(10001 + fixture); added.item = String(70000001 + fixture); added.kind = fixture === 1 ? 'copy' : 'original'; added.remaining = fixture === 1 ? '3' : ''; } setJobs(previous => [...previous, added]); setActiveJob(key); }}>Add {mode === 'compare' ? 'candidate' : 'job'} ({jobs.length}/5)</button>}</fieldset>
    <div className="manufacturing-submit"><div><p>{mode === 'assess' ? 'One job, with explicit inputs and bounded evidence.' : mode === 'compare' ? 'Alternatives each use the same resources independently. Comparison does not reserve a shared budget.' : 'Jobs allocate stock, blueprint copy runs, market depth and wallet only once, in this order.'}</p><small>No game actions. {demo ? 'The demo uses fixed examples.' : 'Loaded results refresh when EVE’s cache expires.'} Leaving this workspace clears the results.</small></div><button className="small manufacturing-primary" type="button" disabled={!!busy || noOwner} onClick={assess}>{mode === 'assess' ? 'Assess job' : mode === 'compare' ? 'Compare candidates' : 'Build production plan'}</button><button type="button" className="small" onClick={() => { clear(); setContext(contextDraft(demo, firstId ? String(firstId) : '')); setJobs([blankJob('job-1', demo)]); setActiveJob('job-1'); setQuery(demo ? 'Demo' : ''); setPage('1'); }}>Reset workspace</button></div>
    {!demo && <EveRefresh data={refreshData} busy={!!busy} error={error}
      validUntil={quoteDeadline} onExpire={() => setSnapshot(current =>
        current && current.value === result && !current.expired ? { ...current, expired: true } : current)}
      onRefresh={refresh}
      cancel={() => pending.current?.abort()}/>}
    <div aria-live="polite" aria-atomic="true">{busy && <p className="manufacturing-notice" role="status">{busy}… <button type="button" className="small" onClick={cancel}>Cancel request</button></p>}{error && <p className="manufacturing-error" role="alert">{error}</p>}</div>
    {result && <section className="manufacturing-results" aria-label="Manufacturing results"><div className="manufacturing-result-heading"><h2>{result.operation === 'assess' ? 'Job assessment' : result.operation === 'compare' ? 'Candidate comparison' : 'Production plan'}</h2><p>Snapshot {new Date(result.generatedAt).toLocaleString()} · {demo ? 'synthetic evidence' : 'EVE read'}</p></div>
      {snapshot?.expired
        ? <p className="manufacturing-notice" role="status">A market order used for this estimate has expired. Run the calculation again for current prices. Your inputs are unchanged.</p>
        : <>
          {Number.isFinite(quoteDeadline) && <p className="manufacturing-note">Earliest included order expiry · <time dateTime={new Date(quoteDeadline).toISOString()}>{new Date(quoteDeadline).toLocaleString()}</time></p>}
          <Results result={result} jobs={jobs} />
        </>}
    </section>}
  </section>;
}

function JobEditor({ job, index, onChange, onRemove }: { job: JobDraft; index: number; onChange: (patch: Partial<JobDraft>) => void; onRemove?: () => void }) {
  const id = (key: string) => `manufacturing-${job.key}-${key}`;
  const field = (key: keyof JobDraft, label: string, hint?: string) => <Field key={key} id={id(key)} label={label} hint={hint} value={String(job[key])} onChange={value => onChange({ [key]: value })} />;
  const decimal = (section: 'sale' | 'job' | 'overhead', key: string, label: string, hint?: string) => <Field key={key} id={id(key)} label={label} hint={hint} value={(job[section] as Record<string, string>)[key]} onChange={value => onChange({ [section]: { ...job[section], [key]: value } })} />;
  return <article className="manufacturing-job"><header><h3>Job {index + 1}</h3>{onRemove && <button type="button" className="small" onClick={onRemove} aria-label={`Remove job ${index + 1}`}>Remove</button>}</header><div className="manufacturing-grid">{field('type', 'Blueprint type ID')}<label className="manufacturing-field" htmlFor={id('source')}><span>Blueprint source</span><select id={id('source')} value={job.source} onChange={event => onChange({ source: event.target.value as JobDraft['source'], item: '', blueprintAccess: false })}><option value="prospective">Prospective / scenario assumption</option><option value="owned">Owned blueprint, verify with ESI</option></select></label>{job.source === 'owned' && <>{field('item', 'Owned blueprint item ID')}{field('page', 'Owned blueprint ESI page')}</>}{field('runs', 'Manufacturing runs')}{field('me', 'Material efficiency (0–10)')}{field('multiplier', 'Facility material multiplier', '1 = no reduction; 0.98 = 2% material reduction.')}<label className="manufacturing-field" htmlFor={id('kind')}><span>Blueprint kind</span><select id={id('kind')} value={job.kind} onChange={event => onChange({ kind: event.target.value as JobDraft['kind'] })}><option value="unknown">Unknown</option><option value="original">Original</option><option value="copy">Copy</option></select></label>{job.kind === 'copy' && field('remaining', 'Remaining copy runs', 'An assumed count cannot substitute for verified owned-copy availability.')}</div><Check label="I confirm blueprint access for this scenario" value={job.blueprintAccess} onChange={value => onChange({ blueprintAccess: value })} /><Check label="I confirm facility access, service and installation conditions" value={job.facilityAccess} onChange={value => onChange({ facilityAccess: value })} /><div className="manufacturing-grid">{decimal('job', 'quotedInstallationISK', 'Installation quote (ISK)', 'Full in-game quote. If blank, all model inputs below are needed.')}{decimal('sale', 'salesTaxRate', 'Sales tax rate', 'Fraction, e.g. 0.04 for 4%.')}{decimal('overhead', 'haulingISK', 'Hauling cash (ISK)')}{decimal('overhead', 'blueprintCashISK', 'Blueprint purchase cash (ISK)')}{decimal('overhead', 'blueprintOpportunityISK', 'Blueprint opportunity cost (ISK)')}{decimal('overhead', 'otherCashISK', 'Other cash costs (ISK)')}{decimal('overhead', 'otherOpportunityISK', 'Other opportunity costs (ISK)')}</div><details><summary>Installation model (used when quote is blank)</summary><p className="manufacturing-note">Rates are fractions. These assumptions combine with the selected system index and adjusted material prices. Verify taxes and bonuses against the in-game job preview.</p><div className="manufacturing-grid">{decimal('job', 'jobCostMultiplier', 'Job cost multiplier')}{decimal('job', 'facilityTaxRate', 'Facility tax rate')}{decimal('job', 'sccSurchargeRate', 'SCC surcharge rate')}{decimal('job', 'alphaTaxRate', 'Alpha tax rate')}{decimal('job', 'additionalTaxRate', 'Additional tax rate')}</div></details><details><summary>Hypothetical listed sale (optional)</summary><p className="manufacturing-note">An asking price is not executable demand. Relisting, time to sell and future prices are not inferred.</p><div className="manufacturing-grid">{decimal('sale', 'listedUnitPriceISK', 'Asking price per output (ISK)')}{decimal('sale', 'listedBrokerRate', 'Listing broker rate')}{decimal('sale', 'listedBrokerMinimumISK', 'Minimum broker fee (ISK)')}</div></details></article>;
}
