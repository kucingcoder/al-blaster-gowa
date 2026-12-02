import { useId, useMemo, useState } from 'react';
import { api } from '../api';
import { useServerTable } from '../hooks/useServerTable';
import type { ActivityLog, Device } from '../types';
import { formatTimestamp } from '../utils';
import { DataTable, type DataTableColumn } from './DataTable';

interface LogsPanelProps {
  devices: Device[];
  refreshTick: number;
}

const LEVEL_TABS = [
  { key: 'all', label: 'All' },
  { key: 'info', label: 'Info' },
  { key: 'success', label: 'Success' },
  { key: 'warn', label: 'Warn' },
  { key: 'error', label: 'Error' },
];

const CATEGORIES = [
  'worker',
  'device',
  'webhook',
  'campaign',
  'auth',
  'api_keys',
  'setup',
];

function levelTone(level: string): string {
  switch (level) {
    case 'error':
      return 'danger';
    case 'warn':
      return 'warn';
    case 'success':
      return 'ok';
    default:
      return 'info';
  }
}

export function LogsPanel({ devices, refreshTick }: LogsPanelProps) {
  const captionId = useId();
  const [levelFilter, setLevelFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [deviceFilter, setDeviceFilter] = useState('all');

  const filters = useMemo(
    () => ({
      level: levelFilter,
      category: categoryFilter,
      device_id: deviceFilter,
    }),
    [levelFilter, categoryFilter, deviceFilter],
  );

  const table = useServerTable<ActivityLog, typeof filters>({
    initialLimit: 25,
    initialSortBy: 'id',
    initialSortDir: 'desc',
    filters,
    refreshTick,
    fetcher: ({ limit, offset, search, sort_by, sort_dir, filters: f }) =>
      api.listLogsPage({
        level: f.level,
        category: f.category,
        device_id: f.device_id,
        search,
        sort_by,
        sort_dir,
        limit,
        offset,
      }),
  });

  const columns: Array<DataTableColumn<ActivityLog>> = [
    {
      key: 'level',
      label: 'Level',
      width: '105px',
      sortable: true,
      render: (log) => (
        <span className={`status-pill ${levelTone(log.level)}`}>
          {log.level}
        </span>
      ),
    },
    {
      key: 'category',
      label: 'Category',
      width: '120px',
      sortable: true,
      cellClassName: 'mono',
      render: (log) => log.category,
    },
    {
      key: 'message',
      label: 'Message',
      isRowHeader: true,
      render: (log) => log.message,
    },
    {
      key: 'device_id',
      label: 'Device',
      width: '135px',
      sortable: true,
      cellClassName: 'mono single-line',
      render: (log) => log.device_id || '—',
    },
    {
      key: 'id',
      label: 'Time',
      width: '175px',
      sortable: true,
      cellClassName: 'single-line',
      render: (log) => (
        <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
          {formatTimestamp(log.created_at)}
        </span>
      ),
    },
  ];

  return (
    <section className="card">
      <div className="card-header">
        <div>
          <h2 id={captionId} className="card-title">
            Activity Logs ({table.total})
          </h2>
          <p className="card-subtitle">
            Retains the last 7 days of activity. Older logs are automatically purged.
          </p>
        </div>
        <button type="button" className="btn btn-sm" onClick={() => table.refresh()}>
          Refresh
        </button>
      </div>

      <DataTable
        ariaLabel="Activity logs"
        labelledBy={captionId}
        columns={columns}
        rows={table.items}
        getRowKey={(log) => log.id}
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
        searchPlaceholder="Search message, category, or device..."
        onSearchChange={table.setSearch}
        emptyText="No activity logs found."
        filters={
          <>
            <div className="filter-pills" role="group" aria-label="Filter level">
              {LEVEL_TABS.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  className={`btn btn-sm ${levelFilter === t.key ? 'btn-primary' : ''}`}
                  aria-pressed={levelFilter === t.key}
                  onClick={() => setLevelFilter(t.key)}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <label htmlFor="log-cat-filter" className="visually-hidden">
              Filter by category
            </label>
            <select
              id="log-cat-filter"
              className="datatable-select"
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
            >
              <option value="all">All Categories</option>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <label htmlFor="log-dev-filter" className="visually-hidden">
              Filter by device
            </label>
            <select
              id="log-dev-filter"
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
          </>
        }
      />
    </section>
  );
}
