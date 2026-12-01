import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../api';
import type { ApiKeyItem, Device, PairingSnapshot, SettingsPublic } from '../types';
import { formatTimestamp, statusLabel } from '../utils';
import { ConfirmDialog } from './ConfirmDialog';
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

interface DeviceMenuProps {
  device: Device;
  isConnected: boolean;
  isBusy: boolean;
  hasQr: boolean;
  hasCooldown: boolean;
  hasTimelock: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  onOpenIntegration: () => void;
  onEditLimit: () => void;
  onToggleEnabled: () => void;
  onClearCooldown: () => void;
  onResetErrors: () => void;
  onLogout: () => void;
  onDelete: () => void;
}

function DeviceActionMenu({
  device,
  isConnected,
  isBusy,
  hasQr,
  hasCooldown,
  hasTimelock,
  onConnect,
  onDisconnect,
  onOpenIntegration,
  onEditLimit,
  onToggleEnabled,
  onClearCooldown,
  onResetErrors,
  onLogout,
  onDelete,
}: DeviceMenuProps) {
  const menuId = useId();
  const menuRef = useRef<HTMLDivElement>(null);

  const run = (fn: () => void) => {
    if (typeof menuRef.current?.hidePopover === 'function') {
      try {
        menuRef.current.hidePopover();
      } catch {
        // ignore
      }
    }
    fn();
  };

  return (
    <>
      <button
        type="button"
        className="btn-dots"
        aria-label={`Actions for ${device.label || device.id}`}
        disabled={isBusy}
        {...({ popovertarget: menuId } as Record<string, string>)}
      >
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <circle cx="12" cy="5" r="2" />
          <circle cx="12" cy="12" r="2" />
          <circle cx="12" cy="19" r="2" />
        </svg>
      </button>

      <div
        ref={menuRef}
        id={menuId}
        className="device-action-menu"
        {...({ popover: 'auto' } as Record<string, string>)}
      >
        {!isConnected ? (
          <button type="button" className="menu-item" onClick={() => run(onConnect)}>
            {hasQr ? 'Reload QR' : 'Connect / QR'}
          </button>
        ) : (
          <button type="button" className="menu-item" onClick={() => run(onDisconnect)}>
            Disconnect
          </button>
        )}

        <button type="button" className="menu-item" onClick={() => run(onOpenIntegration)}>
          API &amp; Webhook
        </button>

        <button type="button" className="menu-item" onClick={() => run(onEditLimit)}>
          Daily Limit
        </button>

        {hasCooldown ? (
          <button type="button" className="menu-item" onClick={() => run(onClearCooldown)}>
            End Cooldown
          </button>
        ) : null}

        {hasTimelock || device.consecutive_errors > 0 ? (
          <button type="button" className="menu-item" onClick={() => run(onResetErrors)}>
            Reset Timelock / Errors
          </button>
        ) : null}

        <button
          type="button"
          className={`menu-item ${device.enabled ? 'warn' : ''}`}
          onClick={() => run(onToggleEnabled)}
        >
          {device.enabled ? 'Disable' : 'Enable'}
        </button>

        <hr className="menu-sep" />

        {isConnected || device.gowa_state === 'connecting' || device.gowa_state === 'pairing' ? (
          <button type="button" className="menu-item warn" onClick={() => run(onLogout)}>
            Logout WA
          </button>
        ) : null}

        <button type="button" className="menu-item danger" onClick={() => run(onDelete)}>
          Delete
        </button>
      </div>
    </>
  );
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
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [creating, setCreating] = useState(false);
  const addDialogRef = useRef<HTMLDialogElement>(null);
  const addTitleId = useId();

  const [limitDevice, setLimitDevice] = useState<Device | null>(null);
  const [limitValue, setLimitValue] = useState('');
  const [savingLimit, setSavingLimit] = useState(false);
  const limitDialogRef = useRef<HTMLDialogElement>(null);
  const limitTitleId = useId();
  const [confirmAction, setConfirmAction] = useState<{
    type: 'logout' | 'delete';
    device: Device;
  } | null>(null);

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

  useEffect(() => {
    const dialog = addDialogRef.current;
    if (!dialog) return;
    if (addModalOpen && !dialog.open) {
      dialog.showModal();
    } else if (!addModalOpen && dialog.open) {
      dialog.close();
    }
  }, [addModalOpen]);

  useEffect(() => {
    const dialog = addDialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      dialog.returnValue = '';
      setAddModalOpen(false);
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, []);

  useEffect(() => {
    const dialog = limitDialogRef.current;
    if (!dialog) return;
    if (limitDevice && !dialog.open) {
      dialog.showModal();
    } else if (!limitDevice && dialog.open) {
      dialog.close();
    }
  }, [limitDevice]);

  useEffect(() => {
    const dialog = limitDialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      dialog.returnValue = '';
      setLimitDevice(null);
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, []);

  const openLimitModal = (d: Device) => {
    setLimitValue(d.daily_limit_override != null ? String(d.daily_limit_override) : '');
    setLimitDevice(d);
  };

  const handleSaveLimit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!limitDevice) return;
    const parsed = limitValue.trim() === '' ? null : Number(limitValue);
    setSavingLimit(true);
    try {
      await api.updateDevice(limitDevice.id, { daily_limit_override: parsed });
      notify('success', 'Device quota updated');
      limitDialogRef.current?.close();
      onRefresh();
    } catch (err) {
      notify('error', 'Device update failed', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingLimit(false);
    }
  };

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
        label: newLabel.trim() || undefined,
        auto_connect: true,
      });
      setOpenPairingMap((prev) => ({ ...prev, [created.id]: true }));
      const snap = await api.getDevicePairing(created.id).catch(() => null);
      if (snap) onPairingSnapshot(snap);
      setNewLabel('');
      addDialogRef.current?.close();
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

  const executeLogout = async (d: Device) => {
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

  const executeDelete = async (d: Device) => {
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

  const handleConfirmAction = () => {
    const pending = confirmAction;
    setConfirmAction(null);
    if (!pending) return;
    if (pending.type === 'logout') {
      void executeLogout(pending.device);
    } else {
      void executeDelete(pending.device);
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
          <h1 className="page-title">Devices</h1>
          <p className="page-subtitle">
            Manage WhatsApp accounts, QR pairing, and webhooks.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setAddModalOpen(true)}
          >
            + Add Device
          </button>
          <button
            type="button"
            className="btn"
            disabled={syncing}
            onClick={handleSync}
          >
            {syncing ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      <section className="card form-stack">
        {devices.length === 0 ? (
          <div className="empty-visual">
            <img
              src="/illu-devices.webp"
              alt=""
              width={480}
              height={480}
              decoding="async"
              className="illu-empty-img"
            />
            <p style={{ margin: 0 }}>
              No devices added yet. Click <strong>+ Add Device</strong> to link a WhatsApp account.
            </p>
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
              const hasCooldown = Boolean(
                d.cooldown_until && new Date(d.cooldown_until).getTime() > Date.now(),
              );
              const hasTimelock = Boolean(
                d.timelock_until && new Date(d.timelock_until).getTime() > Date.now(),
              );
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
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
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
                      <DeviceActionMenu
                        device={d}
                        isConnected={isConnected}
                        isBusy={isBusy}
                        hasQr={Boolean(snap?.qr_svg)}
                        hasCooldown={hasCooldown}
                        hasTimelock={hasTimelock}
                        onConnect={() => void handleConnect(d.id)}
                        onDisconnect={() => void handleDisconnect(d.id)}
                        onOpenIntegration={() => setIntegrationDevice(d)}
                        onEditLimit={() => openLimitModal(d)}
                        onToggleEnabled={() =>
                          void patchDevice(
                            d.id,
                            { enabled: !d.enabled },
                            d.enabled ? 'Device disabled' : 'Device enabled',
                          )
                        }
                        onClearCooldown={() =>
                          void patchDevice(d.id, { clear_cooldown: true }, 'Cooldown cleared')
                        }
                        onResetErrors={() =>
                          void patchDevice(
                            d.id,
                            { clear_timelock: true, reset_errors: true },
                            'Timelock & error counter reset',
                          )
                        }
                        onLogout={() => setConfirmAction({ type: 'logout', device: d })}
                        onDelete={() => setConfirmAction({ type: 'delete', device: d })}
                      />
                    </div>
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
                    <div style={{ fontSize: '0.8rem', color: 'var(--danger)', marginBottom: '0.2rem' }}>
                      Last error ({d.consecutive_errors}x): {d.last_error}
                    </div>
                  ) : null}

                  {!isConnected && !showPairingBox ? (
                    <div style={{ marginTop: '0.65rem' }}>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        disabled={isBusy}
                        onClick={() => void handleConnect(d.id)}
                      >
                        {snap?.qr_svg ? 'Reload QR' : 'Connect / QR'}
                      </button>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <dialog
        ref={addDialogRef}
        aria-labelledby={addTitleId}
        {...({ closedby: 'closerequest' } as Record<string, string>)}
      >
        <div className="dialog-header">
          <h1 id={addTitleId}>Add Device</h1>
          <button
            type="button"
            className="btn btn-sm"
            aria-label="Close dialog"
            onClick={() => addDialogRef.current?.close()}
          >
            Close
          </button>
        </div>

        <form onSubmit={handleCreate}>
          <div className="dialog-body form-stack">
            <div className="field">
              <label htmlFor="new-dev-label">Label</label>
              <input
                id="new-dev-label"
                type="text"
                autoFocus
                placeholder="e.g. Primary WA"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
              />
            </div>
          </div>

          <div className="dialog-footer">
            <button
              type="button"
              className="btn"
              onClick={() => addDialogRef.current?.close()}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={creating}>
              {creating ? 'Starting...' : 'Create & Pair'}
            </button>
          </div>
        </form>
      </dialog>

      <dialog
        ref={limitDialogRef}
        aria-labelledby={limitTitleId}
        {...({ closedby: 'closerequest' } as Record<string, string>)}
      >
        <div className="dialog-header">
          <h1 id={limitTitleId}>
            Daily Limit — {limitDevice ? limitDevice.label || limitDevice.id : ''}
          </h1>
          <button
            type="button"
            className="btn btn-sm"
            aria-label="Close dialog"
            onClick={() => limitDialogRef.current?.close()}
          >
            Close
          </button>
        </div>

        <form onSubmit={handleSaveLimit}>
          <div className="dialog-body form-stack">
            <div className="field">
              <label htmlFor="edit-dev-limit">Daily Limit Override</label>
              <span className="hint">
                Leave blank to use global limit ({settings?.daily_limit_per_device ?? 250}/day)
              </span>
              <input
                id="edit-dev-limit"
                type="number"
                min={0}
                autoFocus
                placeholder={String(settings?.daily_limit_per_device ?? 250)}
                value={limitValue}
                onChange={(e) => setLimitValue(e.target.value)}
              />
            </div>
          </div>

          <div className="dialog-footer">
            <button
              type="button"
              className="btn"
              onClick={() => limitDialogRef.current?.close()}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={savingLimit}>
              {savingLimit ? 'Saving...' : 'Save'}
            </button>
          </div>
        </form>
      </dialog>

      <ConfirmDialog
        open={confirmAction !== null}
        title={
          confirmAction?.type === 'logout'
            ? `Log out "${confirmAction.device.label || confirmAction.device.id}"?`
            : `Delete "${confirmAction?.device.label || confirmAction?.device.id || ''}"?`
        }
        description={
          confirmAction?.type === 'logout'
            ? 'You will need to scan QR or enter a pairing code again to reconnect this WhatsApp account.'
            : 'This permanently deletes the device and its WhatsApp session database.'
        }
        confirmLabel={confirmAction?.type === 'logout' ? 'Log Out' : 'Delete Device'}
        tone={confirmAction?.type === 'logout' ? 'warn' : 'danger'}
        onConfirm={handleConfirmAction}
        onCancel={() => setConfirmAction(null)}
      />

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
