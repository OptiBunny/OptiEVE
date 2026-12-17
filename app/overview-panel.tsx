'use client';
import EveRefresh from './eve-refresh';
import { useState } from 'react';
import useAnalyticsRead from './use-analytics-read';
import type { Character } from './lib/connection-client';
import { ConnectionResponseError } from './lib/connection-client';
import { formatMetric, overviewRequest } from './lib/overview-client';
import type { Overview, OverviewView } from './lib/overview-types';
import { overviewDestination, type OverviewShortcut } from './lib/overview-navigation';

const statusLabels = { ready: 'Available', partial: 'Limited coverage', needs_permission: 'Permission needed', unavailable: 'Unavailable', error: 'Could not load' };
const time = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export default function OverviewPanel({ characters, openConnections, onOpenSection }: { characters: Character[]; openConnections: () => void; onOpenSection?: (shortcut: OverviewShortcut) => void }) {
  const [characterId, setCharacterId] = useState(characters[0]?.characterId ?? 0);
  const [view, setView] = useState<OverviewView>('personal');
  const read = useAnalyticsRead<Overview>();
  const { result, busy } = read;
  const [error, setError] = useState('');
  const [signedOut, setSignedOut] = useState(false);
  function clear() {
    read.clear(); setError(''); setSignedOut(false);
  }
  async function load(refresh = false) {
    if (refresh && !result?.binding) return;
    if (!characters.some(character => character.characterId === characterId)) return;
    const controller = read.begin(refresh, clear);
    if (!controller) return;
    try {
      const next = await overviewRequest({ characterId, view }, controller.signal, refresh ? result ?? undefined : undefined);
      read.publish(controller, next);
    } catch (failure) {
      if (!read.owns(controller)) return;
      if (refresh) clear();
      setError((failure as Error).message);
      setSignedOut(failure instanceof ConnectionResponseError && failure.status === 401);
    } finally { read.finish(controller); }
  }
  if (!characters.length) return <section className="panel overview-empty">
    <span className="eyebrow">YOUR PRIVATE OPERATIONS DESK</span><h2>Connect a character to get started</h2>
    <p>Review your wallet, training queue, market orders, industry jobs, contracts and freelance participation. Add corporation operations when you need them.</p>
    <button className="button secondary" onClick={openConnections}>Set up a connection →</button>
    <p className="fine">No example balances or account data are loaded. Your overview uses only the character you select.</p>
  </section>;
  return <section aria-labelledby="overview-heading">
    <div className="overview-heading"><div><p className="eyebrow">ON DEMAND · READ ONLY</p><h2 id="overview-heading">Operations overview</h2></div><button className="small" onClick={openConnections}>Manage connections</button></div>
    <div className="overview-controls">
      <div><label htmlFor="overview-character">Character</label><select id="overview-character" value={characterId} onChange={event => { clear(); setCharacterId(Number(event.target.value)); }}>{characters.map(character => <option key={character.characterId} value={character.characterId}>{character.name}</option>)}</select></div>
      <div><label htmlFor="overview-view">Workspace</label><select id="overview-view" value={view} onChange={event => { clear(); setView(event.target.value as OverviewView); }}><option value="personal">Personal overview</option><option value="corporation">Corporation operations</option></select></div>
      <button className="button secondary" disabled={busy || !characterId} onClick={() => void load()}>{busy ? 'Loading overview…' : result ? 'Refresh overview' : 'Load overview'}</button>
      {busy && <button className="small" onClick={() => read.cancelPending(clear)}>Cancel</button>}
    </div>
    <p className="overview-hint">{view === 'personal' ? 'One selected character. Wallet cash and order commitments are separate; this is not a profit or net-worth report.' : 'Corporation-owned activity, separate from your personal holdings. Optional permissions and corporation roles control what is available.'} Your first load starts the selected view. No account history is saved.</p>
    <EveRefresh data={result} busy={busy} error={error} paused={!!result && !result.binding}
      onRefresh={() => result ? load(true) : undefined} cancel={read.cancel}/>
    {error && <div className="alert" role="alert">{error}{signedOut && <p><a href="/signin-with-chatgpt?return_to=%2F" target="_top">Sign in with ChatGPT</a></p>}</div>}
    <div role="status" aria-live="polite" className="overview-state">{busy ? 'Reading the selected datasets from EVE. This can take up to a minute.' : result ? `Last overview update ${time(result.generatedAt)}.` : 'Choose a workspace, then load your overview.'}</div>
    {result && <>
      <div className="overview-coverage"><strong>{result.view === 'corporation' ? 'Corporation operations' : 'Personal overview'}</strong><span>{result.coverage}</span>{result.corporationId && <span>Corporation {result.corporationId}</span>}</div>
      <div className="overview-cards">{result.sections.map(section => <article className="overview-card" key={section.id}>
        <div className="overview-card-heading"><h3>{section.title}</h3><span className={`data-status data-status-${section.status}`}>{statusLabels[section.status]}</span></div>
        {section.metrics.length > 0 && <dl className="overview-metrics">{section.metrics.map((metric, index) => <div key={`${metric.label}-${index}`}><dt>{metric.label}</dt><dd>{formatMetric(metric)}{metric.unit === 'ISK' && <span className="metric-unit"> ISK</span>}</dd></div>)}</dl>}
        <p className="overview-message">{section.message}</p>
        {section.assessedAt && <p className="fine">Assessed {time(section.assessedAt)}</p>}
        {onOpenSection && overviewDestination({ sectionId: section.id, characterId: result.characterId, view: result.view }) && <p><button type="button" className="small" disabled={busy} onClick={() => { if (read.canRefresh()) onOpenSection({ sectionId: section.id, characterId: result.characterId, view: result.view }); }}>{overviewDestination({ sectionId: section.id, characterId: result.characterId, view: result.view })!.label}</button><span className="overview-hint"> Selects this character and workspace; load details there.</span></p>}
        {section.status === 'needs_permission' && <button className="small" onClick={openConnections}>Review access</button>}
        <details className="overview-freshness"><summary>Coverage &amp; freshness</summary><p>Coverage: {section.coverage}. A recent fetch can still contain cached EVE data.</p>{section.retrievedAt && <p>Fetched: {time(section.retrievedAt)}</p>}{section.lastModified && <p>ESI last modified: {time(section.lastModified)}</p>}{section.cacheExpires && <p>ESI cache expiry: {time(section.cacheExpires)}</p>}{section.cacheControl && <p>ESI cache policy: <code>{section.cacheControl}</code></p>}<p>Required read permission: <code>{section.scope}</code></p></details>
      </article>)}</div>
    </>}
  </section>;
}
