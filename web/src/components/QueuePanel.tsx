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
  { key: 'all', label: 'Semua' },
  { key: 'queued', label: 'Antri' },
  { key: 'processing', label: 'Mengirim' },
  { key: 'sent', label: 'Terkirim' },
  { key: 'failed', label: 'Gagal' },
  { key: 'cancelled', label: 'Dibatalkan' },
  { key: 'skipped', label: 'Dilewati' },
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
        notify('success', 'Antrian dilanjutkan', 'Dispatcher aktif kembali.');
      } else {
        await api.pauseQueue();
        notify('info', 'Antrian dijeda', 'Pengiriman pesan baru dihentikan sementara.');
      }
      onRefresh();
    } catch (err) {
      notify('error', 'Gagal mengubah status antrian', err instanceof Error ? err.message : undefined);
    }
  };

  const handleRetryFailed = async () => {
    try {
      const res = await api.retryFailed();
      notify('success', 'Retry dijalankan', `${res.requeued} pesan gagal dimasukkan ke antrian.`);
      onRefresh();
    } catch (err) {
      notify('error', 'Gagal retry massal', err instanceof Error ? err.message : undefined);
    }
  };

  const handleClearFinished = async () => {
    setConfirmClearOpen(false);
    try {
      const res = await api.clearFinished();
      notify('info', 'Riwayat dibersihkan', `${res.deleted} pesan selesai dihapus.`);
      onRefresh();
    } catch (err) {
      notify('error', 'Gagal membersihkan riwayat', err instanceof Error ? err.message : undefined);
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
      notify('error', 'Aksi pesan gagal', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <section className="worker-banner" aria-label="Status dispatcher">
        <div className="worker-banner-info">
          <span className={`status-pill ${workerBadgeTone(worker?.state ?? 'idle')}`}>
            <span className="dot" aria-hidden="true" />
            {worker?.state ?? 'memuat'}
          </span>
          <div className="worker-banner-text">
            <strong>{worker?.detail ?? 'Memuat status worker...'}</strong>
            <span>
              {countdown ? `Aksi berikutnya dalam ${countdown}` : 'Siap memproses antrian sesuai aturan anti-ban'}
              {worker && !worker.within_active_hours ? ' · Sedang di luar jam kirim aktif' : ''}
            </span>
          </div>
        </div>
        <div className="row-actions">
          <button type="button" className="btn btn-sm" onClick={handlePauseToggle}>
            {worker?.queue_paused ? 'Lanjutkan Antrian' : 'Jeda Antrian'}
          </button>
          {(stats?.counts.failed ?? 0) > 0 ? (
            <button type="button" className="btn btn-sm btn-warn" onClick={handleRetryFailed}>
              Retry Semua Gagal ({stats?.counts.failed})
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setConfirmClearOpen(true)}
          >
            Bersihkan Selesai
          </button>
        </div>
      </section>

      <section className="stats-grid" aria-label="Ringkasan statistik">
        <div className="stat-card">
          <p className="stat-label">Dalam Antrian</p>
          <p className="stat-value">{(stats?.counts.queued ?? 0) + (stats?.counts.processing ?? 0)}</p>
          <p className="stat-meta">{stats?.counts.processing ?? 0} sedang diproses</p>
        </div>
        <div className="stat-card">
          <p className="stat-label">Terkirim Hari Ini</p>
          <p className="stat-value">{stats?.counts.sent_today ?? 0}</p>
          <p className="stat-meta">Total historis: {stats?.counts.sent ?? 0}</p>
        </div>
        <div className="stat-card">
          <p className="stat-label">Gagal / Dilewati</p>
          <p className="stat-value">{(stats?.counts.failed ?? 0) + (stats?.counts.skipped ?? 0)}</p>
          <p className="stat-meta">{stats?.counts.cancelled ?? 0} dibatalkan</p>
        </div>
        <div className="stat-card">
          <p className="stat-label">Perangkat WA Siap</p>
          <p className="stat-value">
            {stats?.devices_ready ?? 0} / {stats?.devices_total ?? 0}
          </p>
          <p className="stat-meta">{stats?.active_campaigns ?? 0} campaign aktif</p>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h2 id={tableCaptionId} className="card-title">
              Antrian &amp; Log Pengiriman ({totalMessages})
            </h2>
            <p className="card-subtitle">
              Diurutkan berdasarkan terbaru. Worker otomatis mengirim berdasarkan prioritas tertinggi dan jeda acak.
            </p>
          </div>
        </div>

        <div className="toolbar">
          <div className="filter-pills" role="group" aria-label="Filter status pesan">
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
                Cari nomor atau isi pesan
              </label>
              <input
                id="queue-search"
                type="search"
                placeholder="Cari nomor / isi pesan..."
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
                Cari
              </button>
            </form>
          </search>
        </div>

        {messages.length === 0 ? (
          <p style={{ color: 'var(--text-muted)', margin: '1rem 0' }}>
            Belum ada pesan yang cocok dengan filter saat ini.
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
                  '--col-3': '"Pesan"',
                  '--col-4': '"Prioritas"',
                  '--col-5': '"Device"',
                  '--col-6': '"Waktu"',
                  '--col-7': '"Aksi"',
                } as React.CSSProperties
              }
            >
              <thead>
                <tr>
                  <th style={{ inlineSize: '165px' }}>Tujuan</th>
                  <th style={{ inlineSize: '110px' }}>Status</th>
                  <th>Pesan</th>
                  <th style={{ inlineSize: '115px' }}>Prioritas</th>
                  <th style={{ inlineSize: '125px' }}>Device</th>
                  <th style={{ inlineSize: '165px' }}>Waktu</th>
                  <th style={{ inlineSize: '150px' }}>Aksi</th>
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
                      <div className="single-line">
                        {m.rendered_text || m.template_text || `[${m.message_type}]`}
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
                      {formatTimestamp(m.sent_at || m.scheduled_at || m.created_at)}
                    </td>
                    <td>
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setSelectedMsg(m)}
                        >
                          Detail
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
                            Batal
                          </button>
                        ) : null}
                        {m.status !== 'processing' && m.status !== 'queued' ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busyId === m.id}
                            onClick={() => handleRowAction(m.id, 'delete')}
                          >
                            Hapus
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
        title="Bersihkan riwayat selesai?"
        description="Semua pesan dengan status Terkirim, Dibatalkan, atau Dilewati akan dihapus dari daftar. Pesan yang masih mengantri tetap aman."
        confirmLabel="Ya, Bersihkan"
        onConfirm={handleClearFinished}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </>
  );
}
