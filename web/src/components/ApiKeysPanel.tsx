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
      notify('success', 'API Key disalin ke clipboard');
    } catch {
      notify('info', 'Salin manual token dari kotak di atas');
    }
  };

  const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!name.trim()) {
      notify('error', 'Nama API Key wajib diisi');
      return;
    }
    if (role === 'scoped' && selectedDevices.length === 0) {
      notify('error', 'Pilih minimal 1 akun WhatsApp untuk API Key terbatas');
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
      notify('success', 'API Key baru dibuat', 'Simpan token lengkap di bawah sebelum menutup halaman.');
      onRefresh();
    } catch (err) {
      notify('error', 'Gagal membuat API Key', err instanceof Error ? err.message : undefined);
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
      notify('error', 'Nama API Key tidak boleh kosong');
      return;
    }
    if (editRole === 'scoped' && editDevices.length === 0) {
      notify('error', 'Pilih minimal 1 perangkat WhatsApp');
      return;
    }

    setSavingEdit(true);
    try {
      await api.updateApiKey(editingKey.id, {
        name: editName.trim(),
        role: editRole,
        allowed_device_ids: editRole === 'master' ? [] : editDevices,
      });
      notify('success', 'API Key diperbarui');
      editDialogRef.current?.close();
      onRefresh();
    } catch (err) {
      notify('error', 'Gagal memperbarui API Key', err instanceof Error ? err.message : undefined);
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
        !item.enabled ? 'API Key diaktifkan' : 'API Key dinonaktifkan',
        item.name,
      );
      onRefresh();
    } catch (err) {
      notify('error', 'Gagal mengubah status API Key', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: ApiKeyItem) => {
    if (!window.confirm(`Hapus permanen API Key "${item.name}"? Sistem yang memakainya akan langsung mendapat error 401.`)) {
      return;
    }
    setBusyId(item.id);
    try {
      await api.deleteApiKey(item.id);
      if (revealedKey?.key.id === item.id) {
        setRevealedKey(null);
      }
      notify('success', 'API Key dihapus', item.name);
      onRefresh();
    } catch (err) {
      notify('error', 'Gagal menghapus API Key', err instanceof Error ? err.message : undefined);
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
          <h1 className="page-title">API Keys Integrasi REST API</h1>
          <p className="page-subtitle">
            Buat dan kelola banyak API Key untuk backend Laravel, Node.js, ERP, atau bot Anda.{' '}
            <strong>API Key hanya untuk akses REST API</strong> — bukan untuk login ke dashboard web.
          </p>
        </div>
        <span className="status-pill coral">{apiKeys.filter((k) => k.enabled).length} Aktif</span>
      </div>

      {revealedKey ? (
        <section className="secret-reveal-banner" role="region" aria-label="Token API Key Baru">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <div>
              <strong style={{ display: 'block', fontSize: '0.96rem' }}>
                API Key Baru Siap Digunakan: {revealedKey.key.name}
              </strong>
              <span className="hint">
                Simpan token di bawah ini sekarang. Demi keamanan, hash SHA-256 yang disimpan dan token lengkap ini{' '}
                <strong>hanya ditampilkan 1 kali</strong>.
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
              Saya Sudah Simpan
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
              Salin API Key
            </button>
          </div>
          <pre className="code-block" style={{ margin: 0 }}>{`curl -X POST ${origin}/api/messages \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: ${revealedKey.raw_key}" \\
  -d '{"phone": "081234567890", "message": "Tes dari ${revealedKey.key.name}"}'`}</pre>
        </section>
      ) : null}

      <div className="two-col-grid">
        <section className="card form-stack">
          <div>
            <h2 className="card-title">+ Buat API Key Baru</h2>
            <p className="card-subtitle">
              Setiap aplikasi dapat memiliki kunci terpisah sehingga mudah diaudit atau dicabut kapan saja.
            </p>
          </div>

          <form className="form-stack" onSubmit={handleCreate}>
            <div className="field">
              <label htmlFor="ak-name">Nama / Deskripsi Aplikasi</label>
              <input
                id="ak-name"
                type="text"
                required
                maxLength={80}
                placeholder="Contoh: Backend Toko Online, CRM CS, Billing Bot"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <fieldset className="form-stack">
              <legend>Hak Akses (Scope)</legend>
              <div className="preset-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))' }}>
                <button
                  type="button"
                  className={`preset-btn ${role === 'scoped' ? 'selected' : ''}`}
                  onClick={() => setRole('scoped')}
                >
                  <strong style={{ fontSize: '0.88rem' }}>Per Akun WA (Disarankan)</strong>
                  <span className="hint">
                    Terbatas mengirim &amp; membaca log dari 1 atau beberapa akun WhatsApp yang dipilih saja.
                  </span>
                </button>
                <button
                  type="button"
                  className={`preset-btn ${role === 'master' ? 'selected' : ''}`}
                  onClick={() => setRole('master')}
                >
                  <strong style={{ fontSize: '0.88rem' }}>Full API (Master)</strong>
                  <span className="hint">
                    Mengakses seluruh akun WhatsApp, campaign, pairing, statistik, dan pengaturan API gateway.
                  </span>
                </button>
              </div>
            </fieldset>

            {role === 'scoped' ? (
              <fieldset className="form-stack">
                <legend>Pilih Akun WhatsApp yang Diizinkan</legend>
                {devices.length === 0 ? (
                  <p className="hint" style={{ margin: 0 }}>
                    Belum ada perangkat WhatsApp. Tambahkan minimal 1 akun di menu <strong>Perangkat WA</strong> terlebih dahulu.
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
              {creating ? 'Membuat Token...' : 'Buat API Key Sekarang'}
            </button>
          </form>
        </section>

        <section className="card form-stack">
          <div>
            <h2 className="card-title">Pemisahan Keamanan Dashboard vs REST API</h2>
            <p className="card-subtitle">
              Desain ini mencegah kebocoran akses penuh admin jika kunci integrasi aplikasi eksternal kompromi.
            </p>
          </div>
          <div className="form-stack" style={{ gap: '0.65rem' }}>
            <div style={{ padding: '0.75rem 0.9rem', borderRadius: '12px', background: 'var(--surface-alt)', border: '1px solid var(--border)' }}>
              <strong style={{ fontSize: '0.88rem', display: 'block', marginBottom: '0.2rem' }}>
                1. Login Dashboard Web (Password + Cookie HttpOnly)
              </strong>
              <span className="hint">
                Diatur saat First Setup dan dapat diubah kapan saja di tab <strong>Pengaturan</strong>. Hanya admin dashboard yang bisa mengelola kunci API atau mengubah password.
              </span>
            </div>
            <div style={{ padding: '0.75rem 0.9rem', borderRadius: '12px', background: 'var(--surface-alt)', border: '1px solid var(--border)' }}>
              <strong style={{ fontSize: '0.88rem', display: 'block', marginBottom: '0.2rem' }}>
                2. API Key Eksternal (Banyak Kunci · Hash SHA-256)
              </strong>
              <span className="hint">
                Dikirim melalui header <code>X-API-Key</code> atau <code>Authorization: Bearer</code> pada request HTTP. Token API Key ditolak otomatis pada form login dashboard.
              </span>
            </div>
          </div>
        </section>
      </div>

      <section className="card form-stack">
        <div className="card-header">
          <div>
            <h2 className="card-title">Daftar API Keys ({apiKeys.length})</h2>
            <p className="card-subtitle">
              Kelola izin perangkat, nonaktifkan sementara, atau cabut kunci yang sudah tidak digunakan.
            </p>
          </div>
        </div>

        {apiKeys.length === 0 ? (
          <div className="empty-state">
            Belum ada API Key. Gunakan formulir di atas untuk membuat API Key pertama.
          </div>
        ) : (
          <div className="table-wrapper">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Nama &amp; Prefix</th>
                  <th scope="col">Hak Akses</th>
                  <th scope="col">Status</th>
                  <th scope="col">Terakhir Dipakai</th>
                  <th scope="col">Aksi</th>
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
                          <span className="status-pill coral">Full API (Semua Akun)</span>
                        ) : (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
                            {k.allowed_device_ids.length === 0 ? (
                              <span className="status-pill warn">Belum ada akun</span>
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
                          {k.enabled ? 'Aktif' : 'Nonaktif'}
                        </span>
                      </td>
                      <td>
                        {k.last_used_at ? formatTimestamp(k.last_used_at) : 'Belum pernah dipakai'}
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
                            {k.enabled ? 'Nonaktifkan' : 'Aktifkan'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            disabled={busy}
                            onClick={() => void handleDelete(k)}
                          >
                            Hapus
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
            Tutup
          </button>
        </div>
        {editingKey ? (
          <form onSubmit={handleSaveEdit}>
            <div className="dialog-body form-stack">
              <div className="field">
                <label htmlFor="edit-ak-name">Nama API Key</label>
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
                <label htmlFor="edit-ak-role">Tipe Hak Akses</label>
                <select
                  id="edit-ak-role"
                  value={editRole}
                  onChange={(e) => setEditRole(e.target.value as 'master' | 'scoped')}
                >
                  <option value="scoped">Terbatas Per Akun WA</option>
                  <option value="master">Full API (Semua Akun)</option>
                </select>
              </div>

              {editRole === 'scoped' ? (
                <fieldset className="form-stack">
                  <legend>Akun WhatsApp yang Diizinkan</legend>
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
                Batal
              </button>
              <button type="submit" className="btn btn-primary" disabled={savingEdit}>
                {savingEdit ? 'Menyimpan...' : 'Simpan Perubahan'}
              </button>
            </div>
          </form>
        ) : null}
      </dialog>
    </div>
  );
}
