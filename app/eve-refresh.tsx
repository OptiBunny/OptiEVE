'use client';

import { useLayoutEffect, useRef, useState } from 'react';

type Props = {
  data: unknown;
  busy: boolean;
  paused?: boolean;
  error?: string | null;
  onRefresh: () => void | Promise<void>;
  cancel: () => void;
  validUntil?: number;
  onExpire?: () => void;
};

const time = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value))
  ? Date.parse(value) : Infinity;

const interruptedPages = new Set([
  'provider_error', 'invalid_page', 'pagination_changed', 'snapshot_changed',
  'corporation_changed', 'conflicting_duplicate', 'cancelled', 'deadline',
]);

// Only inspect the timing envelopes of validated workspace responses. In
// particular, job dates, order ends, hold estimates and user fields are not
// ESI deadlines. A stale response cannot immediately schedule itself again.
export function eveTiming(data: unknown) {
  let observed = Infinity, due = Infinity, stale = false, failed = false;
  function collect(value: unknown) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { value.forEach(collect); return; }
    const row = value as Record<string, unknown>;
    const read = Math.min(time(row.retrievedAt), time(row.generatedAt));
    observed = Math.min(observed, read);
    if (row.status === 'error' || row.status === 'unavailable') failed = true;
    // Earlier accepted pages can still be fresh after a later read failed.
    // Keep normal page and row limits eligible for their next expiry.
    const coverage = row.coverage;
    if (coverage && typeof coverage === 'object' && 'stopReason' in coverage &&
        typeof coverage.stopReason === 'string' && interruptedPages.has(coverage.stopReason)) failed = true;
    if (row.state === 'stale' || row.status === 'stale' || row.freshness === 'stale' || row.sourceFreshness === 'stale') stale = true;
    else if (row.status !== 'unknown' && row.state !== 'unknown' && row.freshness !== 'unknown') {
      due = Math.min(due, time('refreshAt' in row ? row.refreshAt : row.cacheExpires), time(row.expires));
    }
    for (const key of ['freshness', 'listFreshness', 'sources', 'sections', 'labels', 'headers',
      'contacts', 'participation', 'skills', 'queue', 'attributes', 'clones', 'implants',
      'inventory', 'prices', 'assets', 'assessment', 'candidates', 'colonies', 'layout']) collect(row[key]);
    // Reconciliation wraps a collection in "blueprints". Inside that
    // collection the same key holds the individual inventory records.
    if (!Array.isArray(row.blueprints)) collect(row.blueprints);
    if (row.operation === 'plan') collect(row.jobs);
    if (row.navigation && typeof row.navigation === 'object') {
      const nav = row.navigation as Record<string, unknown>;
      due = Math.min(due, time(nav.locationExpires), time(nav.shipExpires));
    }
  }
  collect(data);
  if (Number.isFinite(due) && due <= observed) stale = true;
  return { observed, due, stale, failed };
}

// One timer per accepted read. No work is registered outside the document.
// The latch is synchronous because focus, resume and a late timer can all
// arrive before React commits the loading state.
export function watchExpiry(get: () => Props, host: Window = window) {
  const doc = host.document;
  let timer: number | undefined, suspended = false, disposed = false;
  let attempted = -Infinity, expired: unknown;
  let pending: { data: unknown } | undefined;
  const stop = () => { host.clearTimeout(timer); timer = undefined; };
  function arm() {
    stop();
    if (disposed || suspended || host.closed) return;
    const { data, busy, error, paused, onRefresh, validUntil, onExpire } = get();
    if (pending && pending.data !== data) pending = undefined;
    if (!data) { attempted = -Infinity; expired = undefined; return; }
    const now = Date.now();
    // A recommendation can expire before its sources. Withdraw it without
    // prompting another download until EVE's own deadline.
    const limit = expired === data ? Infinity : validUntil ?? Infinity;
    if (limit <= now) { expired = data; onExpire?.(); }
    const { due, failed, stale } = eveTiming(data);
    const eligible = !pending && !paused && !busy && !error && !stale && !failed && due > attempted;
    const next = Math.min(limit > now ? limit : Infinity, eligible ? due : Infinity);
    if (!Number.isFinite(next)) return;
    const wait = next - now;
    if (wait > 0) timer = host.setTimeout(arm, Math.min(2147483647, wait));
    else {
      attempted = next;
      // Pagehide can run before React commits the busy state. Track the
      // actual read until it settles or the view accepts different data.
      const read = onRefresh();
      if (read) {
        const owner = pending = { data };
        const finish = () => {
          if (pending !== owner) return;
          pending = undefined;
          // A fast resume must wait for the cancelled read to unwind.
          if (attempted === -Infinity) arm();
        };
        void read.then(finish, finish);
      }
    }
  }
  function hide() {
    if (suspended) return;
    suspended = true;
    stop();
    attempted = -Infinity;
    const view = get();
    if (view.busy || pending && pending.data === view.data) view.cancel();
  }
  function resume() { suspended = false; arm(); }
  host.addEventListener('pagehide', hide);
  doc.addEventListener('freeze', hide);
  host.addEventListener('pageshow', resume);
  doc.addEventListener('resume', resume);
  host.addEventListener('focus', arm);
  doc.addEventListener('visibilitychange', arm);
  return { arm, dispose() {
    disposed = true;
    hide();
    host.removeEventListener('pagehide', hide);
    doc.removeEventListener('freeze', hide);
    host.removeEventListener('pageshow', resume);
    doc.removeEventListener('resume', resume);
    host.removeEventListener('focus', arm);
    doc.removeEventListener('visibilitychange', arm);
  } };
}

function stamp(t: number) {
  return new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

// Update the age label locally. This clock never triggers an EVE request.
function Age({ observed }: { observed: number }) {
  const [now, setNow] = useState(() => Date.now());
  useLayoutEffect(() => {
    let timer: number | undefined;
    let suspended = false;
    function stop() { suspended = true; window.clearTimeout(timer); }
    function update() {
      window.clearTimeout(timer);
      if (suspended || document.hidden) return;
      const current = Date.now();
      setNow(current);
      timer = window.setTimeout(update, 60000 - Math.max(0, current - observed) % 60000);
    }
    function resume() { suspended = false; update(); }
    window.addEventListener('pagehide', stop);
    window.addEventListener('pageshow', resume);
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      stop();
      window.removeEventListener('pagehide', stop);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('visibilitychange', update);
    };
  }, [observed]);
  // Absorb small differences between server and device clocks in the label
  // only. Reads and action deadlines still use the original timestamps.
  const minutes = Math.floor(Math.max(0, now - observed) / 60000);
  return <time dateTime={new Date(observed).toISOString()} title={new Date(observed).toLocaleString()}>
    {observed > now + 5000 ? 'Check device time' : minutes === 0 ? 'Under a minute old' : minutes.toLocaleString() + ' min old'}
  </time>;
}

export default function EveRefresh(props: Props) {
  const latest = useRef(props);
  const watch = useRef<ReturnType<typeof watchExpiry> | null>(null);
  useLayoutEffect(() => {
    const active = watchExpiry(() => latest.current);
    watch.current = active;
    return () => { watch.current = null; active.dispose(); };
  }, []);
  useLayoutEffect(() => { latest.current = props; watch.current?.arm(); });
  if (!props.data && !props.error) return null;
  const { observed, due, stale, failed } = eveTiming(props.data);
  const status = props.error || failed ? 'Read failed · Automatic refresh paused. Retry manually when available.'
    : props.busy ? 'Updating…' : props.paused ? 'Refresh paused'
    : stale ? 'Stale data · Refresh manually'
    : Number.isFinite(due) ? 'Next refresh ' + stamp(due) : 'Expiry unknown · Refresh manually';
  return <p className="eve-refresh" role="status">
    {Number.isFinite(observed) && <><Age observed={observed}/> · </>}{status}
  </p>;
}
