import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { useServerTable } from '../hooks/useServerTable';
import type { ApiKeyItem, CreatedApiKeyResponse, Device } from '../types';
import { formatTimestamp } from '../utils';
import { ConfirmDialog } from './ConfirmDialog';
import { DataTable, type DataTableColumn } from './DataTable';

interface ApiKeysPanelProps {
  devices: Device[];
  refreshTick: number;
  onRefresh: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

const ROLE_TABS = [
  { key: 'all', label: 'All Scopes' },
  { key: 'scoped', label: 'Scoped' },
  { key: 'master', label: 'Full Access' },
];

export function ApiKeysPanel({
  devices,
  refreshTick,
  onRefresh,
  notify,
}: ApiKeysPanelProps) {
  const captionId = useId();
  const createDialogRef = useRef<HTMLDialogElement>(null);
  const createTitleId = useId();
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [name, setName] = useState('');
  const [role, setRole] = useState<'master' | 'scoped'>('scoped');
  const [selectedDevices, setSelectedDevices] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);

  const [revealedKey, setRevealedKey] = useState<CreatedApiKeyResponse | null>(null);

  const [roleFilter, setRoleFilter] = useState('all');
  const [enabledFilter, setEnabledFilter] = useState<'all' | 'true' | 'false'>('all');

  const editDialogRef = useRef<HTMLDialogElement>(null);
  const editTitleId = useId();
  const [editingKey, setEditingKey] = useState<ApiKeyItem | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState<'master' | 'scoped'>('scoped');
  const [editDevices, setEditDevices] = useState<string[]>([]);
  const [savingEdit, setSavingEdit] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<ApiKeyItem | null>(null);

  const filters = useMemo(
    () => ({ role: roleFilter, enabled: enabledFilter }),
    [roleFilter, enabledFilter],
  );

  const table = useServerTable<ApiKeyItem, typeof filters>({
    initialLimit: 25,
    initialSortBy: 'created_at',
    initialSortDir: 'desc',
    filters,
    refreshTick,
    fetcher: ({ limit, offset, search, sort_by, sort_dir, filters: f }) =>
      api.listApiKeysPage({
        role: f.role,
        enabled: f.enabled,
        search,
        sort_by,
        sort_dir,
        limit,
        offset,
      }),
  });

  useEffect(() => {
    const dialog = createDialogRef.current;
    if (!dialog) return;
    if (createModalOpen && !dialog.open) {
      dialog.showModal();
    } else if (!createModalOpen && dialog.open) {
      dialog.close();
    }
  }, [createModalOpen]);

  useEffect(() => {
    const dialog = createDialogRef.current;
    if (!dialog) return;
    const onClose = () => {
      dialog.returnValue = '';
      setCreateModalOpen(false);
    };
    dialog.addEventListener('close', onClose);
    return () => dialog.removeEventListener('close', onClose);
  }, []);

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
    const dialog = createDialogRef.current;
    if (!dialog) return;
    if (createModalOpen && !dialog.open) {
      dialog.showModal();
    } else if (!createModalOpen && dialog.open) {
      dialog.close();
    }
  }, [createModalOpen]);

  useEffect(() => {
    const dialog = createDialogRef.current;
    if (!dialog) return;
    const onClose = () => {
      dialog.returnValue = '';
      setCreateModalOpen(false);
    };
    dialog.addEventListener('close', onClose);
    return () => dialog.removeEventListener('close', onClose);
  }, []);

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
      notify('success', 'API Key copied');
    } catch {
      notify('info', 'Copy token manually');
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
      createDialogRef.current?.close();
      notify('success', 'API Key created', 'Save the token shown above.');
      table.refresh();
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
      table.refresh();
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
      notify('success', !item.enabled ? 'API Key enabled' : 'API Key disabled', item.name);
      table.refresh();
      onRefresh();
    } catch (err) {
      notify('error', 'Failed to update API Key status', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  const executeDelete = async (item: ApiKeyItem) => {
    setBusyId(item.id);
    try {
      await api.deleteApiKey(item.id);
      if (revealedKey?.key.id === item.id) {
        setRevealedKey(null);
      }
      notify('success', 'API Key deleted', item.name);
      table.refresh();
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

  const columns: Array<DataTableColumn<ApiKeyItem>> = [
    {
      key: 'name',
      label: 'Name & Prefix',
      sortable: true,
      isRowHeader: true,
      render: (k) => (
        <>
          <strong style={{ display: 'block' }}>{k.name}</strong>
          <code className="mono hint">{k.key_prefix}</code>
        </>
      ),
    },
    {
      key: 'role',
      label: 'Scope',
      sortable: true,
      render: (k) =>
        k.role === 'master' ? (
          <span className="status-pill coral">Full Access</span>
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
        ),
    },
    {
      key: 'enabled',
      label: 'Status',
      width: '115px',
      sortable: true,
      render: (k) => (
        <span className={`status-pill ${k.enabled ? 'ok' : 'danger'}`}>
          <span className="dot" aria-hidden="true" />
          {k.enabled ? 'Active' : 'Disabled'}
        </span>
      ),
    },
    {
      key: 'last_used_at',
      label: 'Last Used',
      width: '165px',
      sortable: true,
      render: (k) => (
        <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
          {k.last_used_at ? formatTimestamp(k.last_used_at) : 'Never'}
        </span>
      ),
    },
    {
      key: 'actions',
      label: 'Actions',
      width: '215px',
      render: (k) => {
        const busy = busyId === k.id;
        return (
          <div className="row-actions">
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => openEditModal(k)}
            >
              Edit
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
              onClick={() => setConfirmDeleteKey(k)}
            >
              Delete
            </button>
          </div>
        );
      },
    },
  ];

  return (
    <div className="form-stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">API Keys</h1>
          <p className="page-subtitle">
            Manage REST API tokens for external apps.
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <span className="status-pill coral">{table.total} Keys</span>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setCreateModalOpen(true)}
          >
            + Create API Key
          </button>
        </div>
      </div>

      {revealedKey ? (
        <section className="secret-reveal-banner" role="region" aria-label="New API Key Token">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <div>
              <strong style={{ display: 'block', fontSize: '0.96rem' }}>
                New API Key Ready: {revealedKey.key.name}
              </strong>
              <span className="hint">
                Copy this token now — it is shown only once.
              </span>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setRevealedKey(null)}
            >
              Done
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

      <section className="card form-stack">
        <div className="card-header">
          <div>
            <h2 id={captionId} className="card-title">
              API Keys ({table.total})
            </h2>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => table.refresh()}>
            Refresh
          </button>
        </div>

        <DataTable
          ariaLabel="API keys"
          labelledBy={captionId}
          columns={columns}
          rows={table.items}
          getRowKey={(k) => k.id}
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
          searchPlaceholder="Search key name or prefix..."
          onSearchChange={table.setSearch}
          emptyText="No API Keys found."
          filters={
            <>
              <div className="filter-pills" role="group" aria-label="Filter scope">
                {ROLE_TABS.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    className={`btn btn-sm ${roleFilter === t.key ? 'btn-primary' : ''}`}
                    aria-pressed={roleFilter === t.key}
                    onClick={() => setRoleFilter(t.key)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              <label htmlFor="ak-status-filter" className="visually-hidden">
                Filter by status
              </label>
              <select
                id="ak-status-filter"
                className="datatable-select"
                value={enabledFilter}
                onChange={(e) => setEnabledFilter(e.target.value as 'all' | 'true' | 'false')}
              >
                <option value="all">All Statuses</option>
                <option value="true">Active</option>
                <option value="false">Disabled</option>
              </select>
            </>
          }
        />
      </section>

      <dialog
        ref={createDialogRef}
        aria-labelledby={createTitleId}
        {...({ closedby: 'closerequest' } as Record<string, string>)}
      >
        <div className="dialog-header">
          <h1 id={createTitleId}>Create API Key</h1>
          <button
            type="button"
            className="btn btn-sm"
            aria-label="Close dialog"
            onClick={() => createDialogRef.current?.close()}
          >
            Close
          </button>
        </div>
        <form onSubmit={handleCreate}>
          <div className="dialog-body form-stack">
            <div className="field">
              <label htmlFor="ak-name">Name</label>
              <input
                id="ak-name"
                type="text"
                required
                autoFocus
                maxLength={80}
                placeholder="e.g. Storefront Backend"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <fieldset className="form-stack">
              <legend>Scope</legend>
              <div className="preset-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))' }}>
                <button
                  type="button"
                  className={`preset-btn ${role === 'scoped' ? 'selected' : ''}`}
                  onClick={() => setRole('scoped')}
                >
                  <strong style={{ fontSize: '0.88rem' }}>Scoped (Recommended)</strong>
                  <span className="hint">Selected devices only</span>
                </button>
                <button
                  type="button"
                  className={`preset-btn ${role === 'master' ? 'selected' : ''}`}
                  onClick={() => setRole('master')}
                >
                  <strong style={{ fontSize: '0.88rem' }}>Full Access</strong>
                  <span className="hint">All devices and gateway endpoints</span>
                </button>
              </div>
            </fieldset>

            {role === 'scoped' ? (
              <fieldset className="form-stack">
                <legend>Allowed Devices</legend>
                {devices.length === 0 ? (
                  <p className="hint" style={{ margin: 0 }}>
                    No devices available. Add a device first or choose Full Access.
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
          </div>
          <div className="dialog-footer">
            <button
              type="button"
              className="btn"
              onClick={() => createDialogRef.current?.close()}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={creating}>
              {creating ? 'Generating...' : 'Generate API Key'}
            </button>
          </div>
        </form>
      </dialog>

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

      <ConfirmDialog
        open={confirmDeleteKey !== null}
        title={`Delete API Key "${confirmDeleteKey?.name ?? ''}"?`}
        description="Any application using this key will immediately stop authenticating."
        confirmLabel="Delete Key"
        onConfirm={() => {
          const target = confirmDeleteKey;
          setConfirmDeleteKey(null);
          if (target) void executeDelete(target);
        }}
        onCancel={() => setConfirmDeleteKey(null)}
      />
    </div>
  );
}
