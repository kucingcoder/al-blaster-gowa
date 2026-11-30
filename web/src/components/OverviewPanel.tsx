import { useEffect, useId, useState } from 'react';
import { api } from '../api';
import type { DashboardStats, Device, Message, SettingsPublic } from '../types';
import { formatCountdown, formatTimestamp, statusLabel } from '../utils';
import { MessageDetailModal } from './MessageDetailModal';

interface OverviewPanelProps {
  stats: DashboardStats | null;
  devices: Device[];
  settings: SettingsPublic | null;
  messages: Message[];
  onNavigate: (tab: 'queue' | 'devices') => void;
  onRefresh: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

function badgeTone(status: string): string {
  switch (status) {
    case 'sent':
      return 'ok';
    case 'processing':
      return 'info';
    case 'queued':
      return 'neutral';
    case 'failed':
      return 'danger';
    case 'skipped':
    case 'cancelled':
      return 'warn';
    default:
      return 'neutral';
  }
}

function workerBadgeTone(state: string): string {
  switch (state) {
    case 'sending':
    case 'idle':
      return 'ok';
    case 'waiting_delay':
      return 'info';
    case 'cooldown':
    case 'outside_active_hours':
    case 'paused':
      return 'warn';
    case 'no_healthy_device':
    case 'daily_cap_reached':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function OverviewPanel({
  stats,
  devices,
  settings,
  messages,
  onNavigate,
  onRefresh,
  notify,
}: OverviewPanelProps) {
  const stripeId = useId();
  const tableCaptionId = useId();
  const [hoveredDay, setHoveredDay] = useState<number | null>(null);
  const [selectedMsg, setSelectedMsg] = useState<Message | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const worker = stats?.worker;
  const countdown = worker?.next_action_at ? formatCountdown(worker.next_action_at, nowMs) : '';

  const daily = stats?.daily_chart ?? [];
  const maxDaily = Math.max(10, ...daily.map((d) => d.sent + d.failed));
  const peakIdx = daily.reduce(
    (best, cur, idx, arr) => (cur.sent > (arr[best]?.sent ?? -1) ? idx : best),
    0,
  );
  const activeIdx = hoveredDay ?? (daily.length > 0 ? peakIdx : -1);

  const handlePauseToggle = async () => {
    try {
      if (worker?.queue_paused) {
        await api.resumeQueue();
        notify('success', 'Queue resumed', 'Dispatcher is active again.');
      } else {
        await api.pauseQueue();
        notify('info', 'Queue paused', 'New outbound dispatches are temporarily paused.');
      }
      onRefresh();
    } catch (err) {
      notify('error', 'Failed to update queue state', err instanceof Error ? err.message : undefined);
    }
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1 className="page-title">Gateway Overview</h1>
          <p className="page-subtitle">
            Summary of outbound dispatches, pass-through webhook forwarding, and WhatsApp device health.
          </p>
        </div>
        <div className="row-actions">
          <span className="status-pill neutral">
            {settings?.timezone ?? 'UTC'} · {settings?.active_hour_start ?? '08:00'}–{settings?.active_hour_end ?? '21:00'}
          </span>
          <button
            type="button"
            className={`btn btn-sm ${worker?.queue_paused ? 'btn-primary' : ''}`}
            onClick={handlePauseToggle}
          >
            {worker?.queue_paused ? 'Resume Queue' : 'Pause Queue'}
          </button>
        </div>
      </div>

      {/* Live Dispatcher Banner */}
      <section className="worker-banner" aria-label="Dispatcher status">
        <div className="worker-banner-info">
          <span className={`status-pill ${workerBadgeTone(worker?.state ?? 'idle')}`}>
            <span className="dot" aria-hidden="true" />
            {worker?.state ?? 'loading'}
          </span>
          <div className="worker-banner-text">
            <strong>{worker?.detail ?? 'Loading worker status...'}</strong>
            <span>
              {countdown
                ? `Next action in ${countdown}`
                : 'Ready to process queue according to anti-ban rules'}
              {worker && !worker.within_active_hours ? ' · Currently outside active hours' : ''}
            </span>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => onNavigate('devices')}
        >
          Manage Devices ({stats?.devices_ready ?? 0}/{stats?.devices_total ?? 0})
        </button>
      </section>

      {/* 4 KPI Stat Cards */}
      <section className="stats-grid" aria-label="Key metrics">
        <article className="stat-card">
          <div className="stat-top">
            <p className="stat-label">Sent Today</p>
            <span className="stat-icon-ring" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M22 2L11 13" />
                <path d="M22 2l-7 20-4-9-9-4 20-7z" />
              </svg>
            </span>
          </div>
          <div className="stat-value-row">
            <p className="stat-value">{stats?.counts.sent_today ?? 0}</p>
            <span className="stat-delta up">Total: {stats?.counts.sent ?? 0}</span>
          </div>
          <p className="stat-meta">Failed/skipped: {(stats?.counts.failed ?? 0) + (stats?.counts.skipped ?? 0)}</p>
        </article>

        <article className="stat-card">
          <div className="stat-top">
            <p className="stat-label">In Queue</p>
            <span className="stat-icon-ring" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v5l3 2" />
              </svg>
            </span>
          </div>
          <div className="stat-value-row">
            <p className="stat-value">{(stats?.counts.queued ?? 0) + (stats?.counts.processing ?? 0)}</p>
            <span className={`stat-delta ${(stats?.counts.processing ?? 0) > 0 ? 'up' : 'neutral'}`}>
              {stats?.counts.processing ?? 0} sending
            </span>
          </div>
          <p className="stat-meta">{stats?.active_campaigns ?? 0} active blast campaigns</p>
        </article>

        <article className="stat-card">
          <div className="stat-top">
            <p className="stat-label">Active WA Devices</p>
            <span className="stat-icon-ring" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="6" y="2" width="12" height="20" rx="2.5" />
                <path d="M12 18h.01" />
              </svg>
            </span>
          </div>
          <div className="stat-value-row">
            <p className="stat-value">
              {stats?.devices_ready ?? 0}
              <span style={{ fontSize: '1.05rem', color: 'var(--text-muted)', fontWeight: 500 }}>
                {' '}
                / {stats?.devices_total ?? 0}
              </span>
            </p>
            <span className={`stat-delta ${(stats?.devices_ready ?? 0) > 0 ? 'up' : 'down'}`}>
              {(stats?.devices_ready ?? 0) > 0 ? 'Ready' : 'Offline'}
            </span>
          </div>
          <p className="stat-meta">Standalone Pure-Rust multi-device</p>
        </article>

        <article className="stat-card">
          <div className="stat-top">
            <p className="stat-label">Webhook Forward (Zero-Store)</p>
            <span className="stat-icon-ring" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
              </svg>
            </span>
          </div>
          <div className="stat-value-row">
            <p className="stat-value">{stats?.webhook_forwarded_today ?? 0}</p>
            <span className={`stat-delta ${(stats?.webhook_failed_today ?? 0) > 0 ? 'down' : 'up'}`}>
              {(stats?.webhook_failed_today ?? 0) > 0
                ? `${stats?.webhook_failed_today} failed`
                : 'Pass-through healthy'}
            </span>
          </div>
          <p className="stat-meta">
            <button
              type="button"
              className="btn btn-sm"
              style={{ padding: '0.1rem 0.5rem', minBlockSize: '24px' }}
              onClick={() => onNavigate('devices')}
            >
              Configure device webhooks &rarr;
            </button>
          </p>
        </article>
      </section>

      {/* 2-Column Charts Row */}
      <section className="charts-grid" aria-label="Delivery activity charts">
        {/* Left: Rounded Bar Chart */}
        <article className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">7-Day Delivery Activity</h2>
              <p className="card-subtitle">Daily sent &amp; failed message distribution</p>
            </div>
            <div className="chart-legend">
              <span className="chart-legend-item">
                <span className="legend-dot" style={{ background: 'var(--accent)' }} />
                Sent
              </span>
              <span className="chart-legend-item">
                <span className="legend-dot" style={{ background: 'var(--sunset-orange)' }} />
                Failed/Skipped
              </span>
            </div>
          </div>

          <div className="chart-svg-wrap">
            <svg viewBox="0 0 560 225" width="100%" height="225" role="img" aria-label="7-day delivery chart">
              <defs>
                <pattern
                  id={`${stripeId}-wave`}
                  width="8"
                  height="8"
                  patternTransform="rotate(38)"
                  patternUnits="userSpaceOnUse"
                >
                  <rect width="8" height="8" fill="#285bac" />
                  <line x1="0" y1="0" x2="0" y2="8" stroke="#4cbfdd" strokeOpacity="0.4" strokeWidth="3" />
                </pattern>
              </defs>

              {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
                const y = 188 - ratio * 145;
                const val = Math.round(maxDaily * ratio);
                return (
                  <g key={ratio}>
                    <line
                      x1="40"
                      y1={y}
                      x2="544"
                      y2={y}
                      stroke="currentColor"
                      strokeOpacity="0.08"
                      strokeDasharray="3 4"
                    />
                    <text
                      x="32"
                      y={y + 4}
                      textAnchor="end"
                      fontSize="11"
                      fill="currentColor"
                      opacity="0.55"
                    >
                      {val}
                    </text>
                  </g>
                );
              })}

              {daily.map((pt, idx) => {
                const slotW = (544 - 48) / Math.max(1, daily.length);
                const x = 48 + idx * slotW + slotW / 2 - 21;
                const barW = 42;
                const sentH = Math.max(pt.sent > 0 ? 12 : 4, (pt.sent / maxDaily) * 145);
                const failH = pt.failed > 0 ? Math.max(8, (pt.failed / maxDaily) * 145) : 0;
                const sentY = 188 - sentH;
                const failY = sentY - failH;
                const isActive = idx === activeIdx;

                return (
                  <g
                    key={pt.date}
                    style={{ cursor: 'pointer' }}
                    onMouseEnter={() => setHoveredDay(idx)}
                    onMouseLeave={() => setHoveredDay(null)}
                  >
                    {failH > 0 ? (
                      <rect
                        x={x}
                        y={Math.max(18, failY)}
                        width={barW}
                        height={failH}
                        rx="10"
                        fill="#fb6e30"
                        opacity={isActive ? 1 : 0.82}
                      />
                    ) : null}
                    <rect
                      x={x}
                      y={sentY}
                      width={barW}
                      height={sentH}
                      rx="14"
                      fill={`url(#${stripeId}-wave)`}
                      opacity={isActive || pt.sent > 0 ? 1 : 0.32}
                    />
                    {isActive ? (
                      <g>
                        <circle
                          cx={x + barW / 2}
                          cy={Math.max(24, (failH > 0 ? failY : sentY) - 4)}
                          r="4.5"
                          fill="#fcab30"
                          stroke="#132953"
                          strokeWidth="2.5"
                        />
                        <rect
                          x={x + barW / 2 - 34}
                          y={Math.max(2, (failH > 0 ? failY : sentY) - 32)}
                          width="68"
                          height="22"
                          rx="8"
                          fill="#132953"
                        />
                        <text
                          x={x + barW / 2}
                          y={Math.max(17, (failH > 0 ? failY : sentY) - 17)}
                          textAnchor="middle"
                          fontSize="11"
                          fontWeight="700"
                          fill="#ffffff"
                        >
                          {pt.sent} ok
                        </text>
                      </g>
                    ) : null}
                    <text
                      x={x + barW / 2}
                      y="212"
                      textAnchor="middle"
                      fontSize="11.5"
                      fontWeight={isActive ? '700' : '500'}
                      fill="currentColor"
                      opacity={isActive ? 0.95 : 0.6}
                    >
                      {pt.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        </article>

        {/* Right: Device Quota Stacked Visual */}
        <article className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Today&apos;s Device Quotas</h2>
              <p className="card-subtitle">Usage vs. daily limit per WA number</p>
            </div>
            <div className="chart-legend">
              <span className="chart-legend-item">
                <span className="legend-dot" style={{ background: 'linear-gradient(135deg, var(--accent), var(--accent-wave))' }} />
                Used
              </span>
              <span className="chart-legend-item">
                <span
                  className="legend-dot"
                  style={{ background: 'var(--surface-hover)', border: '1px solid var(--border-strong)' }}
                />
                Capacity
              </span>
            </div>
          </div>

          {devices.length === 0 ? (
            <div style={{ paddingBlock: '2rem', textAlign: 'center' }}>
              <p style={{ color: 'var(--text-muted)', marginBottom: '0.85rem' }}>
                No WhatsApp accounts linked yet.
              </p>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => onNavigate('devices')}
              >
                + Add WA Device
              </button>
            </div>
          ) : (
            <div className="form-stack" style={{ gap: '0.8rem' }}>
              {devices.slice(0, 5).map((d) => {
                const cap = d.daily_limit_override ?? settings?.daily_limit_per_device ?? 250;
                const pct = cap > 0 ? Math.min(100, Math.round((d.sent_today / cap) * 100)) : 100;
                return (
                  <div key={d.id}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        fontSize: '0.84rem',
                        marginBottom: '0.28rem',
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
                        <span
                          className="dot"
                          style={{
                            color:
                              d.gowa_state === 'logged_in' && d.enabled
                                ? 'var(--success)'
                                : 'var(--danger)',
                          }}
                        />
                        <strong>{d.label || d.id}</strong>
                      </span>
                      <span className="mono" style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                        {d.sent_today} / {cap > 0 ? cap : '∞'}
                      </span>
                    </div>
                    <div
                      style={{
                        blockSize: '11px',
                        borderRadius: '999px',
                        background: 'var(--surface-hover)',
                        border: '1px solid var(--border)',
                        overflow: 'hidden',
                      }}
                    >
                      <div
                        style={{
                          inlineSize: `${Math.max(d.sent_today > 0 ? 5 : 0, pct)}%`,
                          blockSize: '100%',
                          background: 'linear-gradient(90deg, var(--accent) 0%, var(--accent-wave) 100%)',
                          borderRadius: '999px',
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </article>
      </section>

      {/* Bottom Active Queue Table (zero message content retention) */}
      <section className="card">
        <div className="card-header">
          <div>
            <h2 id={tableCaptionId} className="card-title">
              Active Outbound Queue
            </h2>
            <p className="card-subtitle">
              Messages waiting for anti-ban delay (message body is never stored and is deleted automatically after delivery)
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => onNavigate('queue')}
          >
            Manage Queue &rarr;
          </button>
        </div>

        {messages.length === 0 ? (
          <p style={{ color: 'var(--text-muted)', margin: '0.5rem 0' }}>
            No active queue items — all deliveries completed with zero message history retained.
          </p>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-labelledby={tableCaptionId}
            className="table-wrapper"
          >
            <table
              className="data-table queue-table"
              style={
                {
                  '--col-2': '"Status"',
                  '--col-3': '"Type"',
                  '--col-4': '"Device"',
                  '--col-5': '"Time"',
                  '--col-6': '"Action"',
                } as React.CSSProperties
              }
            >
              <thead>
                <tr>
                  <th style={{ inlineSize: '180px' }}>Recipient</th>
                  <th style={{ inlineSize: '125px' }}>Status</th>
                  <th style={{ inlineSize: '110px' }}>Type</th>
                  <th style={{ inlineSize: '150px' }}>Device</th>
                  <th style={{ inlineSize: '175px' }}>Time</th>
                  <th style={{ inlineSize: '95px' }}>Details</th>
                </tr>
              </thead>
              <tbody>
                {messages.slice(0, 8).map((m) => (
                  <tr key={m.id}>
                    <th scope="row" className="mono single-line">
                      {m.recipient}
                    </th>
                    <td>
                      <span className={`status-pill ${badgeTone(m.status)}`}>
                        {statusLabel(m.status)}
                      </span>
                    </td>
                    <td className="mono">{m.message_type}</td>
                    <td className="mono single-line">
                      {m.device_id_used || m.requested_device_id || 'Default'}
                    </td>
                    <td style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                      {formatTimestamp(m.scheduled_at || m.created_at)}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setSelectedMsg(m)}
                      >
                        Details
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <MessageDetailModal message={selectedMsg} onClose={() => setSelectedMsg(null)} />
    </>
  );
}
