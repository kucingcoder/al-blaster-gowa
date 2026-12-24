import { useEffect, useId, useMemo, useState } from 'react';
import { api } from '../api';
import { useServerTable } from '../hooks/useServerTable';
import type { Device, ScheduledMessage } from '../types';
import { formatCountdown, formatTimestamp, priorityLabel } from '../utils';
import { ConfirmDialog } from './ConfirmDialog';
import { DataTable, type DataTableColumn } from './DataTable';
import { ScheduledMessageModal } from './ScheduledMessageModal';

interface ScheduledMessagesPanelProps {
  devices: Device[];
  refreshTick: number;
  onRefresh: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

export function ScheduledMessagesPanel({
  devices,
  refreshTick,
  onRefresh,
  notify,
}: ScheduledMessagesPanelProps) {
  const captionId = useId();
  const [deviceFilter, setDeviceFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ScheduledMessage | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ScheduledMessage | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const filters = useMemo(
    () => ({
      device_id: deviceFilter,
      priority: priorityFilter,
    }),
    [deviceFilter, priorityFilter],
  );

  const table = useServerTable<ScheduledMessage, typeof filters>({
    initialLimit: 25,
    initialSortBy: 'scheduled_at',
    initialSortDir: 'asc',
    filters,
    refreshTick,
    fetcher: ({ limit, offset, search, sort_by, sort_dir, filters: f }) =>
      api.listScheduledMessages({
        device_id: f.device_id,
        priority: f.priority,
        search,
        sort_by,
        sort_dir,
        limit,
        offset,
      }),
  });

  const handleOpenCreate = () => {
    setEditing(null);
    setModalOpen(true);
  };

  const handleOpenEdit = async (item: ScheduledMessage) => {
    setBusyId(item.id);
    try {
      const fresh = await api.getScheduledMessage(item.id);
      setEditing(fresh);
      setModalOpen(true);
    } catch (err) {
      notify(
        'error',
        'Cannot edit message',
        err instanceof Error ? err.message : 'Message may already have been sent or deleted.',
      );
      table.refresh();
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setBusyId(target.id);
    try {
      await api.deleteScheduledMessage(target.id);
      notify('info', 'Scheduled message deleted', `Removed schedule for ${target.recipient}.`);
      table.refresh();
      onRefresh();
    } catch (err) {
      notify(
        'error',
        'Delete failed',
        err instanceof Error ? err.message : 'Message may already have been sent or deleted.',
      );
      table.refresh();
    } finally {
      setBusyId(null);
    }
  };

  const columns: Array<DataTableColumn<ScheduledMessage>> = [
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
      key: 'message',
      label: 'Message',
      render: (m) => (
        <>
          <div className="single-line" style={{ maxInlineSize: '360px' }}>
            {m.message || '(media only)'}
          </div>
          <div className="single-line mono" style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
            [{m.message_type}]{m.bypass_active_hours ? ' · bypass hours' : ''}
          </div>
        </>
      ),
    },
    {
      key: 'priority',
      label: 'Priority',
      width: '115px',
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
          {m.requested_device_id || 'Default'}
          {m.auto_failover ? ' ↻' : ''}
        </>
      ),
    },
    {
      key: 'scheduled_at',
      label: 'Scheduled For',
      width: '190px',
      sortable: true,
      render: (m) => {
        const countdown = formatCountdown(m.scheduled_at, nowMs);
        const isDue = new Date(m.scheduled_at).getTime() <= nowMs;
        return (
          <div>
            <div style={{ fontSize: '0.82rem' }}>{formatTimestamp(m.scheduled_at)}</div>
            <span className={`status-pill ${isDue ? 'info' : 'neutral'}`} style={{ marginBlockStart: '0.2rem' }}>
              {isDue ? 'Due now' : `In ${countdown}`}
            </span>
          </div>
        );
      },
    },
    {
      key: 'actions',
      label: 'Actions',
      width: '140px',
      render: (m) => (
        <div className="row-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={busyId === m.id}
            onClick={() => void handleOpenEdit(m)}
          >
            Edit
          </button>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            disabled={busyId === m.id}
            onClick={() => setDeleteTarget(m)}
          >
            Delete
          </button>
        </div>
      ),
    },
  ];

  return (
    <>
      <section className="card">
        <div className="card-header">
          <div>
            <h2 id={captionId} className="card-title">
              Scheduled Messages ({table.total})
            </h2>
            <p className="card-subtitle">
              One-time messages waiting for their send time. Edit or delete anytime before dispatch; sent messages are removed automatically.
            </p>
          </div>
          <div className="row-actions">
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => table.refresh()}
            >
              Refresh
            </button>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={handleOpenCreate}
            >
              + New Scheduled
            </button>
          </div>
        </div>

        <DataTable
          ariaLabel="Scheduled messages"
          labelledBy={captionId}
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
          searchPlaceholder="Search recipient, message, or device..."
          onSearchChange={table.setSearch}
          emptyText="No scheduled messages yet."
          filters={
            <>
              <label htmlFor="sm-dev-filter" className="visually-hidden">
                Filter by device
              </label>
              <select
                id="sm-dev-filter"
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

              <label htmlFor="sm-prio-filter" className="visually-hidden">
                Filter by priority
              </label>
              <select
                id="sm-prio-filter"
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

      <ScheduledMessageModal
        open={modalOpen}
        devices={devices}
        editing={editing}
        onClose={() => {
          setModalOpen(false);
          setEditing(null);
        }}
        onSaved={() => {
          table.refresh();
          onRefresh();
        }}
        notify={notify}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete scheduled message?"
        description={
          deleteTarget
            ? `The scheduled message to ${deleteTarget.recipient} will be permanently deleted and will not be sent.`
            : ''
        }
        confirmLabel="Yes, Delete"
        onConfirm={() => void handleDelete()}
        onCancel={() => setDeleteTarget(null)}
      />
    </>
  );
}
