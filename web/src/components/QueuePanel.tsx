import { useEffect, useId, useMemo, useState } from 'react';
import { api } from '../api';
import { useServerTable } from '../hooks/useServerTable';
import type { DashboardStats, Device, Message } from '../types';
import { formatCountdown, formatTimestamp, priorityLabel, statusLabel } from '../utils';
import { ConfirmDialog } from './ConfirmDialog';
import { DataTable, type DataTableColumn } from './DataTable';
import { MessageDetailModal } from './MessageDetailModal';

interface QueuePanelProps {
  stats: DashboardStats | null;
  devices: Device[];
  searchQuery: string;
  onSearchChange: (q: string) => void;
  refreshTick: number;
  onRefresh: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

const STATUS_TABS = [
  { key: 'all', label: 'All' },
  { key: 'queued', label: 'Waiting' },
  { key: 'processing', label: 'Sending' },
  { key: 'failed', label: 'Failed' },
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
  devices,
  searchQuery,
  onSearchChange,
  refreshTick,
  onRefresh,
  notify,
}: QueuePanelProps) {
  const tableCaptionId = useId();
  const [statusFilter, setStatusFilter] = useState('all');
  const [deviceFilter, setDeviceFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState('all');

  const [selectedMsg, setSelectedMsg] = useState<Message | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [busyId, setBusyId] = useState<number | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const filters = useMemo(
    () => ({
      status: statusFilter,
      device_id: deviceFilter,
      priority: priorityFilter,
    }),
    [statusFilter, deviceFilter, priorityFilter],
  );

  const table = useServerTable<Message, typeof filters>({
    initialLimit: 25,
    initialSortBy: 'id',
    initialSortDir: 'desc',
    filters,
    externalSearch: searchQuery,
    refreshTick,
    fetcher: ({ limit, offset, search, sort_by, sort_dir, filters: f }) =>
      api.listMessages({
        status: f.status,
        device_id: f.device_id,
        priority: f.priority,
        search,
        sort_by,
        sort_dir,
        limit,
        offset,
      }),
  });

  const worker = stats?.worker;
  const countdown = worker?.next_action_at ? formatCountdown(worker.next_action_at, nowMs) : '';

  const handlePauseToggle = async () => {
    try {
      if (worker?.queue_paused) {
        await api.resumeQueue();
        notify('success', 'Queue resumed');
      } else {
        await api.pauseQueue();
        notify('info', 'Queue paused');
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
      table.refresh();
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
      table.refresh();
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
      table.refresh();
      onRefresh();
    } catch (err) {
      notify('error', 'Message action failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  const columns: Array<DataTableColumn<Message>> = [
    {
      key: 'recipient',
      label: 'Recipient',
      width: '170px',
      sortable: true,
      isRowHeader: true,
      cellClassName: 'mono single-line',
      render: (m) => m.recipient,
    },
    {
      key: 'status',
      label: 'Status',
      width: '120px',
      sortable: true,
      render: (m) => (
        <span className={`status-pill ${badgeTone(m.status)}`}>
          {statusLabel(m.status)}
        </span>
      ),
    },
    {
      key: 'notes',
      label: 'Type & Notes',
      render: (m) => (
        <>
          <div className="single-line mono" style={{ fontSize: '0.82rem' }}>
            [{m.message_type}] {m.attempts > 0 ? `· attempt ${m.attempts}/${m.max_attempts}` : ''}
          </div>
          {m.last_error ? (
            <div className="single-line" style={{ color: 'var(--danger)', fontSize: '0.78rem' }}>
              {m.last_error}
            </div>
          ) : null}
        </>
      ),
    },
    {
      key: 'priority',
      label: 'Priority',
      width: '120px',
      sortable: true,
      render: (m) => priorityLabel(m.priority),
    },
    {
      key: 'device',
      label: 'Device',
      width: '135px',
      cellClassName: 'mono single-line',
      render: (m) => (
        <>
          {m.device_id_used || m.requested_device_id || 'Default'}
          {m.auto_failover ? ' ↻' : ''}
        </>
      ),
    },
    {
      key: 'scheduled_at',
      label: 'Scheduled',
      width: '165px',
      sortable: true,
      render: (m) => (
        <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
          {formatTimestamp(m.scheduled_at || m.created_at)}
        </span>
      ),
    },
    {
      key: 'actions',
      label: 'Actions',
      width: '160px',
      render: (m) => (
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
      ),
    },
  ];

  return (
    <>
      <section className="worker-banner" aria-label="Dispatcher status">
        <div className="worker-banner-info">
          <span className={`status-pill ${workerBadgeTone(worker?.state ?? 'idle')}`}>
            <span className="dot" aria-hidden="true" />
            {worker?.state ?? 'loading'}
          </span>
          <div className="worker-banner-text">
            <strong>{worker?.detail ?? 'Loading status...'}</strong>
            <span>
              {countdown ? `Next action in ${countdown}` : 'Queue active'}
              {worker && !worker.within_active_hours ? ' · Outside active hours' : ''}
            </span>
          </div>
        </div>
        <div className="row-actions">
          <button type="button" className="btn btn-sm" onClick={handlePauseToggle}>
            {worker?.queue_paused ? 'Resume Queue' : 'Pause Queue'}
          </button>
          {(stats?.counts.failed ?? 0) > 0 ? (
            <button type="button" className="btn btn-sm btn-warn" onClick={handleRetryFailed}>
              Retry Failed ({stats?.counts.failed})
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
          <p className="stat-meta">{stats?.counts.processing ?? 0} sending</p>
        </div>
        <div className="stat-card">
          <p className="stat-label">Sent Today</p>
          <p className="stat-value">{stats?.counts.sent_today ?? 0}</p>
          <p className="stat-meta">Total: {stats?.counts.sent ?? 0}</p>
        </div>
        <div className="stat-card">
          <p className="stat-label">Failed / Skipped</p>
          <p className="stat-value">{(stats?.counts.failed ?? 0) + (stats?.counts.skipped ?? 0)}</p>
          <p className="stat-meta">{stats?.counts.cancelled ?? 0} cancelled</p>
        </div>
        <div className="stat-card">
          <p className="stat-label">Ready Devices</p>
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
              Outbound Queue ({table.total})
            </h2>
            <p className="card-subtitle">
              Waiting items only. Completed deliveries are cleared automatically.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => table.refresh()}
          >
            Refresh
          </button>
        </div>

        <DataTable
          ariaLabel="Outbound queue"
          labelledBy={tableCaptionId}
          columns={columns}
          rows={table.items}
          getRowKey={(m) => m.id}
          total={table.total}
          limit={table.limit}
          offset={table.offset}
          loading={table.loading}
          sortBy={table.sortBy}
          sortDir={table.sortDir}
          onSortChange={table.handleSortChange}
          onPageChange={table.setOffset}
          onLimitChange={table.handleLimitChange}
          searchValue={table.search}
          searchPlaceholder="Search recipient, device, or error..."
          onSearchChange={(val) => {
            table.setSearch(val);
            onSearchChange(val);
          }}
          emptyText="No items match the current filter."
          filters={
            <>
              <div className="filter-pills" role="group" aria-label="Filter status">
                {STATUS_TABS.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    className={`btn btn-sm ${statusFilter === t.key ? 'btn-primary' : ''}`}
                    aria-pressed={statusFilter === t.key}
                    onClick={() => setStatusFilter(t.key)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <label htmlFor="q-dev-filter" className="visually-hidden">
                Filter by device
              </label>
              <select
                id="q-dev-filter"
                className="datatable-select"
                value={deviceFilter}
                onChange={(e) => setDeviceFilter(e.target.value)}
              >
                <option value="all">All Devices</option>
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label || d.id}
                  </option>
                ))}
              </select>

              <label htmlFor="q-prio-filter" className="visually-hidden">
                Filter by priority
              </label>
              <select
                id="q-prio-filter"
                className="datatable-select"
                value={priorityFilter}
                onChange={(e) => setPriorityFilter(e.target.value)}
              >
                <option value="all">All Priorities</option>
                <option value="0">Normal (0)</option>
                <option value="5">High (5)</option>
                <option value="10">Urgent / OTP (10)</option>
              </select>
            </>
          }
        />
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
