import { useState } from 'react';
import { api } from '../api';
import type { Device, SettingsPublic } from '../types';
import { formatTimestamp, statusLabel } from '../utils';

interface DevicesPanelProps {
  devices: Device[];
  settings: SettingsPublic | null;
  onRefresh: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

export function DevicesPanel({
  devices,
  settings,
  onRefresh,
  notify,
}: DevicesPanelProps) {
  const [syncing, setSyncing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [limitDrafts, setLimitDrafts] = useState<Record<string, string>>({});

  const handleSync = async () => {
    setSyncing(true);
    try {
      const list = await api.syncDevices();
      notify('success', 'Sinkronisasi berhasil', `${list.length} perangkat ditemukan di GoWA.`);
      onRefresh();
    } catch (err) {
      notify('error', 'Gagal sinkronisasi GoWA', err instanceof Error ? err.message : undefined);
    } finally {
      setSyncing(false);
    }
  };

  const patchDevice = async (
    id: string,
    payload: Parameters<typeof api.updateDevice>[1],
    toastTitle: string,
  ) => {
    setBusyId(id);
    try {
      await api.updateDevice(id, payload);
      notify('success', toastTitle);
      onRefresh();
    } catch (err) {
      notify('error', 'Update perangkat gagal', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="form-stack">
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Perangkat Kurir GoWA</h2>
            <p className="card-subtitle">
              Pengiriman memakai nomor/perangkat yang ditentukan (atau perangkat default/aktif pertama), dan hanya beralih ke nomor lain jika request mengaktifkan auto-failover saat terjadi kendala.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-primary"
            disabled={syncing}
            onClick={handleSync}
          >
            {syncing ? 'Menyinkronkan...' : 'Sinkronisasi dari GoWA'}
          </button>
        </div>

        {devices.length === 0 ? (
          <div style={{ color: 'var(--text-muted)' }}>
            Belum ada perangkat GoWA yang tersimpan. Pastikan GoWA sudah berjalan dan ter-scan QR, lalu klik <strong>Sinkronisasi dari GoWA</strong> atau atur URL GoWA di tab Pengaturan.
          </div>
        ) : (
          <div className="two-col-grid">
            {devices.map((d) => {
              const effectiveLimit =
                d.daily_limit_override ?? settings?.daily_limit_per_device ?? 250;
              const pct =
                effectiveLimit > 0
                  ? Math.min(100, Math.round((d.sent_today / effectiveLimit) * 100))
                  : 0;
              const hasCooldown =
                d.cooldown_until && new Date(d.cooldown_until).getTime() > Date.now();
              const hasTimelock =
                d.timelock_until && new Date(d.timelock_until).getTime() > Date.now();
              const limitDraft =
                limitDrafts[d.id] ?? (d.daily_limit_override != null ? String(d.daily_limit_override) : '');

              return (
                <article
                  key={d.id}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 'var(--radius)',
                    padding: '1rem',
                    background: 'var(--surface-alt)',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', alignItems: 'center' }}>
                    <div>
                      <strong style={{ fontSize: '1rem' }}>{d.label || d.id}</strong>
                      <div className="mono" style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                        ID: {d.id} {d.phone_number ? `· ${d.phone_number}` : ''}
                      </div>
                    </div>
                    <span
                      className={`status-pill ${
                        !d.enabled
                          ? 'neutral'
                          : hasTimelock
                            ? 'danger'
                            : d.gowa_state === 'disconnected'
                              ? 'danger'
                              : hasCooldown
                                ? 'warn'
                                : 'ok'
                      }`}
                    >
                      {!d.enabled
                        ? 'Nonaktif'
                        : hasTimelock
                          ? 'Timelock'
                          : hasCooldown
                            ? 'Cooldown'
                            : statusLabel(d.gowa_state)}
                    </span>
                  </div>

                  <div style={{ margin: '0.85rem 0' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', marginBottom: '0.3rem' }}>
                      <span>Kuota Hari Ini</span>
                      <strong>
                        {d.sent_today} / {effectiveLimit > 0 ? effectiveLimit : 'Tanpa Batas'}
                      </strong>
                    </div>
                    <div className="progress-track">
                      <div className="progress-fill" style={{ inlineSize: `${pct}%` }} />
                    </div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '0.35rem' }}>
                      Batch saat ini: {d.batch_sent_count} / {settings?.batch_size ?? 20} · Terakhir kirim: {formatTimestamp(d.last_sent_at)}
                    </div>
                  </div>

                  {hasCooldown ? (
                    <div className="status-pill warn" style={{ marginBottom: '0.6rem' }}>
                      Cooldown hingga {formatTimestamp(d.cooldown_until)}
                    </div>
                  ) : null}
                  {hasTimelock ? (
                    <div className="status-pill danger" style={{ marginBottom: '0.6rem' }}>
                      Timelock hingga {formatTimestamp(d.timelock_until)}
                    </div>
                  ) : null}
                  {d.last_error ? (
                    <div style={{ fontSize: '0.8rem', color: 'var(--danger)', marginBottom: '0.6rem' }}>
                      Error terakhir ({d.consecutive_errors}x): {d.last_error}
                    </div>
                  ) : null}

                  <div className="field" style={{ marginBottom: '0.75rem' }}>
                    <label htmlFor={`cap-${d.id}`}>Override Batas Harian (kosong = ikuti global)</label>
                    <div style={{ display: 'flex', gap: '0.45rem' }}>
                      <input
                        id={`cap-${d.id}`}
                        type="number"
                        min={0}
                        placeholder={String(settings?.daily_limit_per_device ?? 250)}
                        value={limitDraft}
                        onChange={(e) =>
                          setLimitDrafts((prev) => ({ ...prev, [d.id]: e.target.value }))
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busyId === d.id}
                        onClick={() => {
                          const parsed = limitDraft.trim() === '' ? null : Number(limitDraft);
                          patchDevice(d.id, { daily_limit_override: parsed }, 'Kuota perangkat diperbarui');
                        }}
                      >
                        Simpan
                      </button>
                    </div>
                  </div>

                  <div className="row-actions">
                    <button
                      type="button"
                      className={`btn btn-sm ${d.enabled ? 'btn-warn' : 'btn-primary'}`}
                      disabled={busyId === d.id}
                      onClick={() =>
                        patchDevice(
                          d.id,
                          { enabled: !d.enabled },
                          d.enabled ? 'Perangkat dinonaktifkan' : 'Perangkat diaktifkan',
                        )
                      }
                    >
                      {d.enabled ? 'Nonaktifkan' : 'Aktifkan'}
                    </button>
                    {hasCooldown ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busyId === d.id}
                        onClick={() =>
                          patchDevice(d.id, { clear_cooldown: true }, 'Cooldown direset')
                        }
                      >
                        Akhiri Cooldown
                      </button>
                    ) : null}
                    {hasTimelock || d.consecutive_errors > 0 ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busyId === d.id}
                        onClick={() =>
                          patchDevice(
                            d.id,
                            { clear_timelock: true, reset_errors: true },
                            'Timelock & counter error direset',
                          )
                        }
                      >
                        Reset Timelock/Error
                      </button>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
