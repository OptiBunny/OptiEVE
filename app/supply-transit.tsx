import { useState } from 'react';
import { reportDeparture, maximumValue, type Departure, type Transit } from './lib/supply-transit';
import { money, quantity, siteName, sourceOf, volume } from './lib/supply-labels';
import { isOverviewText } from './lib/overview-summary';
import type { SupplyLeg, SupplyResult } from './lib/supply-types';

function freshInventory({ selection, evidence }: SupplyResult) {
  return evidence.sources.some(source => source.label === selection.inventory + ' assets' &&
    source.status === 'fresh' && !!source.expires && Date.parse(source.expires) > Date.now());
}

// A fresh feed can still omit a stop, a selected division or a material
// from an earlier profile. Check the actual leg, not its eventual hub.
function missingCoverage({ selection, evidence }: SupplyResult, report: Departure) {
  if (!report.manifest) return 'This report has no item list to check.';
  for (const entry of report.manifest.entries) {
    const stock = evidence.items.find(item => item.typeId === entry.typeId)?.stock;
    const origin = stock?.find(row => row.locationId === report.from);
    const stop = stock?.find(row => row.locationId === report.to);
    const item = ' for type ' + entry.typeId + '.';
    if (origin?.available == null || stop?.available == null)
      return 'Stock at one or both stops is unknown' + item;
    if (entry.deliveries && origin.deliveries == null) return 'Pickup deliveries are unknown' + item;
    // Working pickups pool the divisions selected at departure. A later
    // profile can show known zeroes for entirely different divisions.
    if (selection.inventory === 'corporation' && entry.division === undefined && entry.quantity > entry.deliveries)
      return 'The report does not identify the original working division' + item;
    if (entry.division !== undefined && ![origin.freight, origin.working].some(parts =>
      parts?.some(row => row.division === entry.division && row.quantity != null)))
      return 'Pickup division ' + entry.division + ' is unknown' + item;
  }
  return null;
}

export function InTransit({ result, transit }: { result: SupplyResult; transit: Transit }) {
  const [checked, setChecked] = useState<string | null>(null);
  const site = (id: number) => siteName(result.selection, id);
  if (!transit.reports.length) return null;
  const canVerify = freshInventory(result);
  return <section className="sm-transit" aria-label="In transit">
    <h3>In transit · reported departures</h3>
    <p>Saved for this pilot, corporation and inventory across restarts. Refresh and verify both stops before reconciling.
      A report never adds stock at the destination.</p>
    {transit.reports.map(report => {
      const current = report.snapshot === transit.snapshot;
      const manifest = report.manifest;
      const gap = !current && canVerify ? missingCoverage(result, report) : null;
      const key = transit.snapshot + '/' + report.id;
      const verified = checked === key;
      return <article key={report.id}>
        <div className="sm-bar">
          <b>{site(report.from)} → {site(report.to)}</b>
          <strong>{quantity(report.ships)} {report.ships === 1 ? 'ship' : 'ships'} · {manifest ? 'Reported pickup' : 'Pending reconciliation'}</strong>
        </div>
        {manifest ? <>
          <p>Loaded at this stop · {manifest.used} m³{manifest.loadISK && ' · ' + money(manifest.loadISK)}</p>
          <details><summary>Reported manifest · {manifest.entries.length} lines</summary>
            {/* Older saved names never invalidate the departure or release a pickup. */}
            {manifest.entries.map(entry => <p key={entry.key}>{quantity(entry.quantity)} × {isOverviewText(entry.name) ? entry.name : 'Type ' + entry.typeId}
              {entry.division && ' · Division ' + entry.division}
              {!!entry.deliveries && ' · ' + quantity(entry.deliveries) + ' from deliveries'}
              {' · Final '}{site(entry.to)}</p>)}
          </details>
        </> : <p>No manifest. Contents, volume and value are unknown. Matching pickups are on hold.
          After refresh or restart, pickups and surplus at both stops stay on hold even if the route changes.
          {report.limit && <> At most <strong>{money(maximumValue(report.limit, report.ships))}</strong> if each ship stayed
            within {money(report.limit)}. This is a planning upper bound only.</>}</p>}
        {!current && <p>Pending reconciliation · affected stock is on hold. {!canVerify
          ? 'Refresh the selected inventory before confirming this trip.'
          : gap ?? 'Confirm only when the refreshed inventory accounts for the trip.'}</p>}
        {gap && <label className="sm-check"><input type="checkbox" checked={verified}
          onChange={event => setChecked(event.target.checked ? key : null)}/>
          I checked the ship and both stops in EVE and accounted for this load.</label>}
        <button disabled={!current && (!canVerify || (!!gap && !verified))} onClick={() => {
          if (current || (freshInventory(result) && (verified || !missingCoverage(result, report)))) transit.clear(report);
        }}>{current ? 'Undo report' : 'Confirm reconciled'}</button>
      </article>;
    })}
  </section>;
}

export function MissingManifest({ result, leg, transit, expires }: {
  result: SupplyResult; leg: SupplyLeg; transit: Transit; expires: number;
}) {
  const [count, setCount] = useState('1');
  const valid = /^[1-9]\d{0,8}$/.test(count);
  const { selection } = result;
  return <details>
    <summary>Report departure without a manifest</summary>
    <p>Use this for ships that have already left {siteName(selection, leg.from)} for {siteName(selection, leg.to)}.
      After refresh or restart, this holds all pickups and surplus at both stops until you verify the trip.</p>
    <div className="sm-actions">
      <label>Ships without a manifest<input autoComplete="off" inputMode="numeric" value={count} maxLength={9}
        aria-invalid={!valid} onChange={event => setCount(event.target.value)}/></label>
      <button disabled={!valid} onClick={() => {
        if (valid) reportDeparture(transit, expires, leg, selection.cargoLimitISK, Number(count));
      }}>Report without manifest</button>
    </div>
  </details>;
}

export function RouteReference({ result, leg }: { result: SupplyResult; leg: SupplyLeg }) {
  return <details>
    <summary>Full route reference</summary>
    <p>Inventory at refresh before trip limits and reported departures. This reference includes held quantities.</p>
    <b>{siteName(result.selection, leg.from)} → {siteName(result.selection, leg.to)} · {volume(leg.volumeM3)}</b>
    {leg.available.map(row => <p key={[row.typeId, row.division, row.to, row.purpose].join('/')}>
      {quantity(row.quantity)} × {row.name} · {volume(row.volumeM3)} · {sourceOf(row, result)}
      {' · Final '}{siteName(result.selection, row.to)}
    </p>)}
  </details>;
}
