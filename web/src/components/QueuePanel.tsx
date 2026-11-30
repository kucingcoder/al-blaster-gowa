import { startTransition, useEffect, useId, useState } from 'react';
import { api } from '../api';
import type { DashboardStats, Message } from '../types';
import { formatCountdown, formatTimestamp, priorityLabel, statusLabel } from '../utils';
import { ConfirmDialog } from './ConfirmDialog';
import { MessageDetailModal } from './MessageDetailModal';

interface QueuePanelProps {
  stats: DashboardStats | null;
  messages: Message[];
  totalMessages: number;
  statusFilter: string;
  searchQuery: string;
  onFilterChange: (status: string) => void;
  onSearchChange: (q: string) => void;
  onRefresh: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

const STATUS_TABS = [
  { key: 'all', label: 'All Queued' },
  { key: 'queued', label: 'Waiting' },
  { key: 'processing', label: 'Sending' },
];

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

export function QueuePanel({
  stats,
  messages,
  totalMessages,
  statusFilter,
  searchQuery,
  onFilterChange,
  onSearchChange,
  onRefresh,
  notify,
}: QueuePanelProps) {
  const tableCaptionId = useId();
  const [searchDraft, setSearchDraft] = useState(searchQuery);
  const [selectedMsg, setSelectedMsg] = useState<Message | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyId, setBusyId] = useState<number | null>(null);

  useEffect(() => {
    setSearchDraft(searchQuery);
  }, [searchQuery]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const worker = stats?.worker;
  const countdown = worker?.next_action_at ? formatCountdown(worker.next_action_at, nowMs) : '';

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

  const handleRetryFailed = async () => {
    try {
      const res = await api.retryFailed();
      notify('success', 'Retry started', `${res.requeued} failed messages requeued.`);
      onRefresh();
    } catch (err) {
      notify('error', 'Bulk retry failed', err instanceof Error ? err.message : undefined);
    }
  };

  const handleClearFinished = async () => {
    setConfirmClearOpen(false);
    try {
      const res = await api.clearFinished();
      notify('info', 'History cleared', `${res.deleted} finished messages removed.`);
      onRefresh();
    } catch (err) {
      notify('error', 'Failed to clear history', err instanceof Error ? err.message : undefined);
    }
  };

  const handleRowAction = async (id: number, action: 'retry' | 'cancel' | 'delete') => {
    setBusyId(id);
    try {
      if (action === 'retry') await api.retryMessage(id);
      else if (action === 'cancel') await api.cancelMessage(id);
      else await api.deleteMessage(id);
      onRefresh();
    } catch (err) {
      notify('error', 'Message action failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <section className="worker-banner" aria-label="Dispatcher status">
        <div className="worker-banner-info">
          <span className={`status-pill ${workerBadgeTone(worker?.state ?? 'idle')}`}>
            <span className="dot" aria-hidden="true" />
            {worker?.state ?? 'loading'}
          </span>
          <div className="worker-banner-text">
            <strong>{worker?.detail ?? 'Loading worker status...'}</strong>
            <span>
              {countdown ? `Next action in ${countdown}` : 'Ready to process queue according to anti-ban rules'}
              {worker && !worker.within_active_hours ? ' · Currently outside active hours' : ''}
            </span>
          </div>
        </div>
        <div className="row-actions">
          <button type="button" className="btn btn-sm" onClick={handlePauseToggle}>
            {worker?.queue_paused ? 'Resume Queue' : 'Pause Queue'}
          </button>
          {(stats?.counts.failed ?? 0) > 0 ? (
            <button type="button" className="btn btn-sm btn-warn" onClick={handleRetryFailed}>
              Retry All Failed ({stats?.counts.failed})
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setConfirmClearOpen(true)}
          >
            Clear Finished
          </button>
        </div>
      </section>

      <section className="stats-grid" aria-label="Queue statistics">
        <div className="stat-card">
          <p className="stat-label">In Queue</p>
          <p className="stat-value">{(stats?.counts.queued ?? 0) + (stats?.counts.processing ?? 0)}</p>
          <p className="stat-meta">{stats?.counts.processing ?? 0} currently sending</p>
        </div>
        <div className="stat-card">
          <p className="stat-label">Sent Today</p>
          <p className="stat-value">{stats?.counts.sent_today ?? 0}</p>
          <p className="stat-meta">Historical total: {stats?.counts.sent ?? 0}</p>
        </div>
        <div className="stat-card">
          <p className="stat-label">Failed / Skipped</p>
          <p className="stat-value">{(stats?.counts.failed ?? 0) + (stats?.counts.skipped ?? 0)}</p>
          <p className="stat-meta">{stats?.counts.cancelled ?? 0} cancelled</p>
        </div>
        <div className="stat-card">
          <p className="stat-label">Ready WA Devices</p>
          <p className="stat-value">
            {stats?.devices_ready ?? 0} / {stats?.devices_total ?? 0}
          </p>
          <p className="stat-meta">{stats?.active_campaigns ?? 0} active campaigns</p>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h2 id={tableCaptionId} className="card-title">
              Active Outbound Queue ({totalMessages})
            </h2>
            <p className="card-subtitle">
              Anti-Ban Pass-Through Mode: shows only items waiting for delay/schedule. Message content is never stored and is automatically deleted upon completion.
            </p>
          </div>
        </div>

        <div className="toolbar">
          <div className="filter-pills" role="group" aria-label="Filter message status">
            {STATUS_TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                className={`btn btn-sm ${statusFilter === tab.key ? 'btn-primary' : ''}`}
                aria-pressed={statusFilter === tab.key}
                onClick={() => {
                  startTransition(() => onFilterChange(tab.key));
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <search>
            <form
              className="search-form"
              onSubmit={(e) => {
                e.preventDefault();
                startTransition(() => onSearchChange(searchDraft));
              }}
            >
              <label htmlFor="queue-search" className="visually-hidden">
                Search recipient number
              </label>
              <input
                id="queue-search"
                type="search"
                placeholder="Search recipient number..."
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={searchDraft}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchDraft(val);
                  if (val === '') {
                    startTransition(() => onSearchChange(''));
                  }
                }}
              />
              <button type="submit" className="btn btn-sm">
                Search
              </button>
            </form>
          </search>
        </div>

        {messages.length === 0 ? (
          <p style={{ color: 'var(--text-muted)', margin: '1rem 0' }}>
            No items currently in queue.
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
                  '--col-3': '"Type & Info"',
                  '--col-4': '"Priority"',
                  '--col-5': '"Device"',
                  '--col-6': '"Scheduled"',
                  '--col-7': '"Actions"',
                } as React.CSSProperties
              }
            >
              <thead>
                <tr>
                  <th style={{ inlineSize: '165px' }}>Recipient</th>
                  <th style={{ inlineSize: '115px' }}>Status</th>
                  <th>Type &amp; Notes</th>
                  <th style={{ inlineSize: '115px' }}>Priority</th>
                  <th style={{ inlineSize: '130px' }}>Device</th>
                  <th style={{ inlineSize: '165px' }}>Scheduled</th>
                  <th style={{ inlineSize: '150px' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {messages.map((m) => (
                  <tr key={m.id}>
                    <th scope="row" className="mono single-line">
                      {m.recipient}
                    </th>
                    <td>
                      <span className={`status-pill ${badgeTone(m.status)}`}>
                        {statusLabel(m.status)}
                      </span>
                    </td>
                    <td>
                      <div className="single-line mono" style={{ fontSize: '0.82rem' }}>
                        [{m.message_type}] {m.attempts > 0 ? `· attempt ${m.attempts}/${m.max_attempts}` : '· body not stored'}
                      </div>
                      {m.last_error ? (
                        <div className="single-line" style={{ color: 'var(--danger)', fontSize: '0.78rem' }}>
                          {m.last_error}
                        </div>
                      ) : null}
                    </td>
                    <td>{priorityLabel(m.priority)}</td>
                    <td className="mono single-line">
                      {m.device_id_used || m.requested_device_id || 'Default'}
                      {m.auto_failover ? ' ↻' : ''}
                    </td>
                    <td style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                      {formatTimestamp(m.scheduled_at || m.created_at)}
                    </td>
                    <td>
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setSelectedMsg(m)}
                        >
                          Details
                        </button>
                        {m.status === 'failed' || m.status === 'cancelled' || m.status === 'skipped' ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-warn"
                            disabled={busyId === m.id}
                            onClick={() => handleRowAction(m.id, 'retry')}
                          >
                            Retry
                          </button>
                        ) : null}
                        {m.status === 'queued' ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            disabled={busyId === m.id}
                            onClick={() => handleRowAction(m.id, 'cancel')}
                          >
                            Cancel
                          </button>
                        ) : null}
                        {m.status !== 'processing' && m.status !== 'queued' ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busyId === m.id}
                            onClick={() => handleRowAction(m.id, 'delete')}
                          >
                            Delete
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <MessageDetailModal message={selectedMsg} onClose={() => setSelectedMsg(null)} />

      <ConfirmDialog
        open={confirmClearOpen}
        title="Clear finished items?"
        description="All messages with Sent, Cancelled, or Skipped status will be removed from the list. Queued messages remain untouched."
        confirmLabel="Yes, Clear"
        onConfirm={handleClearFinished}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </>
  );
}
