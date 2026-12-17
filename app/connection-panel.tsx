'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { callbackError, connectionAccessPreset, connectionRequest, connectionStatus, ConnectionResponseError, reconnectAuthorization, reconnectReviewIsCurrent, reviewReconnect, selectedConnectionScopes, signInUrl, type ConnectionStatus, type ReconnectReview } from './lib/connection-client';
import OverviewPanel from './overview-panel';
import type { TripWriteState } from './supply-panel';
import { overviewDestination, type OverviewShortcut, type OverviewDestination } from './lib/overview-navigation';
type OverviewHandoff = { shortcut: OverviewShortcut; target: OverviewDestination; context: string; generation: number };
import WorkspaceNavigation, { type WorkspaceDestination } from './workspace-navigation';
import {
  BlueprintAnalyticsPanel, CalendarAnalyticsPanel, CharacterAnalyticsPanel,
  CharacterPanel, CloneAnalyticsPanel, ContactsAnalyticsPanel,
  ContractsAnalyticsPanel, CorporationPanel, HistoricalOrdersPanel,
  IndustryAnalyticsPanel, InventoryAnalyticsPanel, MailAnalyticsPanel,
  ManufacturingPanel, SupplyPanel, MarketHistoryPanel, MarketTransactionsPanel,
  NotificationsAnalyticsPanel, OrderAnalyticsPanel, PersonalFreelancePanel,
  SavedFittingsPanel, WalletAnalyticsPanel, WalletHistoryPanel,
} from './workspace-panels';
type CopyField = 'callback' | 'scopes';
type SetupCopy = { field: CopyField; value: string; state: 'pending' | 'copied' | 'unavailable' };

function SetupCopyControls({status, scopes, statusLoading}: {status: ConnectionStatus | null; scopes: readonly string[]; statusLoading: boolean}) {
 const callbackUrl = status?.callbackUrl ?? '';
 const scopeList = scopes.join('\n');
 const [attempt, setAttempt] = useState<SetupCopy | null>(null);
 if (attempt && attempt.value !== (attempt.field === 'callback' ? callbackUrl : scopeList)) {
  setAttempt(null);
 }

 async function copy(field: CopyField, value: string) {
  const next: SetupCopy = { field, value, state: 'pending' };
  setAttempt(next);
  let state: 'copied' | 'unavailable';
  try { await navigator.clipboard.writeText(value); state = 'copied'; }
  catch { state = 'unavailable'; }
  setAttempt(current => current === next ? { ...next, state } : current);
 }

 return <>
   <label>Callback URL</label><div className="copy"><code>{callbackUrl || (statusLoading ? 'Loading callback URL…' : 'Callback URL unavailable. Retry connection status.')}</code><button disabled={!callbackUrl} onClick={()=>copy('callback', callbackUrl)}>Copy</button></div>
   <details><summary>Application details &amp; read scopes</summary><p>Website URL: {status ? <a href={status.setupUrl}>{status.setupUrl}</a> : statusLoading ? 'Loading website URL…' : 'Website URL unavailable.'}</p><p>Description: Private read-only review of EVE character data.</p><p>Add these scopes to the developer application. This list matches your access selection in Step 2, including the exact retained permissions when reviewing a reconnect.</p><pre>{scopes.length?scopeList:statusLoading?'Loading scope list…':'No supported permissions are selected. Review Step 2 or reload connection status.'}</pre><button className="small" disabled={!scopes.length} onClick={()=>copy('scopes', scopeList)}>Copy scope list</button><p>EVE calls the planetary-data scope “manage_planets”; OptiEVE uses it only to read your colonies.</p><p>No Client Secret is needed. Your EVE password is entered only on EVE’s login page.</p></details>
   {attempt?.state === 'copied' && <p className="notice" role="status">{attempt.field === 'callback' ? 'Callback URL copied.' : 'Scope list copied.'}</p>}
   {attempt?.state === 'unavailable' && <p className="alert" role="alert">Copy unavailable. Select and copy the {attempt.field === 'callback' ? 'callback URL' : 'scope list'} shown.</p>}
 </>;
}

type DesktopSignIn = { start: (url:string)=>Promise<void>; cancel: ()=>Promise<void> };
const emptyWorkspace = { characters: [] };
// Server-rendered links work immediately. The workspace needs its event handlers.
const subscribeToReadiness = () => () => {};

export function LocalPreview({signedIn}:{signedIn:boolean}) {
 return <ConnectionPanel key={signedIn ? 'preview' : 'welcome'} preview={signedIn ? 'signed-in' : 'signed-out'} />;
}

type ConnectionPanelProps = { desktop?: DesktopSignIn; preview?: never } |
 { desktop?: never; preview: 'signed-in' | 'signed-out' };

export default function ConnectionPanel({desktop,preview}:ConnectionPanelProps={}){
 const interactive = useSyncExternalStore(subscribeToReadiness, () => true, () => false);
 const [waiting,setWaiting]=useState(false);
 const [cancelling,setCancelling]=useState(false);
 const cancelSignInButton=useRef<HTMLButtonElement|null>(null);
 const startSignInButton=useRef<HTMLButtonElement|null>(null);
 const restoreSignIn=useRef(false);
 const [status,setStatus]=useState<ConnectionStatus|null>(null),[clientId,setClientId]=useState(''),[corporation,setCorporation]=useState(false),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[error,setError]=useState('');
 const [statusLoading,setStatusLoading]=useState(!preview),[statusError,setStatusError]=useState(''),[signedOut,setSignedOut]=useState(false);
 const disconnectScope=desktop?'this desktop profile':'this hosted instance';
 const [disconnectId,setDisconnectId]=useState<number|null>(null);
 // Only explicit trip writes survive workspace navigation. Do not retain a
 // stock snapshot, profile or plan when the Supply Manager panel unmounts.
 const [tripWrites,setTripWrites]=useState<TripWriteState[]>([]);
 const [tab,setTab]=useState<WorkspaceDestination>('overview');
 const [handoff,setHandoff]=useState<OverviewHandoff|null>(null);
 const [navigationRevision,setNavigationRevision]=useState(0);
 const navigationEpoch=useRef(0),handoffRef=useRef<OverviewHandoff|null>(null);
 const navigationState=useRef<{status:ConnectionStatus|null;ready:boolean;tab:WorkspaceDestination}>({status:null,ready:false,tab:'overview'});
 const navigationReady=!!status?.configured&&!statusLoading&&!statusError&&!signedOut&&!busy;
 useLayoutEffect(()=>{navigationState.current={status,ready:navigationReady,tab};return()=>{navigationState.current.ready=false;};},[status,navigationReady,tab,navigationRevision]);
 const workspaceContent=useRef<HTMLDivElement|null>(null);
 useLayoutEffect(()=>{
  if(waiting)cancelSignInButton.current?.focus();
  else if(restoreSignIn.current){
   restoreSignIn.current=false;
   (startSignInButton.current??workspaceContent.current)?.focus();
  }
 },[waiting]);
 async function cancelSignIn(){
  if(!waiting||!desktop||cancelling)return;
  setCancelling(true);
  setError('');
  try{
   await desktop.cancel();
   restoreSignIn.current=true;
   setWaiting(false);
   setBusy(false);
   setNotice('Sign-in cancelled. You can try again when ready.');
  }catch{setError('Could not cancel sign-in. If you already authorized, wait for the connection result.');}
  finally{setCancelling(false);}
 }
 const focusRevision=useRef<number|null>(null);
 function focusWorkspace(){
  workspaceContent.current?.focus({preventScroll:true});
  workspaceContent.current?.scrollIntoView({block:'start'});
 }
 // Only move focus after the requested content has committed. Status refreshes
 // and arrow-key changes in the compact selector must not steal focus.
 useLayoutEffect(()=>{
  if(focusRevision.current!==navigationRevision)return;
  focusRevision.current=null;
  focusWorkspace();
 },[navigationRevision]);
 function selectTab(next:WorkspaceDestination,{keepFocus=false}={}){
  if(navigationState.current.tab===next&&!handoffRef.current){
   if(!keepFocus)focusWorkspace();
   return;
  }
  const revision=++navigationEpoch.current;
  focusRevision.current=keepFocus?null:revision;
  setDisconnectId(null);setNavigationRevision(revision);navigationState.current.tab=next;handoffRef.current=null;setHandoff(null);setTab(next);
 }
 const [corporationFeatures,setCorporationFeatures]=useState<string[]>([]);
 const [accessPreset,setAccessPreset]=useState<'character'|'all'|'custom'>('character');
 const [reconnectReview,setReconnectReview]=useState<ReconnectReview|null>(null);
 const accessReview=useRef<HTMLElement|null>(null);
 const restoreDisconnect=useRef<number|null>(null);
 const requestSequence=useRef(0);
 const reload=useCallback(async()=>{
  setNavigationRevision(++navigationEpoch.current);if(handoffRef.current)setTab('overview');handoffRef.current=null;setHandoff(null);navigationState.current.ready=false;
  const sequence=++requestSequence.current;setDisconnectId(null);setStatusLoading(true);setStatusError('');setSignedOut(false);
  try {
   const value=connectionStatus(await connectionRequest('status'));
   if(sequence!==requestSequence.current)return false;
   // Hosted actions require the configured site origin. Desktop uses a
   // separate registration website and loopback callback.
   if(!desktop && (value.setupUrl!==window.location.origin || value.callbackUrl!==window.location.origin+'/eve/callback')) {
    throw new ConnectionResponseError('The dashboard and EVE registration addresses disagree. Open the configured Site or correct EVE_SITE_ORIGIN on this Site, then try again.');
   }
   setStatus(value);
   // A new connection status can represent a new session, even for the same pilot.
   setTripWrites(writes=>writes.filter(entry=>!('confirmation' in entry)&&value.characters.some(c=>
    c.characterId===entry.action.characterId&&c.corporationId===entry.action.corporationId)));
   setClientId(value.clientId||'');
   setReconnectReview(current=>current&&reconnectReviewIsCurrent(value,current)?current:null);
   return true;
  }
  catch(e){if(sequence!==requestSequence.current)return false;setStatus(null);setReconnectReview(null);setStatusError((e as Error).message);const signedOut=e instanceof ConnectionResponseError&&e.status===401;if(signedOut)setTripWrites([]);setSignedOut(signedOut);return false;}
  finally{if(sequence===requestSequence.current)setStatusLoading(false);}
 },[desktop]);
 const invalidateStatusRequests=useCallback(()=>{requestSequence.current++;navigationEpoch.current++;navigationState.current.ready=false;},[]);
 useEffect(()=>{
  // The mock has no EVE connection, D1 database or OAuth return state.
  if(preview)return;
  void reload();
  const q=new URLSearchParams(location.search);
  // Consume browser-only OAuth redirect state once, after server hydration.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  if(q.get('eve')==='connected')setNotice(desktop?'Character connected on this PC. Load an overview to get started.':'Character connected. Load an overview or use the OptiEVE plugin in ChatGPT.');
  if(q.get('eve')==='failed')setError(callbackError(q.get('reason')));
  if(q.get('eve')==='cancelled')setError('EVE authorization was cancelled. You can start again below.');
  if(q.size)history.replaceState(null,'','/');
  return invalidateStatusRequests;
 },[reload,invalidateStatusRequests,desktop,preview]);
 async function connect() {
  setDisconnectId(null);
  setNotice('');
  setBusy(true);
  setError('');
  try {
   if (!status) throw new ConnectionResponseError('Reload connection status before continuing.');
   const selectedId = clientId.trim();
   let body;
   if (reconnectReview) {
    body = await reconnectAuthorization(status,reconnectReview);
   } else {
    selectedConnectionScopes(status,{corporation,corporationFeatures});
    if (!status.configured || selectedId !== status.clientId) {
     await connectionRequest('config',{clientId:selectedId});
     // Save and redirect are separate requests. A failed redirect must not
     // leave the previous ID as the comparison value on the next attempt.
     setStatus({...status,configured:true,clientId:selectedId});
     setClientId(selectedId);
    }
    body = {corporation,corporationFeatures,clientId:selectedId};
   }
   const result = await connectionRequest('connect',body);
   const url=signInUrl(result,selectedId,scopes);
   if(desktop){
    await desktop.start(url);
    setWaiting(true);
   }else window.location.assign(url);
  } catch (e) {
   setError((e as Error).message);
   if (e instanceof ConnectionResponseError && (e.status===401 || e.status===409)) void reload();
   setBusy(false);
  }
 }
 function choosePreset(preset:'character'|'all'){if(!status)return;setDisconnectId(null);const selection=connectionAccessPreset(status,preset);setReconnectReview(null);setAccessPreset(preset);setCorporation(selection.corporation);setCorporationFeatures(selection.corporationFeatures);setError('');setNotice('');}
 function reconnect(id:number){if(!status)return;setDisconnectId(null);try{setReconnectReview(reviewReconnect(status,id));setError('');setNotice('');accessReview.current?.focus();accessReview.current?.scrollIntoView({block:'start'});}catch(e){setError((e as Error).message);}}
 function cancelDisconnect() {
  restoreDisconnect.current=disconnectId;
  setDisconnectId(null);
 }
 function disconnectKey(event:React.KeyboardEvent<HTMLButtonElement>) {
  if(event.key!=='Escape')return;
  event.preventDefault();
  cancelDisconnect();
 }
 async function disconnect(id:number) {
  if (id!==disconnectId || busy || statusLoading) return;
  setDisconnectId(null);
  setBusy(true);
  setError('');
  try {
   await connectionRequest('disconnect',{characterId:id,confirmEraseHistory:true});
   setTripWrites(writes=>writes.filter(({action})=>action.characterId!==id));
   setNotice(`Disconnected this character and permanently erased their saved wallet history, supply profiles and pending trips in ${disconnectScope} only. Your pending sign-ins here were cancelled. You can revoke the grant on EVE’s Authorized Applications page.`);
   await reload();
  } catch (e) {
   setError((e as Error).message);
   if (e instanceof ConnectionResponseError && e.status===401) void reload();
  } finally { setBusy(false); }
 }
 const context=JSON.stringify(status?.characters??[]),callbackEpoch=navigationRevision;
 const handoffIsCurrent=!handoff||(handoff.context===context&&status?.characters.some(character=>character.characterId===handoff.shortcut.characterId));
 const seed=handoffIsCurrent?handoff:null;
 function openOverviewSection(shortcut:OverviewShortcut){
  const live=navigationState.current,target=overviewDestination(shortcut);
  if(!target||!live.ready||live.tab!=='overview'||navigationEpoch.current!==callbackEpoch||JSON.stringify(live.status?.characters??[])!==context||!live.status?.characters.some(character=>character.characterId===shortcut.characterId))return;
  const next={shortcut:{sectionId:shortcut.sectionId,characterId:shortcut.characterId,view:shortcut.view},target,context,generation:++navigationEpoch.current};
  focusRevision.current=next.generation;
  setNavigationRevision(next.generation);handoffRef.current=next;navigationState.current.tab=target.destination;setHandoff(next);setTab(target.destination);
 }
 const features=status?.corporationFeatures??[];
 const selection={corporation,corporationFeatures};
 const validSelection=features.length===0?corporationFeatures.length===0:corporationFeatures.every(id=>features.some(feature=>feature.id===id));
 const scopes=reconnectReview?.scopes??(status&&validSelection?selectedConnectionScopes(status,selection):[]);
 // Share the empty workspaces without fabricating a client ID, grants or callback.
 const workspace=preview==='signed-in'?emptyWorkspace:status;
 const dispatch = tab === 'supply' && interactive && preview !== 'signed-out';
 return <main className={dispatch ? 'shell dispatch-shell' : 'shell'}>
  <header><div className="brand"><span className="mark">O</span><span>Opti<span className="muted">EVE</span></span></div><span className="badge">{preview?'LOCAL PREVIEW':desktop?'DESKTOP · READ ONLY':'PRIVATE · READ ONLY'}</span></header>
  {!dispatch && <section className="hero">
   <p className="eyebrow">{preview?'SYNTHETIC DATA':desktop?'SAVED ON THIS PC':'YOUR OPERATIONS, CONNECTED'}</p>
   <h1>Your EVE operations,<br/>at a glance.</h1>
   <p className="intro">{preview==='signed-out'?'Try the manufacturing demo or use a mock sign-in to explore the dashboard. No account is required.':preview?'Signed in locally with a sample identity. Explore the empty workspaces or try a manufacturing job with sample data.':desktop?'Explore the demo offline or connect a character to review your finances, training and industry. Portable saves history in its Data folder. Setup uses your Windows profile.':'A private overview of your finances, training and work in progress. Connect your characters and bring the details into the conversation.'}</p>
   <div className="hero-actions">
    {preview==='signed-out'&&<a className="button primary" href="/signin-with-chatgpt?return_to=%2F" target="_top">Try mock sign-in</a>}
    {preview==='signed-in'&&<a className="button secondary" href="/signout-with-chatgpt?return_to=%2F" target="_top">Sign out of preview</a>}
    {status&&!statusLoading&&!status.characters.length&&tab!=='connections'&&<button type="button" className="button primary" onClick={()=>selectTab('connections')}>Connect a character</button>}
    <a className="button secondary" href="/demo">Explore the synthetic manufacturing demo</a>
   </div>
  </section>}
  {waiting&&desktop&&<div className="notice">
   <span role="status" id="browser-step">{cancelling?'Cancelling sign-in…':'Finish EVE sign-in in your browser, then return here.'}</span>{' '}
   <button ref={cancelSignInButton} type="button" className="small" aria-disabled={cancelling} aria-describedby="browser-step" onClick={()=>void cancelSignIn()}>Cancel sign-in</button>
  </div>}
  {preview!=='signed-out'&&!interactive&&<p className="notice" role="status">Loading the dashboard…</p>}
  {preview!=='signed-out'&&interactive&&<>
  <button type="button" className="workspace-skip" onClick={focusWorkspace}>Skip to workspace content</button>
  <WorkspaceNavigation current={tab} select={selectTab}/>
  <div ref={workspaceContent} className="workspace-content" role="region" aria-label="Workspace content" tabIndex={-1}>
  {!handoffIsCurrent&&<p className="overview-state" role="status">Connection selection changed. Open the overview or choose a workspace again.</p>}
  {error&&<div className="alert" role="alert">{error}</div>}{notice&&<div className="notice" role="status">{notice}</div>}
  {statusError&&<div className="alert" role="alert"><p>{statusError}</p>{signedOut&&<a className="button secondary" href="/signin-with-chatgpt?return_to=%2F" target="_top">Sign in with ChatGPT</a>} <button className="small" disabled={statusLoading||busy} onClick={()=>void reload()}>Try again</button></div>}
  {tab==='training'&&workspace&&!statusLoading&&handoffIsCurrent&&<CharacterAnalyticsPanel key={'training-'+JSON.stringify(workspace.characters)+(seed?':'+seed.generation:'')} initialCharacterId={seed?.shortcut.characterId} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='clones'&&workspace&&!statusLoading&&<CloneAnalyticsPanel key={'clones-'+JSON.stringify(workspace.characters)} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='calendar'&&workspace&&!statusLoading&&<CalendarAnalyticsPanel key={'calendar-'+JSON.stringify(workspace.characters)} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='freelance'&&workspace&&!statusLoading&&handoffIsCurrent&&<PersonalFreelancePanel key={'freelance-'+JSON.stringify(workspace.characters)+(seed?':'+seed.generation:'')} initialCharacterId={seed?.shortcut.characterId} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='contacts'&&workspace&&!statusLoading&&handoffIsCurrent&&<ContactsAnalyticsPanel key={'contacts-'+JSON.stringify(workspace.characters)} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='notifications'&&workspace&&!statusLoading&&handoffIsCurrent&&<NotificationsAnalyticsPanel key={'notifications-'+JSON.stringify(workspace.characters)} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='mail'&&workspace&&!statusLoading&&handoffIsCurrent&&<MailAnalyticsPanel key={'mail-'+JSON.stringify(workspace.characters)} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='fittings'&&workspace&&!statusLoading&&handoffIsCurrent&&<SavedFittingsPanel key={'fittings-'+JSON.stringify(workspace.characters)} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='historicalOrders'&&workspace&&!statusLoading&&<HistoricalOrdersPanel key={'historicalOrders-'+JSON.stringify(workspace.characters)} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='orders'&&workspace&&!statusLoading&&handoffIsCurrent&&<OrderAnalyticsPanel key={'orders-'+JSON.stringify(workspace.characters)+(seed?':'+seed.generation:'')} initialCharacterId={seed?.shortcut.characterId} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='marketHistory'&&status&&!statusLoading&&<MarketHistoryPanel key={'market-history-'+JSON.stringify(status.characters)} openConnections={()=>selectTab('connections')}/>}
  {tab==='market'&&workspace&&!statusLoading&&<MarketTransactionsPanel key={'market-'+JSON.stringify(workspace.characters)} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='contracts'&&workspace&&!statusLoading&&handoffIsCurrent&&<ContractsAnalyticsPanel key={'contracts-'+JSON.stringify(workspace.characters)+(seed?':'+seed.generation:'')} initialCharacterId={seed?.shortcut.characterId} initialEntity={seed?.target.entity} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='blueprints'&&workspace&&!statusLoading&&<BlueprintAnalyticsPanel key={'blueprints-'+JSON.stringify(workspace.characters)} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='inventory'&&workspace&&!statusLoading&&<InventoryAnalyticsPanel key={'inventory-'+JSON.stringify(workspace.characters)} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='jobs'&&workspace&&!statusLoading&&handoffIsCurrent&&<IndustryAnalyticsPanel key={'jobs-'+JSON.stringify(workspace.characters)+(seed?':'+seed.generation:'')} initialCharacterId={seed?.shortcut.characterId} initialEntity={seed?.target.entity} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='wallet'&&workspace&&!statusLoading&&handoffIsCurrent&&<div key={'wallet-'+JSON.stringify(workspace.characters)+(seed?':'+seed.generation:'')}><WalletAnalyticsPanel initialCharacterId={seed?.shortcut.characterId} characters={workspace.characters} openConnections={()=>selectTab('connections')}/><WalletHistoryPanel refreshConnections={()=>void reload()} initialCharacterId={seed?.shortcut.characterId} characters={workspace.characters} openConnections={()=>selectTab('connections')}/></div>}
  {tab==='overview'&&workspace&&!statusLoading&&<OverviewPanel onOpenSection={navigationReady?openOverviewSection:undefined} key={JSON.stringify(workspace.characters)} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='corporation'&&workspace&&!statusLoading&&handoffIsCurrent&&<CorporationPanel key={JSON.stringify(workspace.characters)+(seed?':'+seed.generation:'')} initialCharacterId={seed?.shortcut.characterId} initialView={seed?.target.corporationView} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='reputation'&&workspace&&!statusLoading&&<CharacterPanel key={'reputation-'+JSON.stringify(workspace.characters)} mode="reputation" characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab==='industry'&&workspace&&!statusLoading&&<CharacterPanel key={'industry-'+JSON.stringify(workspace.characters)} mode="industry" characters={workspace.characters} openConnections={()=>selectTab('connections')}/> }
  {tab==='supply'&&workspace&&!statusLoading&&<SupplyPanel demo={!!preview} key={'supply-'+JSON.stringify(workspace.characters)} characters={workspace.characters} openConnections={()=>selectTab('connections')} writes={tripWrites} setWrites={setTripWrites}/>}
  {tab==='manufacturing'&&workspace&&!statusLoading&&<ManufacturingPanel demo={!!preview} key={'manufacturing-'+JSON.stringify(workspace.characters)} characters={workspace.characters} openConnections={()=>selectTab('connections')}/>}
  {tab!=='connections'&&statusLoading&&<p className="overview-state" role="status">Loading connection status…</p>}
  {preview&&(tab==='connections'||tab==='marketHistory')&&<section className="panel overview-empty">
   <h2>{tab==='connections'?'Connecting a character':'Regional market history'}</h2>
   <p>The local preview uses sample data. To use live EVE data, open the Windows app or follow the Hosted setup guide in the README.</p>
   <a className="button secondary" href="/demo">Explore the synthetic manufacturing demo</a>
  </section>}
  {!preview&&tab==='connections'&&<div className="grid"><section className="panel"><div className="section-title"><span className="step">01</span><h2>{status?.configured?'EVE application ready':'Register your EVE application'}</h2></div>
   <p>{desktop?'Register the desktop callback separately. Sign-in opens in your browser. Return here to check the result.':'This one-time setup gives your private connector permission to use EVE’s official sign-in.'}</p>
   {status&&!statusLoading&&!status.configured&&<><a className="button secondary" href="https://developers.eveonline.com/applications" target="_blank" rel="noreferrer">Open EVE Developer Applications ↗</a><ol><li>Create an application named <strong>OptiEVE</strong>.</li><li>Select <strong>Authentication &amp; API Access</strong> if a connection type is requested.</li><li>Use the callback URL below and add the read scopes shown.</li><li>Create the application, then copy its <strong>Client ID</strong> here.</li></ol></>}
   <SetupCopyControls status={statusLoading?null:status} scopes={statusLoading?[]:scopes} statusLoading={statusLoading}/>
   <label htmlFor="clientId">Client ID</label><input id="clientId" value={clientId} onChange={e=>setClientId(e.target.value)} placeholder="Paste the public Client ID" autoComplete="off" spellCheck={false} disabled={busy||statusLoading||!status||!!status?.characters.length}/>
  </section><div><section ref={accessReview} tabIndex={-1} className="panel access-review" aria-labelledby="authorization-heading"><div className="section-title"><span className="step">02</span><h2 id="authorization-heading">{reconnectReview?'Reconnect '+reconnectReview.name:'Add a character or change access'}</h2></div>
   <p>{reconnectReview?'Review the permissions to keep, then choose this character on EVE’s sign-in page.':'Choose the intended character on EVE’s sign-in page. This selection replaces the requested permissions for that character, or adds a new connection.'}</p>
   <fieldset className="access-presets"><legend>Read access</legend>
    {reconnectReview&&<label className="check"><input type="radio" name="read-access" aria-label="Keep existing permissions" checked readOnly disabled={busy}/><span><strong>Keep existing permissions</strong><small>Retain this character’s supported saved permissions. Newly available read permissions are not added.</small></span></label>}
    <label className="check"><input type="radio" name="read-access" aria-label="Character only" checked={!reconnectReview&&accessPreset==='character'} onChange={()=>choosePreset('character')} disabled={busy||statusLoading||!status}/><span><strong>Character only</strong><small>All supported character reads, including finances, inventory, training, private mail and current location.</small></span></label>
    <label className="check"><input type="radio" name="read-access" aria-label="All read-only access" checked={!reconnectReview&&accessPreset==='all'} onChange={()=>choosePreset('all')} disabled={busy||statusLoading||!status}/><span><strong>All read-only access</strong><small>All supported character and corporation reads. EVE corporation roles still control which data is available.</small></span></label>
   </fieldset>
   <div className="access-selection" role="status"><strong>{reconnectReview?'Keep existing permissions':accessPreset==='all'?'All read-only access':accessPreset==='custom'?'Custom read access':'Character only'} · {scopes.length} read permissions</strong>
    {reconnectReview?<><p>This reconnect preserves the selected permissions for {reconnectReview.name}. Choosing a preset above starts a new permission selection instead.</p>{reconnectReview.omittedScopeCount>0&&<p>{reconnectReview.omittedScopeCount} unsupported saved {reconnectReview.omittedScopeCount===1?'permission will':'permissions will'} not be requested.</p>}{!scopes.length&&<p>No supported permissions remain. Choose an access preset to continue.</p>}<button className="small" disabled={busy} onClick={()=>{setReconnectReview(null);setError('');}}>Cancel reconnect review</button></>:<p>Review the scope list in Step 1 and add any missing scopes to your EVE developer application before continuing. Existing character permissions change only after authorization.</p>}
   </div>
   <details className="advanced-access"><summary>Advanced corporation permissions</summary>
    {reconnectReview?<p className="fine">To change permissions, choose Character only or All read-only access above first. Keeping existing permissions preserves even a smaller saved selection.</p>:<fieldset className="permission-options"><legend>Optional corporation reads</legend><p className="fine">Choose individual corporation features. This changes the current preset to Custom read access.</p>
     <label className="check"><input type="checkbox" checked={corporation} onChange={e=>{setCorporation(e.target.checked);setAccessPreset('custom');}} disabled={busy||statusLoading||!status}/><span><strong>Orders, wallet &amp; assets</strong><small>Orders and wallet history require appropriate corporation roles; corporation assets require Director. These are separate from the optional permissions below.</small></span></label>
     {features.map(feature=><label className="check" key={feature.id}><input type="checkbox" checked={corporationFeatures.includes(feature.id)} onChange={event=>{setCorporationFeatures(current=>event.target.checked?[...current,feature.id]:current.filter(id=>id!==feature.id));setAccessPreset('custom');}} disabled={busy||statusLoading||!status}/><span><strong>{feature.label}</strong><small>{feature.description}</small></span></label>)}
     {!features.length&&<p className="fine">Optional corporation permissions are unavailable until the connection service is updated.</p>}</fieldset>}
   </details>
   {!validSelection&&!reconnectReview&&<p className="alert" role="alert">Available permissions changed. Choose an access preset again.</p>}
   <button ref={startSignInButton} className="button primary" onClick={connect} disabled={busy||statusLoading||!clientId.trim()||!status||!scopes.length||(!reconnectReview&&!validSelection)}>{busy?'Working…':'Continue to EVE sign-in →'}</button><p className="fine">Data is fetched when requested. Optional private wallet history is off by default and requires explicit enablement and manual capture. This connection cannot place orders, change prices, move assets or spend ISK. EVE caches data, so updates may take time to appear.</p><a className="button secondary" href="/demo">Explore the synthetic manufacturing demo</a></section>
   <section className="panel connected"><div className="section-title"><span className="step">03</span><h2>Connected characters</h2></div>{!status?<p>{statusLoading?'Loading connection status…':'Connection status is unavailable.'}</p>:status.characters.length===0?<p className="empty">No EVE characters connected yet.</p>:status.characters.map(c=><div className="character" key={c.characterId}><div><strong>{c.name}</strong><small>Character {c.characterId} · Corporation {c.corporationId}</small>{status.scopes.character.some(scope=>!c.scopes.includes(scope))&&<small>New read features available. Choose an access preset to add them; Reconnect keeps existing permissions.</small>}</div>
    {disconnectId===c.characterId?<div>
     <p className="alert" role="alert" id="disconnect-warning">Disconnect {c.name} (character {c.characterId})? This will permanently erase this character’s saved wallet history, supply profiles and pending trips in {disconnectScope} only, even if you never saved a profile. It will cancel all your pending sign-ins here. Other copies and your EVE grant will stay unchanged.</p>
     <div className="character-actions">
      <button className="small" autoFocus aria-describedby="disconnect-warning" disabled={busy||statusLoading} onKeyDown={disconnectKey} onClick={cancelDisconnect}>Cancel</button>
      <button className="small" aria-describedby="disconnect-warning" disabled={busy||statusLoading} onKeyDown={disconnectKey} onClick={()=>void disconnect(c.characterId)}>Disconnect and erase history</button>
     </div>
    </div>:<div className="character-actions">
     <button className="small" aria-label={'Reconnect '+c.name} disabled={busy||statusLoading} onClick={()=>reconnect(c.characterId)}>Reconnect</button>
     <button className="small" aria-label={'Disconnect '+c.name} disabled={busy||statusLoading}
      ref={button=>{
       if(button&&restoreDisconnect.current===c.characterId){
        restoreDisconnect.current=null;
        button.focus();
       }
      }}
      onClick={()=>{setDisconnectId(c.characterId);setError('');setNotice('');}}>Disconnect</button>
    </div>}
   </div>)}{desktop?<p>ChatGPT uses a separate hosted connection. It cannot access this desktop profile.</p>:<><p>In ChatGPT, select <strong>OptiEVE</strong> from your personal plugins. Then ask: “Summarize my market orders and inventory.”</p><a className="text-link" href="https://chatgpt.com/plugins" target="_blank" rel="noreferrer">Open ChatGPT Plugins ↗</a></>}</section></div></div>}
  </div>
  </>}
  {!preview&&<footer>Check source and report timestamps when reading freshness and schedules. Connected through CCP’s ESI API · {desktop?'Windows protects the token key. Character details and history use local storage.':'Access credentials stay encrypted on the server'} · <a href="https://developers.eveonline.com/authorized-apps" target="_blank" rel="noreferrer">Manage EVE authorization ↗</a></footer>}
  </main>;
}
