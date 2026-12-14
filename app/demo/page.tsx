'use client';

import { useSyncExternalStore } from 'react';
import ManufacturingPanel from '../manufacturing-panel';
import Link from 'next/link';

// Hydration is the only transition. Client-only mounts can show the form immediately.
const subscribe = () => () => {};

/** No ConnectionPanel, connection status reader, account request or persistence. */
export default function DemoPage() {
  const ready = useSyncExternalStore(subscribe, () => true, () => false);
  return <main className="manufacturing-demo-shell">
    <header className="manufacturing-demo-header"><strong>OptiEVE</strong><Link href="/" prefetch={false}>Back to app</Link></header>
    {ready
      ? <ManufacturingPanel characters={[]} openConnections={() => {}} demo />
      : <p className="manufacturing-notice" role="status">Loading the manufacturing demo…</p>}
  </main>;
}
