'use client';
import EveRefresh from './eve-refresh';
import { useEffect, useLayoutEffect, useId, useRef, useState } from 'react';
import { ConnectionResponseError } from './lib/connection-client';
import { decimalMaximum, decimalWidth, formatISK } from './lib/analytics-client';
import { marketHistoryGaps, trailingMarketPrice } from './lib/market-history-window';
import { marketHistoryRequest } from './lib/market-history-client';
import type { MarketHistoryResponse, MarketHistoryRow } from './lib/market-history-types';
import { utcTime } from './operations-charts';
const DAY=86400000;
function xFor(date:string,window:MarketHistoryResponse['window']){const start=Date.parse(window.startUTC+'T00:00:00Z'),end=Date.parse(window.endExclusiveUTC+'T00:00:00Z')-DAY;return end===start?380:30+(Date.parse(date+'T00:00:00Z')-start)/(end-start)*700;}
function height(value:string,maximum:string){return /^0(?:\.0+)?$/.test(value)?0:Math.max(1,decimalWidth(value,maximum)*1.35);}
function lastDay(window:MarketHistoryResponse['window']){return new Date(Date.parse(window.endExclusiveUTC+'T00:00:00Z')-DAY).toISOString().slice(0,10);}
function MarketHistoryWindow({ result }: { result: MarketHistoryResponse }) {
  const gaps = marketHistoryGaps(result);
  return <section className="overview-card">
    <h3>Trailing average prices</h3>
    <p>Through {lastDay(result.window)} UTC. Each reported day in the loaded window has equal weight. Prices are rounded to eight decimal places.</p>
    <dl>{([7, 30] as const).map(days => {
      const { count, price } = trailingMarketPrice(result, days);
      const loaded = Math.min(days, result.window.days);
      return <div key={days}><dt>Last {days} days{loaded < days && ' (' + loaded + ' loaded)'}</dt>
        <dd>{price === null ? 'Unknown' : formatISK(price) + ' ISK'} · {count} of {loaded} {loaded === 1 ? 'day' : 'days'} observed</dd>
      </div>;
    })}</dl>
    {gaps.length > 0 && <details><summary>Missing dates in the loaded window ({result.window.missingDays})</summary>
      <ul>{gaps.map(gap => <li key={gap.start}>{gap.start === gap.end ? gap.start : gap.start + ' through ' + gap.end}</li>)}</ul>
    </details>}
  </section>;
}

export function MarketHistoryPrices({result}:{result:MarketHistoryResponse}){
 const id=useId(),maximum=decimalMaximum(result.rows.map(row=>row.highestISK));
 return <figure className="analytics-figure"><figcaption id={id}>Reported daily prices · ISK per item</figcaption><p className="overview-hint">Daily high–low ranges and reported average dots. Gold lines join consecutive reported days. These are historical statistics, not open/close candles or executable prices. Missing dates have no marks.</p>{result.rows.length?<><div className="timeline-scale"><span>{result.window.startUTC}</span><span>{lastDay(result.window)}</span></div><svg viewBox="0 0 760 180" className="queue-timeline" role="img" aria-labelledby={id}><desc>Price range lines with average dots, spaced by actual UTC dates. Exact values follow in the table.</desc><line x1="20" x2="740" y1="155" y2="155" stroke="#527587"/>{result.rows.slice(1).map((row, index) => {
   const prior = result.rows[index];
   if (Date.parse(row.date) - Date.parse(prior.date) !== DAY) return null;
   return <line key={row.date} className="market-average-segment" x1={xFor(prior.date,result.window)} x2={xFor(row.date,result.window)} y1={155-height(prior.averageISK,maximum)} y2={155-height(row.averageISK,maximum)} stroke="#e6b766" strokeOpacity="0.65"/>;
 })}{result.rows.map(row=>{const x=xFor(row.date,result.window),low=155-height(row.lowestISK,maximum),high=155-height(row.highestISK,maximum),average=155-height(row.averageISK,maximum);return <g key={row.date}><title>{`${row.date}: low ${row.lowestISK} ISK, average ${row.averageISK} ISK, high ${row.highestISK} ISK`}</title><line x1={x} x2={x} y1={high} y2={low} stroke="#81cbe8" strokeWidth="2"/><line x1={x-3} x2={x+3} y1={high} y2={high} stroke="#81cbe8"/><line x1={x-3} x2={x+3} y1={low} y2={low} stroke="#81cbe8"/><circle cx={x} cy={average} r="2.5" fill="#e6b766"/></g>;})}</svg><p>Blue: reported range · gold: reported average · shared maximum {formatISK(maximum)} ISK. Chart geometry is rounded; positive values smaller than one plot unit use a one-unit marker. Exact table values remain unchanged.</p></>:<p>No reported dates in this accepted response window; price evidence is absent.</p>}</figure>;
}
export function MarketHistoryCounts({result,kind}:{result:MarketHistoryResponse;kind:'volume'|'orderCount'}){
 const id=useId(),label=kind==='volume'?'Reported volume':'Reported order count',unit=kind==='volume'?'units':'orders',maximum=decimalMaximum(result.rows.map(row=>String(row[kind])));
 return <figure className="analytics-figure"><figcaption id={id}>{label} by UTC date</figcaption><p className="overview-hint">Counts from returned dates only. Missing dates are not filled with zero; this chart has its own {unit} scale.</p>{result.rows.length?<><div className="timeline-scale"><span>{result.window.startUTC}</span><span>{lastDay(result.window)}</span></div><svg viewBox="0 0 760 180" className="queue-timeline" role="img" aria-labelledby={id}><desc>{`${label}, spaced by actual UTC dates. Exact counts follow in the table.`}</desc><line x1="20" x2="740" y1="155" y2="155" stroke="#527587"/>{result.rows.map(row=>{const value=String(row[kind]),size=height(value,maximum);return <g key={row.date}><title>{`${row.date}: ${value} ${unit}`}</title>{size?<rect x={xFor(row.date,result.window)-2} y={155-size} width="4" height={size} fill="#81cbe8"/>:<circle cx={xFor(row.date,result.window)} cy="155" r="2" fill="#81cbe8"/>}</g>;})}</svg><p>Shared maximum {formatISK(maximum)} {unit}. A baseline dot marks an observed zero; tiny positive counts use a minimum one-unit marker. Counts are not inferred sales capacity.</p></>:<p>No returned dates provide {unit} observations in this window.</p>}</figure>;
}
export function MarketHistoryResults({result,isCurrent}:{result:MarketHistoryResponse;isCurrent:()=>boolean}){
 const id = useId(), [selected, setDate] = useState('all');
 const available = (value: string) => value === 'all' || result.rows.some(row => row.date === value);
 const date = available(selected) ? selected : 'all';
 const rows = date === 'all' ? result.rows : result.rows.filter(row => row.date === date);
 const select = (value: string) => { if (isCurrent() && available(value)) setDate(value); };
 return <><div className="overview-grid"><article className="overview-card"><h3>Reported window</h3><p>{result.window.startUTC} through {lastDay(result.window)} UTC · {result.window.days} completed days</p><p>{result.window.reportedDays} returned dates · {result.window.missingDays} dates without a returned row</p><p>Missing dates are unknown observations, not zero activity or complete history.</p></article><article className="overview-card"><h3>Totals across returned dates</h3><p>{formatISK(result.totalReportedVolume)} reported units · {formatISK(result.totalReportedOrderCount)} reported orders</p><p>Mean reported daily volume: {result.averageVolumePerReportedDay===null?'unknown (no returned dates)':`${formatISK(result.averageVolumePerReportedDay)} units, rounded to two decimals`}</p><p>This mean uses returned dates only. It is not a forecast or an average across missing days.</p></article><MarketHistoryWindow result={result}/></div><MarketHistoryPrices result={result}/><MarketHistoryCounts result={result} kind="volume"/><MarketHistoryCounts result={result} kind="orderCount"/><section className="overview-card analytics-section"><h3>Exact daily observations</h3><p>Charts and totals above use all returned dates in the requested window. This table filter is local and makes no request.</p><div className="overview-controls"><label htmlFor={id+'-date'}>UTC date<select id={id+'-date'} value={date} onChange={e=>select(e.target.value)}><option value="all">All returned dates</option>{result.rows.map(row=><option key={row.date} value={row.date}>{row.date}</option>)}</select></label><button type="button" className="small" onClick={()=>select('all')}>Show all dates</button></div><div className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Exact regional market history"><table className="workspace-table"><caption>{rows.length} displayed of {result.rows.length} returned UTC dates · public region {result.regionId} · type {result.typeId}</caption><thead><tr><th scope="col">UTC date</th><th scope="col">Lowest ISK</th><th scope="col">Average ISK</th><th scope="col">Highest ISK</th><th scope="col">Volume</th><th scope="col">Order count</th></tr></thead><tbody>{rows.map((row:MarketHistoryRow)=><tr key={row.date}><th scope="row">{row.date}</th><td>{formatISK(row.lowestISK)}</td><td>{formatISK(row.averageISK)}</td><td>{formatISK(row.highestISK)}</td><td>{formatISK(String(row.volume))}</td><td>{formatISK(String(row.orderCount))}</td></tr>)}</tbody></table></div>{!rows.length&&<p>No daily rows were returned in this accepted window. Reported sums of zero do not establish zero market activity.</p>}</section></>;
}
export default function MarketHistoryPanel({openConnections}:{openConnections:()=>void}){
 const id=useId(),[region,setRegion]=useState(''),[type,setType]=useState(''),[days,setDays]=useState('30'),[result,setResult]=useState<MarketHistoryResponse|null>(null),[errorMessage,setError]=useState(''),[needsSignIn,setSignedOut]=useState(false),[pending, setPending] = useState<AbortController | null>(null),[feedbackContext,setFeedbackContext]=useState(''),[generation,setGeneration]=useState(0);
 const request=useRef<AbortController|null>(null),mounted=useRef(true),accepted=useRef<MarketHistoryResponse|null>(null),[acceptedContext,setAcceptedContext]=useState(''),currentGeneration=useRef(0),selection=useRef<{ value: string } | null>(null),context=JSON.stringify([region,type,days]);
 const busy=pending !== null && feedbackContext===context,error=feedbackContext===context?errorMessage:'',signedOut=feedbackContext===context&&needsSignIn;
 const [renderedContext, setRenderedContext] = useState({ value: context });
 if (renderedContext.value !== context) { setRenderedContext({ value: context }); setAcceptedContext(''); setResult(null); setFeedbackContext(context); setPending(null); setError(''); setSignedOut(false); }
 useLayoutEffect(()=>{selection.current=renderedContext;return()=>{if(selection.current!==renderedContext)return;selection.current=null;accepted.current=null;request.current?.abort();request.current=null;};},[renderedContext]);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;accepted.current=null;request.current?.abort();};},[]);
 function clear(){setFeedbackContext(context);request.current?.abort();request.current=null;accepted.current=null;setAcceptedContext('');setResult(null);setError('');setSignedOut(false);setPending(null);currentGeneration.current++;setGeneration(value=>value+1);}
 function edit(key:'region'|'type'|'days',value:string){selection.current=null;setRenderedContext({ value: context });clear();if(key==='region')setRegion(value);else if(key==='type')setType(value);else setDays(value);}
 const visible = result !== null && acceptedContext === context ? result : null;
  // A reply can arrive before React replaces the controls still on screen.
  const committed = useRef<typeof result>(null), reading = useRef(false);
  useLayoutEffect(() => { committed.current = visible; }, [visible]);
  const active = () => mounted.current && selection.current === renderedContext &&
    currentGeneration.current === generation;
  const isCurrent = () => active() && visible !== null && committed.current === visible;
  // EveRefresh can request a due read before this panel's layout effect runs.
  const ownsRequest = () => active() && accepted.current === visible;
  const canStart = () => ownsRequest() && !busy && !(request.current && reading.current);
  const canRead = () => visible !== null && canStart();
  function cancel() {
    if (busy && pending === request.current && ownsRequest() && reading.current) clear();
  }
 async function load(refresh = false){if(!mounted.current||selection.current!==renderedContext)return;
  if (!canStart()) return;
  if (!refresh) clear();
  const number=(value:string,max=Number.MAX_SAFE_INTEGER)=>/^\d+$/.test(value)&&Number.isSafeInteger(Number(value))&&Number(value)>0&&Number(value)<=max?Number(value):null,regionId=number(region),typeId=number(type),count=number(days,90);if(regionId===null||typeId===null||count===null){setError('Enter positive public region and item IDs, and 1–90 days.');return;}const controller=new AbortController();request.current=controller;reading.current=true;setPending(controller);try{const value=await marketHistoryRequest({regionId,typeId,days:count},controller.signal);if(mounted.current&&selection.current===renderedContext&&request.current===controller&&!controller.signal.aborted){accepted.current=value;setAcceptedContext(context);setResult(value);}}catch(failure){if(!mounted.current||selection.current!==renderedContext||request.current!==controller||controller.signal.aborted)return;if (refresh) clear(); setError((failure as Error).message);setSignedOut(failure instanceof ConnectionResponseError&&failure.status===401);}finally{if(mounted.current&&selection.current===renderedContext&&request.current===controller){reading.current=false;setPending(null);}}}
 return <section aria-labelledby={id+'-heading'}><div className="overview-heading"><div><p className="eyebrow">PUBLIC MARKET · READ ONLY</p><h2 id={id+'-heading'}>Regional market history</h2></div><button type="button" className="small" onClick={openConnections}>Connection settings</button></div><div className="overview-controls"><label htmlFor={id+'-region'}>Public region ID<input id={id+'-region'} inputMode="numeric" value={region} onChange={e=>edit('region',e.target.value)}/></label><label htmlFor={id+'-type'}>Item type ID<input id={id+'-type'} inputMode="numeric" value={type} onChange={e=>edit('type',e.target.value)}/></label><label htmlFor={id+'-days'}>Completed UTC days (1–90)<input id={id+'-days'} inputMode="numeric" value={days} onChange={e=>edit('days',e.target.value)}/></label><button type="button" className="button secondary" disabled={busy} onClick={()=>void load()}>{busy?'Loading public history…':visible?'Refresh public history':'Load public history'}</button>{busy&&<button type="button" className="small" onClick={cancel}>Cancel</button>}</div><p className="overview-hint">One manually selected public region and item. No character, corporation or station is inferred. Opening this view and editing selections make no request. No market history is saved.</p>
    <EveRefresh data={visible} busy={busy} error={error}
      onRefresh={() => canRead() ? load(true) : undefined} cancel={() => request.current?.abort()}/>
    {error&&<div className="alert" role="alert">{error}{signedOut&&<p><a href="/signin-with-chatgpt?return_to=%2F" target="_top">Sign in with ChatGPT</a></p>}</div>}<p className="overview-state" role="status">{busy?'Reading selected public regional history…':visible?`${visible.sourceFreshness} public source evidence`:'Enter public IDs, then load history. No observations loaded.'}</p>{visible&&<><div className="overview-coverage"><strong>Returned public market history</strong><span>{visible.window.reportedDays} returned dates · {visible.sourceFreshness} source</span></div><MarketHistoryResults key={generation} result={visible} isCurrent={isCurrent}/><details className="overview-freshness"><summary>Public source and coverage</summary><p>Public region {visible.regionId} · item type {visible.typeId}</p><p>Assessed: {utcTime(visible.generatedAt)} · fetched {utcTime(visible.sources[0].retrievedAt)} · expiry {utcTime(visible.sources[0].cacheExpires)} · last modified {utcTime(visible.sources[0].lastModified)}</p>{visible.limitations.map((note,i)=><p key={i}>{note}</p>)}</details></>}</section>;
}
