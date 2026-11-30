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
      notify('success', 'Status refreshed', `${list.length} WhatsApp devices registered.`);
      onRefresh();
    } catch (err) {
      notify('error', 'Failed to refresh status', err instanceof Error ? err.message : undefined);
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
        'Device added',
        'Scan the QR code or use the 8-character pairing code.',
      );
      onRefresh();
    } catch (err) {
      notify('error', 'Failed to add device', err instanceof Error ? err.message : undefined);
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
      notify('info', 'Connecting to WhatsApp...', 'Waiting for QR / pairing code.');
      onRefresh();
    } catch (err) {
      notify('error', 'Failed to connect', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  const handleDisconnect = async (id: string) => {
    setBusyId(id);
    try {
      await api.disconnectDevice(id);
      setOpenPairingMap((prev) => ({ ...prev, [id]: false }));
      notify('info', 'Session disconnected', 'Session credentials remain saved.');
      onRefresh();
    } catch (err) {
      notify('error', 'Failed to disconnect session', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  const handleLogout = async (d: Device) => {
    if (
      !window.confirm(
        `Log out WhatsApp for "${d.label || d.id}"? You will need to scan QR / pair again to use this account.`,
      )
    ) {
      return;
    }
    setBusyId(d.id);
    try {
      await api.logoutDevice(d.id);
      setOpenPairingMap((prev) => ({ ...prev, [d.id]: false }));
      notify('success', 'Device logged out');
      onRefresh();
    } catch (err) {
      notify('error', 'Failed to log out device', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (d: Device) => {
    if (
      !window.confirm(
        `Permanently delete device "${d.label || d.id}" and its session database?`,
      )
    ) {
      return;
    }
    setBusyId(d.id);
    try {
      await api.deleteDevice(d.id);
      notify('success', 'Device deleted');
      onRefresh();
    } catch (err) {
      notify('error', 'Failed to delete device', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  const handleRequestPairCode = async (id: string) => {
    const phone = (pairPhoneDrafts[id] ?? '').trim();
    if (!phone) {
      notify('error', 'Phone number is empty', 'Enter target WhatsApp phone number (with country code, e.g. 15550101234).');
      return;
    }
    setPairBusyId(id);
    setOpenPairingMap((prev) => ({ ...prev, [id]: true }));
    try {
      const res = await api.pairCodeDevice(id, { phone_number: phone });
      if (res.pairing) onPairingSnapshot(res.pairing);
      notify('success', `Pairing code: ${res.pairing_code}`, 'Enter in WhatsApp Mobile -> Linked Devices.');
    } catch (err) {
      notify('error', 'Failed to request pairing code', err instanceof Error ? err.message : undefined);
    } finally {
      setPairBusyId(null);
    }
  };

  const copyPairCode = async (code: string) => {
    try {
      await navigator.clipboard?.writeText(code);
      notify('success', 'Pairing code copied', code);
    } catch {
      notify('info', 'Copy pairing code manually', code);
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
      notify('error', 'Device update failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="form-stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">WhatsApp Devices &amp; Webhooks</h1>
          <p className="page-subtitle">
            Manage standalone multi-device WhatsApp accounts, scan QR / Pairing Codes, and configure inbound Webhooks &amp; scoped API Keys per number.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setShowAddForm((v) => !v)}
          >
            {showAddForm ? 'Close Form' : '+ Add WA Device'}
          </button>
          <button
            type="button"
            className="btn"
            disabled={syncing}
            onClick={handleSync}
          >
            {syncing ? 'Refreshing...' : 'Refresh Status'}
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
            <strong style={{ fontSize: '0.95rem' }}>Add New WhatsApp Account Slot</strong>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="new-dev-label">Device Label / Name</label>
                <input
                  id="new-dev-label"
                  type="text"
                  placeholder="e.g. Primary WA / Support 1"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="new-dev-id">Device ID (optional)</label>
                <span className="hint">Letters, digits, &lsquo;-&rsquo; or &lsquo;_&rsquo; (blank = auto-generated)</span>
                <input
                  id="new-dev-id"
                  type="text"
                  className="mono"
                  placeholder="e.g. wa-primary"
                  value={newId}
                  onChange={(e) => setNewId(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="new-dev-phone">Phone Number for Pairing Code (optional)</label>
                <span className="hint">Fill in to immediately request an 8-digit pairing code</span>
                <input
                  id="new-dev-phone"
                  type="text"
                  placeholder="e.g. 15550101234"
                  value={newPairPhone}
                  onChange={(e) => setNewPairPhone(e.target.value)}
                />
              </div>
            </div>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <button type="submit" className="btn btn-primary" disabled={creating}>
                {creating ? 'Starting Session...' : 'Create & Start Pairing'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setShowAddForm(false)}
              >
                Cancel
              </button>
            </div>
          </form>
        ) : null}

        {devices.length === 0 ? (
          <div style={{ color: 'var(--text-muted)', paddingBlock: '1rem' }}>
            No WhatsApp accounts added yet. Click <strong>+ Add WA Device</strong> above, then scan the QR code or enter the 8-digit pairing code in your WhatsApp app.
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
                        ? 'Disabled'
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
                      Webhook: {d.webhook_enabled ? 'Enabled' : 'Off'}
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
                          Scoped API Keys: {scopedCount > 0 ? `${scopedCount} active` : 'None'}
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
                          Link WhatsApp ({snap ? statusLabel(snap.status) : 'Preparing'})
                        </strong>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            setOpenPairingMap((prev) => ({ ...prev, [d.id]: false }))
                          }
                        >
                          Hide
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
                            Open WhatsApp on your phone &rarr; Linked Devices &rarr; Link a device, then scan this QR code.
                          </span>
                        </div>
                      ) : snap?.status === 'connecting' ? (
                        <p className="hint" style={{ margin: 0 }}>
                          Connecting to WhatsApp servers and generating QR code...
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
                              8-Character Pairing Code:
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
                            Copy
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
                          Or link using phone number (no QR scan)
                        </label>
                        <div style={{ display: 'flex', gap: '0.45rem' }}>
                          <input
                            id={`pair-phone-${d.id}`}
                            type="text"
                            placeholder="15550101234"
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
                            {pairBusyId === d.id ? 'Requesting...' : 'Request Code'}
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
                      <span>Today&apos;s Quota</span>
                      <strong>
                        {d.sent_today} / {effectiveLimit > 0 ? effectiveLimit : 'Unlimited'}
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
                      Current batch: {d.batch_sent_count} / {settings?.batch_size ?? 20} · Last sent:{' '}
                      {formatTimestamp(d.last_sent_at)}
                    </div>
                  </div>

                  {hasCooldown ? (
                    <div className="status-pill warn" style={{ marginBottom: '0.6rem' }}>
                      Cooldown until {formatTimestamp(d.cooldown_until)}
                    </div>
                  ) : null}
                  {hasTimelock ? (
                    <div className="status-pill danger" style={{ marginBottom: '0.6rem' }}>
                      Timelock until {formatTimestamp(d.timelock_until)}
                    </div>
                  ) : null}
                  {d.last_error ? (
                    <div style={{ fontSize: '0.8rem', color: 'var(--danger)', marginBottom: '0.6rem' }}>
                      Last error ({d.consecutive_errors}x): {d.last_error}
                    </div>
                  ) : null}

                  <div className="field" style={{ marginBottom: '0.75rem' }}>
                    <label htmlFor={`cap-${d.id}`}>
                      Daily Limit Override (blank = use global)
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
                            'Device quota updated',
                          );
                        }}
                      >
                        Save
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
                        {snap?.qr_svg ? 'Reload QR' : 'Connect / QR'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={isBusy}
                        onClick={() => void handleDisconnect(d.id)}
                      >
                        Disconnect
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
                          d.enabled ? 'Device disabled' : 'Device enabled',
                        )
                      }
                    >
                      {d.enabled ? 'Disable' : 'Enable'}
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
                            'Cooldown cleared',
                          )
                        }
                      >
                        End Cooldown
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
                            'Timelock & error counter reset',
                          )
                        }
                      >
                        Reset Timelock/Errors
                      </button>
                    ) : null}

                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      disabled={isBusy}
                      onClick={() => void handleDelete(d)}
                    >
                      Delete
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
