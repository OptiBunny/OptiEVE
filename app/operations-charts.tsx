'use client';
import { useId } from 'react';
import type { IndustryJob, IndustryJobStatus } from './lib/industry-analytics-types';

const palette = ['#81cbe8', '#9ad6b0', '#e8b576', '#b9a1e2', '#ec9eac', '#8faac1', '#c7d37e', '#b8c3ce'];
export const jobStatusColors: Record<IndustryJobStatus, string> = { active: '#81cbe8', ready: '#9ad6b0', paused: '#e8b576', delivered: '#8faac1', cancelled: '#ec9eac', reverted: '#b9a1e2' };
export const utcTime = (value: string | null) => value ? new Date(value).toISOString().replace('T', ' ').replace('Z', ' UTC') : 'Not reported';

// Automatic reads keep table preferences, but a shorter result can remove
// the requested page. Show the final available page, or zero for no matches.
export function tableOffset(requested: number, count: number) {
  return Math.min(requested, Math.floor(Math.max(0, count - 1) / 100) * 100);
}

export function RecordDonut({ title, rows, unit }: { title: string; rows: { label: string; count: number; color?: string }[]; unit: string }) {
  const id = useId(), total = rows.reduce((sum, row) => sum + row.count, 0);
  const ordered = [...rows].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const shown: typeof rows = ordered.length > 8 ? [...ordered.slice(0, 7), { label: 'Remaining categories combined', count: ordered.slice(7).reduce((sum, row) => sum + row.count, 0) }] : ordered;
  const circumference = 2 * Math.PI * 72;
  const segments = [];
  let offset = 0;
  for (const row of shown) { const length = row.count / total * circumference; segments.push({ row, length, start: offset }); offset += length; }
  return <figure className="analytics-figure"><figcaption id={id}>{title}</figcaption>{total > 0 ? <div className="record-donut-layout"><svg viewBox="0 0 200 200" role="img" aria-labelledby={id} className="record-donut"><desc>Share of returned {unit}; exact counts appear in the legend and table.</desc><circle cx="100" cy="100" r="72" fill="none" stroke="#152637" strokeWidth="24"/>{segments.map(({ row, length, start }, index) => <circle key={row.label} cx="100" cy="100" r="72" fill="none" stroke={row.color ?? palette[index]} strokeWidth="24" strokeDasharray={`${length} ${circumference - length}`} strokeDashoffset={-start} transform="rotate(-90 100 100)"><title>{`${row.label}: ${row.count} ${unit}`}</title></circle>)}<text x="100" y="100" textAnchor="middle" fill="#e6f3ff" fontSize="27">{total.toLocaleString()}</text><text x="100" y="121" textAnchor="middle" fill="#a8bfd1" fontSize="11">{unit}</text></svg><ul className="record-donut-legend">{shown.map((row, index) => <li key={row.label}><span className="analytics-key" style={{ background: row.color ?? palette[index] }} aria-hidden="true"/><span>{row.label}</span><strong>{row.count.toLocaleString()}</strong></li>)}</ul></div> : <p className="overview-hint">No {unit} returned in this response.</p>}
    <details><summary>All category counts</summary><div className="workspace-table-scroll" tabIndex={0} role="region" aria-label={title + ' values'}><table className="workspace-table"><caption>{title} — returned response only</caption><thead><tr><th scope="col">Category</th><th scope="col">{unit}</th><th scope="col">Share of records</th></tr></thead><tbody>{ordered.map(row => <tr key={row.label}><th scope="row">{row.label}</th><td>{row.count.toLocaleString()}</td><td>{total ? (row.count / total * 100).toFixed(1) : '0.0'}%</td></tr>)}</tbody></table></div></details>
  </figure>;
}

export function IndustryTimeline({ jobs, generatedAt }: { jobs: IndustryJob[]; generatedAt: string }) {
  const id = useId(), shown = jobs.slice(0, 20);
  const start = Math.min(...shown.map(job => Date.parse(job.startAt))), finish = Math.max(...shown.map(job => Date.parse(job.endAt))), span = Math.max(1, finish - start);
  const loaded = Date.parse(generatedAt), marker = loaded >= start && loaded <= finish;
  const x = (value: number) => 105 + (value - start) / span * 640;
  return <figure className="analytics-figure"><figcaption id={id}>Reported job timeline</figcaption><p className="overview-hint">First {shown.length} matching jobs, ordered by reported end time. Bar colors show reported status. Dates are snapshots; elapsed time does not confirm completion or delivery. Exact dates are in the job table.</p>{shown.length ? <><div className="timeline-scale"><span>{utcTime(new Date(start).toISOString())}</span><span>{utcTime(new Date(finish).toISOString())}</span></div><div className="operations-chart-scroll" tabIndex={0} role="region" aria-label="Reported job timeline chart"><svg viewBox={`0 0 760 ${shown.length * 36 + 16}`} role="img" aria-labelledby={id} className="industry-timeline"><desc>Reported start-to-end intervals. The optional dashed line marks load time, not a live clock.</desc>{shown.map((job, index) => <g key={job.jobId}><title>{`Job ${job.jobId}: ${job.blueprintName}; ${job.status}; ${job.startAt} to ${job.endAt}`}</title><text x="0" y={index * 36 + 23} fill="#badceb" fontSize="11">#{job.jobId}</text><rect x={x(Date.parse(job.startAt))} y={index * 36 + 8} width={Math.max(1, (Date.parse(job.endAt) - Date.parse(job.startAt)) / span * 640)} height="20" rx="3" fill={jobStatusColors[job.status]}/></g>)}{marker && <line x1={x(loaded)} x2={x(loaded)} y1="0" y2={shown.length * 36 + 8} stroke="#e6f3ff" strokeDasharray="4 4"><title>Load time</title></line>}</svg></div><p className="overview-hint">Dashed marker, when within the displayed interval: load time.</p></> : <p className="overview-hint">No matching jobs to chart.</p>}</figure>;
}

export function JobEndDates({ jobs }: { jobs: IndustryJob[] }) {
  const id = useId(), daily = new Map<string, number>();
  for (const job of jobs) { const day = job.endAt.slice(0, 10); daily.set(day, (daily.get(day) ?? 0) + 1); }
  const rows = [...daily].sort(([a], [b]) => a.localeCompare(b)), maximum = Math.max(1, ...rows.map(([, value]) => value));
  const first = rows.length ? Date.parse(rows[0][0] + 'T00:00:00Z') : 0, last = rows.length ? Date.parse(rows[rows.length - 1][0] + 'T00:00:00Z') : 0, days = (last - first) / 86400000 + 1;
  const x = (day: string) => 60 + ((Date.parse(day + 'T00:00:00Z') - first) / 86400000 + .5) / days * 620;
  const width = Math.max(1, Math.min(42, 620 / days * .7));
  return <figure className="analytics-figure"><figcaption id={id}>Reported end dates for active jobs</figcaption><p className="overview-hint">Active jobs in the returned response, grouped by reported end date (UTC). Missing dates are omitted. These dates do not guarantee completion.</p>{rows.length ? <div className="operations-chart-scroll" tabIndex={0} role="region" aria-label="Reported active-job end-date chart"><svg viewBox="0 0 720 240" role="img" aria-labelledby={id} className="job-end-chart"><desc>Counts by reported end date, with real calendar spacing. Exact counts follow in the table.</desc>{[0, .5, 1].map(ratio => <g key={ratio}><line x1="60" x2="680" y1={190 - ratio * 155} y2={190 - ratio * 155} stroke="#334a5e"/><text x="49" y={194 - ratio * 155} textAnchor="end" fill="#a8bfd1" fontSize="11">{(maximum * ratio).toLocaleString()}</text></g>)}{rows.map(([day, value]) => <rect key={day} x={x(day) - width / 2} y={190 - value / maximum * 155} width={width} height={value / maximum * 155} rx="2" fill="#81cbe8"><title>{`${day}: ${value} active jobs`}</title></rect>)}<text x="60" y="218" fill="#a8bfd1" fontSize="11">{rows[0][0]}</text><text x="680" y="218" textAnchor="end" fill="#a8bfd1" fontSize="11">{rows[rows.length - 1][0]}</text><text x="60" y="19" fill="#a8bfd1" fontSize="11">Reported active jobs</text></svg></div> : <p className="overview-hint">No active jobs returned.</p>}<details><summary>Active-job end-date counts</summary><div className="workspace-table-scroll" tabIndex={0} role="region" aria-label="Active-job end-date values"><table className="workspace-table"><caption>Reported active-job end dates (UTC)</caption><thead><tr><th scope="col">End date</th><th scope="col">Active jobs</th></tr></thead><tbody>{rows.map(([day, value]) => <tr key={day}><th scope="row">{day}</th><td>{value}</td></tr>)}</tbody></table></div></details></figure>;
}
