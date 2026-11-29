import { useEffect, useState } from 'react';
import { api } from '../api';
import type { ApiKeyItem, Device, PairingSnapshot, SettingsPublic } from '../types';
import { formatTimestamp, statusLabel } from '../utils';
import { DeviceIntegrationModal } from './DeviceIntegrationModal';

interface DevicesPanelProps {
  devices: Device[];
  apiKeys: ApiKeyItem[];
  settings: SettingsPublic | null;
  pairings: Record<string, PairingSnapshot>;
  onPairingSnapshot: (snap: PairingSnapshot) => void;
  onRefresh: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

export function DevicesPanel({
  devices,
  apiKeys,
  settings,
  pairings,
  onPairingSnapshot,
  onRefresh,
  notify,
}: DevicesPanelProps) {
  const [syncing, setSyncing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [limitDrafts, setLimitDrafts] = useState<Record<string, string>>({});
  const [showAddForm, setShowAddForm] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newId, setNewId] = useState('');
  const [newPairPhone, setNewPairPhone] = useState('');
  const [creating, setCreating] = useState(false);

  const [openPairingMap, setOpenPairingMap] = useState<Record<string, boolean>>({});
  const [pairPhoneDrafts, setPairPhoneDrafts] = useState<Record<string, string>>({});
  const [pairBusyId, setPairBusyId] = useState<string | null>(null);
  const [integrationDevice, setIntegrationDevice] = useState<Device | null>(null);

  const activePairingIds = devices
    .filter((d) => {
      const snap = pairings[d.id];
      if (d.gowa_state === 'logged_in') return false;
      return Boolean(
        openPairingMap[d.id] ||
          snap?.status === 'connecting' ||
          snap?.status === 'qr_ready' ||
          snap?.status === 'pair_code_ready',
      );
    })
    .map((d) => d.id);

  useEffect(() => {
    if (activePairingIds.length === 0) return;
    const timer = window.setInterval(() => {
      for (const id of activePairingIds) {
        void api
          .getDevicePairing(id)
          .then(onPairingSnapshot)
          .catch(() => {});
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [activePairingIds.join(','), onPairingSnapshot]);

  const handleSync = async () => {
    setSyncing(true);
    try {
      const list = await api.syncDevices();
      notify('success', 'Status diperbarui', `${list.length} perangkat WhatsApp terdaftar.`);
      onRefresh();
    } catch (err) {
      notify('error', 'Gagal memperbarui status', err instanceof Error ? err.message : undefined);
    } finally {
      setSyncing(false);
    }
  };

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setCreating(true);
    try {
      const created = await api.createDevice({
        id: newId.trim() || undefined,
        label: newLabel.trim() || undefined,
        phone_number: newPairPhone.trim() || undefined,
        auto_connect: true,
      });
      setOpenPairingMap((prev) => ({ ...prev, [created.id]: true }));
      const snap = await api.getDevicePairing(created.id).catch(() => null);
      if (snap) onPairingSnapshot(snap);
      setNewLabel('');
      setNewId('');
      setNewPairPhone('');
      setShowAddForm(false);
      notify(
        'success',
        'Perangkat ditambahkan',
        'Silakan scan QR code atau gunakan kode pairing 8 karakter.',
      );
      onRefresh();
    } catch (err) {
      notify('error', 'Gagal menambah perangkat', err instanceof Error ? err.message : undefined);
    } finally {
      setCreating(false);
    }
  };

  const handleConnect = async (id: string) => {
    setBusyId(id);
    setOpenPairingMap((prev) => ({ ...prev, [id]: true }));
    try {
      const snap = await api.connectDevice(id);
      onPairingSnapshot(snap);
      notify('info', 'Menghubungkan ke WhatsApp...', 'Menunggu QR / kode pairing siap.');
      onRefresh();
    } catch (err) {
      notify('error', 'Gagal menyambungkan', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  const handleDisconnect = async (id: string) => {
    setBusyId(id);
    try {
      await api.disconnectDevice(id);
      setOpenPairingMap((prev) => ({ ...prev, [id]: false }));
      notify('info', 'Sesi diputus sementara', 'Kredensial session tetap tersimpan.');
      onRefresh();
    } catch (err) {
      notify('error', 'Gagal memutus sesi', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  const handleLogout = async (d: Device) => {
    if (
      !window.confirm(
        `Logout WhatsApp untuk "${d.label || d.id}"? Anda perlu scan QR / pairing ulang untuk memakai akun ini lagi.`,
      )
    ) {
      return;
    }
    setBusyId(d.id);
    try {
      await api.logoutDevice(d.id);
      setOpenPairingMap((prev) => ({ ...prev, [d.id]: false }));
      notify('success', 'Perangkat berhasil logout');
      onRefresh();
    } catch (err) {
      notify('error', 'Gagal logout perangkat', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (d: Device) => {
    if (
      !window.confirm(
        `Hapus permanen perangkat "${d.label || d.id}" beserta database session-nya?`,
      )
    ) {
      return;
    }
    setBusyId(d.id);
    try {
      await api.deleteDevice(d.id);
      notify('success', 'Perangkat dihapus');
      onRefresh();
    } catch (err) {
      notify('error', 'Gagal menghapus perangkat', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  const handleRequestPairCode = async (id: string) => {
    const phone = (pairPhoneDrafts[id] ?? '').trim();
    if (!phone) {
      notify('error', 'Nomor HP kosong', 'Masukkan nomor WhatsApp target (mis. 081234567890).');
      return;
    }
    setPairBusyId(id);
    setOpenPairingMap((prev) => ({ ...prev, [id]: true }));
    try {
      const res = await api.pairCodeDevice(id, { phone_number: phone });
      if (res.pairing) onPairingSnapshot(res.pairing);
      notify('success', `Kode pairing: ${res.pairing_code}`, 'Masukkan di WhatsApp HP -> Perangkat Tertaut.');
    } catch (err) {
      notify('error', 'Gagal membuat kode pairing', err instanceof Error ? err.message : undefined);
    } finally {
      setPairBusyId(null);
    }
  };

  const copyPairCode = async (code: string) => {
    try {
      await navigator.clipboard?.writeText(code);
      notify('success', 'Kode pairing disalin', code);
    } catch {
      notify('info', 'Salin manual kode pairing', code);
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
      <div className="page-header">
        <div>
          <h1 className="page-title">Perangkat WhatsApp &amp; Webhook</h1>
          <p className="page-subtitle">
            Kelola akun WA multi-device secara mandiri, scan QR / Pairing Code, serta atur Webhook pesan masuk &amp; API Key per nomor.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setShowAddForm((v) => !v)}
          >
            {showAddForm ? 'Tutup Form' : '+ Tambah Perangkat WA'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={syncing}
            onClick={handleSync}
          >
            {syncing ? 'Memperbarui...' : 'Segarkan Status'}
          </button>
        </div>
      </div>

      <section className="card form-stack">
        {showAddForm ? (
          <form
            onSubmit={handleCreate}
            style={{
              border: '1px solid var(--border)',
              borderRadius: '14px',
              padding: '1rem',
              background: 'var(--surface-alt)',
            }}
            className="form-stack"
          >
            <strong style={{ fontSize: '0.95rem' }}>Tambah Slot Akun WhatsApp Baru</strong>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="new-dev-label">Label / Nama Perangkat</label>
                <input
                  id="new-dev-label"
                  type="text"
                  placeholder="Mis. WA Utama / CS 1"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="new-dev-id">ID Perangkat (opsional)</label>
                <span className="hint">Huruf, angka, &lsquo;-&rsquo; atau &lsquo;_&rsquo; (kosong = otomatis)</span>
                <input
                  id="new-dev-id"
                  type="text"
                  className="mono"
                  placeholder="Mis. wa-utama"
                  value={newId}
                  onChange={(e) => setNewId(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="new-dev-phone">Nomor HP untuk Pairing Code (opsional)</label>
                <span className="hint">Isi jika ingin langsung membuat kode pairing 8 digit</span>
                <input
                  id="new-dev-phone"
                  type="text"
                  placeholder="Mis. 081234567890"
                  value={newPairPhone}
                  onChange={(e) => setNewPairPhone(e.target.value)}
                />
              </div>
            </div>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button type="submit" className="btn btn-primary" disabled={creating}>
                {creating ? 'Menyiapkan Sesi...' : 'Buat & Mulai Pairing'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setShowAddForm(false)}
              >
                Batal
              </button>
            </div>
          </form>
        ) : null}

        {devices.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', paddingBlock: '1rem' }}>
            Belum ada akun WhatsApp yang ditambahkan. Klik <strong>+ Tambah Perangkat WA</strong> di atas, lalu scan QR code atau masukkan kode pairing 8 digit dari aplikasi WhatsApp Anda.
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
                limitDrafts[d.id] ??
                (d.daily_limit_override != null ? String(d.daily_limit_override) : '');
              const snap = pairings[d.id];
              const isConnected = d.gowa_state === 'logged_in';
              const isBusy = busyId === d.id;
              const showPairingBox =
                !isConnected &&
                Boolean(
                  openPairingMap[d.id] ||
                    snap?.status === 'connecting' ||
                    snap?.status === 'qr_ready' ||
                    snap?.status === 'pair_code_ready' ||
                    snap?.status === 'expired' ||
                    snap?.status === 'error',
                );

              return (
                <article
                  key={d.id}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: '14px',
                    padding: '1.05rem',
                    background: 'var(--surface-alt)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: '0.5rem',
                      alignItems: 'flex-start',
                    }}
                  >
                    <div>
                      <strong style={{ fontSize: '1.02rem' }}>{d.label || d.id}</strong>
                      <div className="mono" style={{ fontSize: '0.79rem', color: 'var(--text-muted)' }}>
                        ID: {d.id} {d.phone_number ? `· ${d.phone_number}` : ''}
                      </div>
                    </div>
                    <span
                      className={`status-pill ${
                        !d.enabled
                          ? 'neutral'
                          : hasTimelock
                            ? 'danger'
                            : d.gowa_state === 'logged_in'
                              ? hasCooldown
                                ? 'warn'
                                : 'ok'
                              : d.gowa_state === 'connecting' || d.gowa_state === 'pairing'
                                ? 'info'
                                : 'danger'
                      }`}
                    >
                      <span className="dot" aria-hidden="true" />
                      {!d.enabled
                        ? 'Nonaktif'
                        : hasTimelock
                          ? 'Timelock'
                          : hasCooldown
                            ? 'Cooldown'
                            : statusLabel(d.gowa_state)}
                    </span>
                  </div>

                  {/* Per-Device API Key & Webhook Status Strip */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginTop: '0.65rem' }}>
                    <span className={`status-pill ${d.webhook_enabled ? 'ok' : 'neutral'}`}>
                      Webhook: {d.webhook_enabled ? 'Aktif' : 'Off'}
                    </span>
                    {(() => {
                      const scopedCount = apiKeys.filter(
                        (k) =>
                          k.enabled &&
                          k.role === 'scoped' &&
                          k.allowed_device_ids.includes(d.id),
                      ).length;
                      return (
                        <span className={`status-pill ${scopedCount > 0 ? 'coral' : 'neutral'}`}>
                          API Key Khusus: {scopedCount > 0 ? `${scopedCount} aktif` : 'Belum'}
                        </span>
                      );
                    })()}
                    {d.webhook_last_status ? (
                      <span className="status-pill neutral">
                        {d.webhook_last_status}
                      </span>
                    ) : null}
                  </div>

                  {showPairingBox ? (
                    <div
                      style={{
                        marginTop: '0.85rem',
                        padding: '0.85rem',
                        borderRadius: '12px',
                        border: '1px solid var(--border)',
                        background: 'var(--surface)',
                      }}
                      className="form-stack"
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '0.5rem',
                        }}
                      >
                        <strong style={{ fontSize: '0.9rem' }}>
                          Tautkan WhatsApp ({snap ? statusLabel(snap.status) : 'Menyiapkan'})
                        </strong>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            setOpenPairingMap((prev) => ({ ...prev, [d.id]: false }))
                          }
                        >
                          Sembunyikan
                        </button>
                      </div>

                      {snap?.qr_svg ? (
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.45rem' }}>
                          <img
                            src={`data:image/svg+xml;utf8,${encodeURIComponent(snap.qr_svg)}`}
                            alt={`QR Code ${d.label || d.id}`}
                            style={{
                              width: '210px',
                              height: '210px',
                              background: '#ffffff',
                              padding: '0.55rem',
                              borderRadius: '10px',
                              border: '1px solid #d4d4d8',
                            }}
                          />
                          <span className="hint" style={{ textAlign: 'center' }}>
                            Buka WhatsApp di HP &rarr; Perangkat Tertaut &rarr; Tautkan perangkat, lalu scan QR ini.
                          </span>
                        </div>
                      ) : snap?.status === 'connecting' ? (
                        <p className="hint" style={{ margin: 0 }}>
                          Menghubungkan ke server WhatsApp dan membuat QR code...
                        </p>
                      ) : null}

                      {snap?.pair_code ? (
                        <div
                          style={{
                            padding: '0.65rem 0.75rem',
                            borderRadius: '10px',
                            background: 'var(--surface-alt)',
                            border: '1px solid var(--border)',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '0.5rem',
                          }}
                        >
                          <div>
                            <div className="hint" style={{ marginBottom: '0.15rem' }}>
                              Kode Pairing 8 Karakter:
                            </div>
                            <strong
                              className="mono"
                              style={{ fontSize: '1.25rem', letterSpacing: '0.14em' }}
                            >
                              {snap.pair_code}
                            </strong>
                          </div>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => void copyPairCode(snap.pair_code!)}
                          >
                            Salin
                          </button>
                        </div>
                      ) : null}

                      {snap?.error ? (
                        <div className="status-pill danger" style={{ fontSize: '0.8rem' }}>
                          {snap.error}
                        </div>
                      ) : null}

                      <div className="field" style={{ marginBottom: 0 }}>
                        <label htmlFor={`pair-phone-${d.id}`} style={{ fontSize: '0.8rem' }}>
                          Atau tautkan memakai nomor HP (tanpa scan QR)
                        </label>
                        <div style={{ display: 'flex', gap: '0.45rem' }}>
                          <input
                            id={`pair-phone-${d.id}`}
                            type="text"
                            placeholder="081234567890"
                            value={pairPhoneDrafts[d.id] ?? ''}
                            onChange={(e) =>
                              setPairPhoneDrafts((prev) => ({
                                ...prev,
                                [d.id]: e.target.value,
                              }))
                            }
                          />
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={pairBusyId === d.id}
                            onClick={() => void handleRequestPairCode(d.id)}
                          >
                            {pairBusyId === d.id ? 'Meminta...' : 'Minta Kode'}
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  <div style={{ margin: '0.85rem 0' }}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: '0.82rem',
                        marginBottom: '0.3rem',
                      }}
                    >
                      <span>Kuota Hari Ini</span>
                      <strong>
                        {d.sent_today} / {effectiveLimit > 0 ? effectiveLimit : 'Tanpa Batas'}
                      </strong>
                    </div>
                    <div className="progress-track">
                      <div className="progress-fill" style={{ inlineSize: `${pct}%` }} />
                    </div>
                    <div
                      style={{
                        fontSize: '0.77rem',
                        color: 'var(--text-muted)',
                        marginTop: '0.35rem',
                      }}
                    >
                      Batch saat ini: {d.batch_sent_count} / {settings?.batch_size ?? 20} · Terakhir kirim:{' '}
                      {formatTimestamp(d.last_sent_at)}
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
                    <label htmlFor={`cap-${d.id}`}>
                      Override Batas Harian (kosong = ikuti global)
                    </label>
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
                        disabled={isBusy}
                        onClick={() => {
                          const parsed = limitDraft.trim() === '' ? null : Number(limitDraft);
                          void patchDevice(
                            d.id,
                            { daily_limit_override: parsed },
                            'Kuota perangkat diperbarui',
                          );
                        }}
                      >
                        Simpan
                      </button>
                    </div>
                  </div>

                  <div className="row-actions" style={{ flexWrap: 'wrap' }}>
                    {!isConnected ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={isBusy}
                        onClick={() => void handleConnect(d.id)}
                      >
                        {snap?.qr_svg ? 'Muat Ulang QR' : 'Sambungkan / QR'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={isBusy}
                        onClick={() => void handleDisconnect(d.id)}
                      >
                        Putus Sementara
                      </button>
                    )}

                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setIntegrationDevice(d)}
                    >
                      API &amp; Webhook
                    </button>

                    {(isConnected || d.gowa_state === 'connecting' || d.gowa_state === 'pairing') ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-warn"
                        disabled={isBusy}
                        onClick={() => void handleLogout(d)}
                      >
                        Logout WA
                      </button>
                    ) : null}

                    <button
                      type="button"
                      className={`btn btn-sm ${d.enabled ? 'btn-warn' : 'btn-primary'}`}
                      disabled={isBusy}
                      onClick={() =>
                        void patchDevice(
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
                        disabled={isBusy}
                        onClick={() =>
                          void patchDevice(
                            d.id,
                            { clear_cooldown: true },
                            'Cooldown direset',
                          )
                        }
                      >
                        Akhiri Cooldown
                      </button>
                    ) : null}

                    {hasTimelock || d.consecutive_errors > 0 ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={isBusy}
                        onClick={() =>
                          void patchDevice(
                            d.id,
                            { clear_timelock: true, reset_errors: true },
                            'Timelock & counter error direset',
                          )
                        }
                      >
                        Reset Timelock/Error
                      </button>
                    ) : null}

                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      disabled={isBusy}
                      onClick={() => void handleDelete(d)}
                    >
                      Hapus
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      <DeviceIntegrationModal
        device={integrationDevice}
        apiKeys={apiKeys}
        onClose={() => setIntegrationDevice(null)}
        onSaved={onRefresh}
        notify={notify}
      />
    </div>
  );
}
