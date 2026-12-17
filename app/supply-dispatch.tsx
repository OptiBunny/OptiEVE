import type { SupplyList } from './supply-lists';
import type { SupplyHaul, SupplyPlan, SupplyResult } from './lib/supply-types';
import { dispatchSummary, type DispatchRoute } from './lib/supply-dispatch';
import { keyOf, money, quantity, siteName, sourceOf, unitCount, volume } from './lib/supply-labels';

export type Destination = { from: number; to: number };
type Props = {
  result: SupplyResult;
  plan: SupplyPlan;
  original: SupplyPlan;
  open: (list: SupplyList, route?: Destination, material?: number) => void;
};

function compactISK(value: string | null) {
  if (value === null) return 'Unknown';
  return Number(value).toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 2 }) + ' ISK';
}

function Action({ title, note, amount, action, onClick, label }: {
  title: string; note: string; amount: string; action: string; onClick: () => void; label?: string;
}) {
  return <div className="sm-task">
    <div><b>{title}</b><p>{note}</p></div>
    <strong>{amount}</strong>
    <button aria-label={(label ?? action) + ' · ' + title} onClick={onClick}>{action}</button>
  </div>;
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return <section className="sm-step">
    <h2><span aria-hidden="true">{n}</span>{title}</h2>
    {children}
  </section>;
}

function describe(rows: SupplyHaul[]) {
  const stacks = new Map<string, number>();
  for (const row of rows) stacks.set(row.name, (stacks.get(row.name) ?? 0) + row.quantity);
  const more = stacks.size > 2 ? ' · +' + (stacks.size - 2) + ' more' : '';
  return [...stacks].slice(0, 2).map(([name, count]) => quantity(count) + ' × ' + name).join(' · ') + more;
}

function Trip({ route: { from, to, rows, back, volumeM3, sharedPickupM3 }, selection, open, sale = false }: {
  route: DispatchRoute; selection: SupplyResult['selection']; open: Props['open']; sale?: boolean;
}) {
  const site = (id: number) => siteName(selection, id);
  const title = site(from) + ' → ' + site(to);
  const onward = [...new Set(rows.filter(row => row.to !== to).map(row => site(row.to)))];
  const action = sale ? 'Take to market' : 'Plan load';
  return <div className="sm-task">
    <div>
      <b>{title}</b>
      <p>{describe(rows)}{onward.length > 0 && ' · Final ' + onward.join(', ')}</p>
      {sharedPickupM3 !== undefined && <p>Shared pickup · {volume(sharedPickupM3)} for supplies and sales together</p>}
      <p>{back ? 'Return · ' + describe(back.available) : 'No return pickup confirmed'}</p>
    </div>
    <strong>{sharedPickupM3 !== undefined && (sale ? 'Sales subtotal · ' : 'Supply subtotal · ')}{volume(volumeM3)}</strong>
    <div className="sm-trip-buttons">
      <button aria-label={action + ' · ' + title} onClick={() => open('Hauling', { from, to })}>{action}</button>
      {back && <button aria-label={'Plan return · ' + site(to) + ' → ' + site(from)}
        onClick={() => open('Hauling', { from: to, to: from })}>Plan return</button>}
    </div>
  </div>;
}

export function DispatchHome({ result, plan, original, open }: Props) {
  const { selection, evidence } = result;
  const { urgent, outboundM3, routes, sales, funded, holds } = dispatchSummary(result, plan, original);
  const surplus = plan.surplus.find(r => r.action !== 'Review');
  const build = plan.manufacturing[0];
  return <div className="sm-home">
    <div className="sm-metrics" aria-label="Dispatch summary">
      <div>
        <span>Available budget</span>
        <strong title={money(evidence.walletISK)}>{compactISK(evidence.walletISK)}</strong>
        <span>{compactISK(plan.remainingISK)} remaining</span>
      </div>
      <div>
        <span>Urgent pickups</span>
        <strong>{urgent.length} {urgent.length === 1 ? 'origin' : 'origins'}</strong>
        <span>{urgent.length ? urgent.slice(0, 2).map(id => siteName(selection, id)).join(' · ') +
          (urgent.length > 2 ? ' · +' + (urgent.length - 2) : '') : 'No critical or high pickups'}</span>
      </div>
      <div>
        <span>Outbound volume</span>
        <strong>{volume(outboundM3)}</strong>
        <span>{sales.length ? sales.length + (sales.length === 1 ? ' sales route' : ' sales routes') : 'No confirmed sales cargo'}</span>
      </div>
    </div>
    <Step n={1} title="Review affordable buy orders">
      {funded.slice(0, 3).map(row => <Action key={row.typeId} title={row.name}
        note={unitCount(row.fundedQuantity!) + ' at ' + money(row.bidISK) + ' · ' + quantity(row.affordableLots) + (row.affordableLots === 1 ? ' lot' : ' lots')}
        amount={money(row.fundedISK)} action="Review bid" onClick={() => open('Shopping', undefined, row.typeId)}/>)}
      {!funded.length && <p>{plan.shopping.length ? 'No confirmed affordable bids. Check order coverage, quotes and funds in Shopping.' :
        'No purchases confirmed for this snapshot.'}</p>}
      {funded.length > 3 && <button onClick={() => open('Shopping')}>All {funded.length} affordable orders</button>}
    </Step>
    <Step n={2} title="Pick a load by location">
      {routes.map(route => <Trip key={route.from + '/' + route.to} route={route} selection={selection} open={open}/>)}
      {!routes.length && <p>No confirmed supply pickups.</p>}
    </Step>
    <Step n={3} title="Take sales cargo to market">
      {sales.map(route => <Trip key={route.from + '/' + route.to} route={route} selection={selection} open={open} sale/>)}
      {!sales.length && <p>No confirmed sales cargo to collect.</p>}
      <button onClick={() => open('Outboxes')}>View outboxes{holds.length ? ' · ' + holds.length + ' to review' : ''}</button>
    </Step>
    <Step n={4} title="Manage factory surplus and builds">
      {surplus && <Action title={surplus.name} note={surplus.action + ' · ' + surplus.reason}
        amount={unitCount(surplus.quantity)} action="Review surplus" onClick={() => open('Surplus', undefined, surplus.typeId)}/>}
      {build && <Action title={build.name} note={unitCount(build.output) + ' · ' + build.reason}
        amount={quantity(build.runs) + (build.runs === 1 ? ' run' : ' runs')} action="Review build" onClick={() => open('Manufacturing', undefined, build.typeId)}/>}
      {!surplus && !build && <p>No confirmed surplus actions or builds.</p>}
    </Step>
  </div>;
}

export function Outboxes({ result, plan, original, open }: Props) {
  const { selection } = result;
  const { routes, sales, outboxes, proposed, holds } = dispatchSummary(result, plan, original);
  const directions = [...routes, ...sales];
  function line(row: SupplyHaul) {
    const route = directions.find(r => r.rows.includes(row))!;
    const site = (id: number) => siteName(selection, id);
    const origin = site(row.from) + ' → ' + site(route.to);
    return <Action key={keyOf(row)} title={row.name}
      note={origin + ' · ' + sourceOf(row, result) + (route.to === row.to ? '' : ' · Final ' + site(row.to))}
      amount={unitCount(row.quantity) + ' · ' + volume(row.volumeM3)} action="Plan load"
      onClick={() => open('Hauling', { from: row.from, to: route.to })}/>;
  }
  return <div className="sm-outboxes">
    <section><h2>Physical outboxes</h2>
      <p>Stock already in a freight division with a confirmed route.</p>
      {outboxes.length ? outboxes.map(line) : <p>No routed division pickups confirmed.</p>}
    </section>
    <section><h2>Proposed moves</h2>
      <p>Available working stock and deliveries. Only the first pickup counts until the next stop receives it.</p>
      {proposed.length ? proposed.map(line) : <p>No additional transfers proposed.</p>}
    </section>
    <section><h2>Holds</h2>
      {holds.length || plan.issues.length ? <ul>{[...new Set([...holds, ...plan.issues])].map(reason => <li key={reason}>{reason}</li>)}</ul> :
        <p>No unresolved holds.</p>}
    </section>
  </div>;
}
