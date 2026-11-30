import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../api';
import type { ApiKeyItem, CreatedApiKeyResponse, Device } from '../types';
import { formatTimestamp } from '../utils';

interface ApiKeysPanelProps {
  apiKeys: ApiKeyItem[];
  devices: Device[];
  initialRevealedKey?: CreatedApiKeyResponse | null;
  onDismissInitialRevealed?: () => void;
  onRefresh: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

export function ApiKeysPanel({
  apiKeys,
  devices,
  initialRevealedKey,
  onDismissInitialRevealed,
  onRefresh,
  notify,
}: ApiKeysPanelProps) {
  const [name, setName] = useState('');
  const [role, setRole] = useState<'master' | 'scoped'>('scoped');
  const [selectedDevices, setSelectedDevices] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);

  const [revealedKey, setRevealedKey] = useState<CreatedApiKeyResponse | null>(
    initialRevealedKey ?? null,
  );

  // Edit dialog state
  const editDialogRef = useRef<HTMLDialogElement>(null);
  const editTitleId = useId();
  const [editingKey, setEditingKey] = useState<ApiKeyItem | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState<'master' | 'scoped'>('scoped');
  const [editDevices, setEditDevices] = useState<string[]>([]);
  const [savingEdit, setSavingEdit] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (initialRevealedKey) {
      setRevealedKey(initialRevealedKey);
    }
  }, [initialRevealedKey]);

  useEffect(() => {
    const dialog = editDialogRef.current;
    if (!dialog) return;
    if (editingKey && !dialog.open) {
      dialog.showModal();
    } else if (!editingKey && dialog.open) {
      dialog.close();
    }
  }, [editingKey]);

  useEffect(() => {
    const dialog = editDialogRef.current;
    if (!dialog) return;
    const onClose = () => {
      dialog.returnValue = '';
      setEditingKey(null);
    };
    dialog.addEventListener('close', onClose);
    return () => dialog.removeEventListener('close', onClose);
  }, []);

  const toggleCreateDevice = (id: string) => {
    setSelectedDevices((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const toggleEditDevice = (id: string) => {
    setEditDevices((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const copyRawKey = async (raw: string) => {
    try {
      await navigator.clipboard?.writeText(raw);
      notify('success', 'API Key copied to clipboard');
    } catch {
      notify('info', 'Copy the token manually from the box above');
    }
  };

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!name.trim()) {
      notify('error', 'API Key name is required');
      return;
    }
    if (role === 'scoped' && selectedDevices.length === 0) {
      notify('error', 'Select at least 1 WhatsApp device for a scoped API Key');
      return;
    }

    setCreating(true);
    try {
      const res = await api.createApiKey({
        name: name.trim(),
        role,
        allowed_device_ids: role === 'master' ? [] : selectedDevices,
      });
      setRevealedKey(res);
      setName('');
      if (role === 'scoped') {
        setSelectedDevices([]);
      }
      notify('success', 'New API Key created', 'Save the full token below before leaving this page.');
      onRefresh();
    } catch (err) {
      notify('error', 'Failed to create API Key', err instanceof Error ? err.message : undefined);
    } finally {
      setCreating(false);
    }
  };

  const openEditModal = (item: ApiKeyItem) => {
    setEditingKey(item);
    setEditName(item.name);
    setEditRole(item.role === 'master' ? 'master' : 'scoped');
    setEditDevices(item.allowed_device_ids);
  };

  const handleSaveEdit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editingKey) return;
    if (!editName.trim()) {
      notify('error', 'API Key name cannot be empty');
      return;
    }
    if (editRole === 'scoped' && editDevices.length === 0) {
      notify('error', 'Select at least 1 WhatsApp device');
      return;
    }

    setSavingEdit(true);
    try {
      await api.updateApiKey(editingKey.id, {
        name: editName.trim(),
        role: editRole,
        allowed_device_ids: editRole === 'master' ? [] : editDevices,
      });
      notify('success', 'API Key updated');
      editDialogRef.current?.close();
      onRefresh();
    } catch (err) {
      notify('error', 'Failed to update API Key', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleEnabled = async (item: ApiKeyItem) => {
    setBusyId(item.id);
    try {
      await api.updateApiKey(item.id, { enabled: !item.enabled });
      notify(
        'success',
        !item.enabled ? 'API Key enabled' : 'API Key disabled',
        item.name,
      );
      onRefresh();
    } catch (err) {
      notify('error', 'Failed to update API Key status', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: ApiKeyItem) => {
    if (!window.confirm(`Permanently delete API Key "${item.name}"? Any system using it will immediately receive 401 Unauthorized.`)) {
      return;
    }
    setBusyId(item.id);
    try {
      await api.deleteApiKey(item.id);
      if (revealedKey?.key.id === item.id) {
        setRevealedKey(null);
      }
      notify('success', 'API Key deleted', item.name);
      onRefresh();
    } catch (err) {
      notify('error', 'Failed to delete API Key', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  const deviceLabel = (id: string) => {
    const dev = devices.find((d) => d.id === id);
    if (!dev) return id;
    return dev.label || dev.phone_number || dev.id;
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:16969';

  return (
    <div className="form-stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">REST API Integration Keys</h1>
          <p className="page-subtitle">
            Create and manage multiple API Keys for your Laravel, Node.js, ERP, or bot backends.{' '}
            <strong>API Keys are for REST API access only</strong> — never for signing into the Web Dashboard.
          </p>
        </div>
        <span className="status-pill coral">{apiKeys.filter((k) => k.enabled).length} Active</span>
      </div>

      {revealedKey ? (
        <section className="secret-reveal-banner" role="region" aria-label="New API Key Token">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <div>
              <strong style={{ display: 'block', fontSize: '0.96rem' }}>
                New API Key Ready: {revealedKey.key.name}
              </strong>
              <span className="hint">
                Save the token below now. For security, only its SHA-256 hash is stored and the full token is{' '}
                <strong>shown only once</strong>.
              </span>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setRevealedKey(null);
                onDismissInitialRevealed?.();
              }}
            >
              I Have Saved It
            </button>
          </div>
          <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <code
              className="mono"
              style={{
                flex: 1,
                minInlineSize: '240px',
                padding: '0.6rem 0.85rem',
                borderRadius: '10px',
                border: '1px solid var(--border-strong)',
                background: 'var(--surface)',
                fontSize: '0.88rem',
                wordBreak: 'break-all',
              }}
            >
              {revealedKey.raw_key}
            </code>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void copyRawKey(revealedKey.raw_key)}
            >
              Copy API Key
            </button>
          </div>
          <pre className="code-block" style={{ margin: 0 }}>{`curl -X POST ${origin}/api/messages \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: ${revealedKey.raw_key}" \\
  -d '{"phone": "15550101234", "message": "Test from ${revealedKey.key.name}"}'`}</pre>
        </section>
      ) : null}

      <div className="two-col-grid">
        <section className="card form-stack">
          <div>
            <h2 className="card-title">+ Create New API Key</h2>
            <p className="card-subtitle">
              Each application can use its own key so access can be audited or revoked anytime.
            </p>
          </div>

          <form className="form-stack" onSubmit={handleCreate}>
            <div className="field">
              <label htmlFor="ak-name">Application Name / Description</label>
              <input
                id="ak-name"
                type="text"
                required
                maxLength={80}
                placeholder="e.g., Storefront Backend, Support CRM, Billing Bot"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <fieldset className="form-stack">
              <legend>Access Scope</legend>
              <div className="preset-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
                <button
                  type="button"
                  className={`preset-btn ${role === 'scoped' ? 'selected' : ''}`}
                  onClick={() => setRole('scoped')}
                >
                  <strong style={{ fontSize: '0.88rem' }}>Scoped per WA Device (Recommended)</strong>
                  <span className="hint">
                    Restricted to sending and viewing queue stats for 1 or more selected WhatsApp accounts only.
                  </span>
                </button>
                <button
                  type="button"
                  className={`preset-btn ${role === 'master' ? 'selected' : ''}`}
                  onClick={() => setRole('master')}
                >
                  <strong style={{ fontSize: '0.88rem' }}>Full API (Master)</strong>
                  <span className="hint">
                    Accesses all WhatsApp accounts, campaigns, pairing, stats, and API gateway settings.
                  </span>
                </button>
              </div>
            </fieldset>

            {role === 'scoped' ? (
              <fieldset className="form-stack">
                <legend>Select Permitted WhatsApp Accounts</legend>
                {devices.length === 0 ? (
                  <p className="hint" style={{ margin: 0 }}>
                    No WhatsApp devices yet. Add at least 1 account in <strong>WA Devices</strong> first.
                  </p>
                ) : (
                  <div className="device-check-grid">
                    {devices.map((d) => (
                      <label key={d.id} className="device-check-tile">
                        <input
                          type="checkbox"
                          checked={selectedDevices.includes(d.id)}
                          onChange={() => toggleCreateDevice(d.id)}
                        />
                        <span>
                          <strong style={{ display: 'block', fontSize: '0.84rem' }}>
                            {d.label || d.id}
                          </strong>
                          <span className="hint mono">{d.phone_number || d.id}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </fieldset>
            ) : null}

            <button
              type="submit"
              className="btn btn-primary"
              disabled={creating || (role === 'scoped' && devices.length === 0)}
            >
              {creating ? 'Generating Token...' : 'Generate API Key'}
            </button>
          </form>
        </section>

        <section className="card form-stack">
          <div>
            <h2 className="card-title">Dashboard vs. REST API Security Separation</h2>
            <p className="card-subtitle">
              Prevents full admin compromise if an external application integration key is ever leaked.
            </p>
          </div>
          <div className="form-stack" style={{ gap: '0.65rem' }}>
            <div style={{ padding: '0.75rem 0.9rem', borderRadius: '12px', background: 'var(--surface-alt)', border: '1px solid var(--border)' }}>
              <strong style={{ fontSize: '0.88rem', display: 'block', marginBottom: '0.2rem' }}>
                1. Web Dashboard Login (Password + HttpOnly Cookie)
              </strong>
              <span className="hint">
                Configured during First Setup and changeable anytime in <strong>Settings</strong>. Only dashboard admins can manage API keys or change the admin password.
              </span>
            </div>
            <div style={{ padding: '0.75rem 0.9rem', borderRadius: '12px', background: 'var(--surface-alt)', border: '1px solid var(--border)' }}>
              <strong style={{ fontSize: '0.88rem', display: 'block', marginBottom: '0.2rem' }}>
                2. External API Keys (Multi-Key · SHA-256 Hashed)
              </strong>
              <span className="hint">
                Sent via <code>X-API-Key</code> or <code>Authorization: Bearer</code> headers on HTTP requests. API Key tokens are automatically rejected on the dashboard login form.
              </span>
            </div>
          </div>
        </section>
      </div>

      <section className="card form-stack">
        <div className="card-header">
          <div>
            <h2 className="card-title">API Keys ({apiKeys.length})</h2>
            <p className="card-subtitle">
              Manage device permissions, temporarily disable keys, or revoke unused tokens.
            </p>
          </div>
        </div>

        {apiKeys.length === 0 ? (
          <div className="empty-state">
            No API Keys yet. Use the form above to create your first API Key.
          </div>
        ) : (
          <div className="table-wrapper">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Name &amp; Prefix</th>
                  <th scope="col">Scope</th>
                  <th scope="col">Status</th>
                  <th scope="col">Last Used</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {apiKeys.map((k) => {
                  const busy = busyId === k.id;
                  return (
                    <tr key={k.id}>
                      <td>
                        <strong style={{ display: 'block' }}>{k.name}</strong>
                        <code className="mono hint">{k.key_prefix}</code>
                      </td>
                      <td>
                        {k.role === 'master' ? (
                          <span className="status-pill coral">Full API (All Accounts)</span>
                        ) : (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
                            {k.allowed_device_ids.length === 0 ? (
                              <span className="status-pill warn">No devices</span>
                            ) : (
                              k.allowed_device_ids.map((id) => (
                                <span key={id} className="status-pill neutral">
                                  {deviceLabel(id)}
                                </span>
                              ))
                            )}
                          </div>
                        )}
                      </td>
                      <td>
                        <span className={`status-pill ${k.enabled ? 'ok' : 'danger'}`}>
                          <span className="dot" aria-hidden="true" />
                          {k.enabled ? 'Active' : 'Disabled'}
                        </span>
                      </td>
                      <td>
                        {k.last_used_at ? formatTimestamp(k.last_used_at) : 'Never used'}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busy}
                            onClick={() => openEditModal(k)}
                          >
                            Edit Scope
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={busy}
                            onClick={() => void handleToggleEnabled(k)}
                          >
                            {k.enabled ? 'Disable' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            disabled={busy}
                            onClick={() => void handleDelete(k)}
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <dialog
        ref={editDialogRef}
        aria-labelledby={editTitleId}
        {...({ closedby: 'closerequest' } as Record<string, string>)}
      >
        <div className="dialog-header">
          <h1 id={editTitleId}>Edit API Key</h1>
          <button type="button" className="btn btn-sm" onClick={() => editDialogRef.current?.close()}>
            Close
          </button>
        </div>
        {editingKey ? (
          <form onSubmit={handleSaveEdit}>
            <div className="dialog-body form-stack">
              <div className="field">
                <label htmlFor="edit-ak-name">API Key Name</label>
                <input
                  id="edit-ak-name"
                  type="text"
                  required
                  maxLength={80}
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="edit-ak-role">Access Role</label>
                <select
                  id="edit-ak-role"
                  value={editRole}
                  onChange={(e) => setEditRole(e.target.value as 'master' | 'scoped')}
                >
                  <option value="scoped">Scoped per WA Device</option>
                  <option value="master">Full API (All Devices)</option>
                </select>
              </div>

              {editRole === 'scoped' ? (
                <fieldset className="form-stack">
                  <legend>Permitted WhatsApp Accounts</legend>
                  <div className="device-check-grid">
                    {devices.map((d) => (
                      <label key={d.id} className="device-check-tile">
                        <input
                          type="checkbox"
                          checked={editDevices.includes(d.id)}
                          onChange={() => toggleEditDevice(d.id)}
                        />
                        <span>
                          <strong style={{ display: 'block', fontSize: '0.84rem' }}>
                            {d.label || d.id}
                          </strong>
                          <span className="hint mono">{d.phone_number || d.id}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              ) : null}
            </div>
            <div className="dialog-footer">
              <button
                type="button"
                className="btn"
                onClick={() => editDialogRef.current?.close()}
              >
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={savingEdit}>
                {savingEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        ) : null}
      </dialog>
    </div>
  );
}
