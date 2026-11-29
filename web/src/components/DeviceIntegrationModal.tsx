import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../api';
import type { ApiKeyItem, CreatedApiKeyResponse, Device } from '../types';

interface DeviceIntegrationModalProps {
  device: Device | null;
  apiKeys: ApiKeyItem[];
  onClose: () => void;
  onSaved: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

export function DeviceIntegrationModal({
  device,
  apiKeys,
  onClose,
  onSaved,
  notify,
}: DeviceIntegrationModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [webhookEnabled, setWebhookEnabled] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookApiKey, setWebhookApiKey] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [includeGroups, setIncludeGroups] = useState(true);
  const [includeFromMe, setIncludeFromMe] = useState(false);

  const [clearWebhookApiKey, setClearWebhookApiKey] = useState(false);
  const [clearWebhookSecret, setClearWebhookSecret] = useState(false);

  const [newKeyName, setNewKeyName] = useState('');
  const [creatingKey, setCreatingKey] = useState(false);
  const [createdKey, setCreatedKey] = useState<CreatedApiKeyResponse | null>(null);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; detail: string } | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (device && !dialog.open) {
      dialog.showModal();
    } else if (!device && dialog.open) {
      dialog.close();
    }
  }, [device]);

  useEffect(() => {
    if (!device) return;
    setWebhookEnabled(device.webhook_enabled);
    setWebhookUrl(device.webhook_url || '');
    setWebhookApiKey('');
    setWebhookSecret('');
    setIncludeGroups(device.webhook_include_groups);
    setIncludeFromMe(device.webhook_include_from_me);
    setClearWebhookApiKey(false);
    setClearWebhookSecret(false);
    setNewKeyName(`API ${device.label || device.id}`);
    setCreatedKey(null);
    setTestResult(null);
  }, [device]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, [onClose]);

  const genToken = (prefix: string) => {
    const bytes = new Uint8Array(20);
    crypto.getRandomValues(bytes);
    return prefix + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  };

  const handleSave = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!device) return;
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.querySelector<HTMLElement>(':invalid')?.focus();
      return;
    }

    setSaving(true);
    try {
      await api.updateDevice(device.id, {
        webhook_enabled: webhookEnabled,
        webhook_url: webhookUrl.trim(),
        webhook_api_key: webhookApiKey.trim() || undefined,
        clear_webhook_api_key: clearWebhookApiKey || undefined,
        webhook_secret: webhookSecret.trim() || undefined,
        clear_webhook_secret: clearWebhookSecret || undefined,
        webhook_include_groups: includeGroups,
        webhook_include_from_me: includeFromMe,
      });
      notify('success', 'Konfigurasi Webhook disimpan');
      onSaved();
      onClose();
    } catch (err) {
      notify('error', 'Gagal menyimpan konfigurasi', err instanceof Error ? err.message : undefined);
    } finally {
      setSaving(false);
    }
  };

  const handleCreateDeviceKey = async () => {
    if (!device) return;
    if (!newKeyName.trim()) {
      notify('error', 'Nama API Key wajib diisi');
      return;
    }
    setCreatingKey(true);
    try {
      const created = await api.createApiKey({
        name: newKeyName.trim(),
        role: 'scoped',
        allowed_device_ids: [device.id],
      });
      setCreatedKey(created);
      notify('success', 'API Key perangkat dibuat', 'Salin token sekarang sebelum menutup dialog.');
      onSaved();
    } catch (err) {
      notify('error', 'Gagal membuat API Key', err instanceof Error ? err.message : undefined);
    } finally {
      setCreatingKey(false);
    }
  };

  const handleTestWebhook = async () => {
    if (!device) return;
    setTesting(true);
    setTestResult(null);
    try {
      // Save URL/secrets first if modified
      if (webhookUrl.trim()) {
        await api.updateDevice(device.id, {
          webhook_enabled: webhookEnabled,
          webhook_url: webhookUrl.trim(),
          webhook_api_key: webhookApiKey.trim() || undefined,
          webhook_secret: webhookSecret.trim() || undefined,
          webhook_include_groups: includeGroups,
          webhook_include_from_me: includeFromMe,
        });
        onSaved();
      }
      const res = await api.testDeviceWebhook(device.id);
      setTestResult({ ok: res.ok, detail: res.detail });
      notify(res.ok ? 'success' : 'error', res.ok ? 'Test Webhook Berhasil' : 'Test Webhook Gagal', res.detail);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error tidak diketahui';
      setTestResult({ ok: false, detail: msg });
      notify('error', 'Test Webhook Gagal', msg);
    } finally {
      setTesting(false);
    }
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:16969';

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: 'closerequest' } as Record<string, string>)}
    >
      <div className="dialog-header">
        <h1 id={titleId}>
          Webhook &amp; API Key — {device ? device.label || device.id : ''}
        </h1>
        <button type="button" className="btn btn-sm" onClick={() => dialogRef.current?.close()}>
          Tutup
        </button>
      </div>

      {device ? (
        <form onSubmit={handleSave} noValidate>
          <div className="dialog-body form-stack">
            <fieldset className="form-stack">
              <legend>1. Webhook Forward Langsung (Tanpa Simpan Pesan)</legend>
              <p className="hint" style={{ margin: 0 }}>
                Setiap pesan masuk ke nomor <strong>{device.phone_number || device.id}</strong> diteruskan real-time via HTTP POST langsung dari memori ke endpoint Anda — tidak pernah disimpan di database.
              </p>

              <div className="checkbox-row">
                <input
                  id="di-wh-en"
                  type="checkbox"
                  checked={webhookEnabled}
                  onChange={(e) => setWebhookEnabled(e.target.checked)}
                />
                <label htmlFor="di-wh-en">Aktifkan penerusan pesan masuk via Webhook</label>
              </div>

              <div className="field">
                <label htmlFor="di-wh-url">Webhook URL</label>
                <input
                  id="di-wh-url"
                  type="url"
                  autoFocus
                  required={webhookEnabled}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder="https://api.domain-anda.com/webhook/whatsapp"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="di-wh-apikey">
                  Webhook API Key / Bearer Token{' '}
                  {device.has_webhook_api_key && !clearWebhookApiKey
                    ? `(tersimpan: ${device.webhook_api_key_hint ?? '••••'})`
                    : '(opsional)'}
                </label>
                <span className="hint">
                  Dikirim ke Web API Anda melalui header <code>Authorization: Bearer &lt;token&gt;</code> &amp; <code>X-Webhook-API-Key</code>.
                </span>
                <div style={{ display: 'flex', gap: '0.45rem' }}>
                  <input
                    id="di-wh-apikey"
                    type="text"
                    className="mono"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder={
                      device.has_webhook_api_key && !clearWebhookApiKey
                        ? 'Kosongkan jika tidak diubah'
                        : 'Opsional API Key penerima'
                    }
                    value={webhookApiKey}
                    onChange={(e) => {
                      setWebhookApiKey(e.target.value);
                      if (e.target.value) setClearWebhookApiKey(false);
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setWebhookApiKey(genToken('whk_'));
                      setClearWebhookApiKey(false);
                    }}
                  >
                    Generate
                  </button>
                  {device.has_webhook_api_key ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => {
                        setWebhookApiKey('');
                        setClearWebhookApiKey(true);
                      }}
                    >
                      Hapus
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="field">
                <label htmlFor="di-wh-secret">
                  Webhook HMAC Secret (SHA-256){' '}
                  {device.has_webhook_secret && !clearWebhookSecret
                    ? `(tersimpan: ${device.webhook_secret_hint ?? '••••'})`
                    : '(opsional)'}
                </label>
                <span className="hint">
                  Menandatangani payload JSON mentah di header <code>X-Webhook-Signature-256: sha256=&lt;hex&gt;</code>.
                </span>
                <div style={{ display: 'flex', gap: '0.45rem' }}>
                  <input
                    id="di-wh-secret"
                    type="text"
                    className="mono"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder={
                      device.has_webhook_secret && !clearWebhookSecret
                        ? 'Kosongkan jika tidak diubah'
                        : 'Klik Generate untuk signature HMAC'
                    }
                    value={webhookSecret}
                    onChange={(e) => {
                      setWebhookSecret(e.target.value);
                      if (e.target.value) setClearWebhookSecret(false);
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setWebhookSecret(genToken('whsec_'));
                      setClearWebhookSecret(false);
                    }}
                  >
                    Generate
                  </button>
                  {device.has_webhook_secret ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => {
                        setWebhookSecret('');
                        setClearWebhookSecret(true);
                      }}
                    >
                      Hapus
                    </button>
                  ) : null}
                </div>
              </div>

              <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap' }}>
                <div className="checkbox-row">
                  <input
                    id="di-wh-grp"
                    type="checkbox"
                    checked={includeGroups}
                    onChange={(e) => setIncludeGroups(e.target.checked)}
                  />
                  <label htmlFor="di-wh-grp">Teruskan pesan grup</label>
                </div>
                <div className="checkbox-row">
                  <input
                    id="di-wh-me"
                    type="checkbox"
                    checked={includeFromMe}
                    onChange={(e) => setIncludeFromMe(e.target.checked)}
                  />
                  <label htmlFor="di-wh-me">Teruskan pesan keluar saya (from_me)</label>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={testing || !webhookUrl.trim()}
                  onClick={() => void handleTestWebhook()}
                >
                  {testing ? 'Mengirim Test...' : 'Kirim Test Webhook'}
                </button>
                {device.webhook_last_status ? (
                  <span className="hint">Status terakhir: {device.webhook_last_status}</span>
                ) : null}
              </div>

              {testResult ? (
                <div className={`status-pill ${testResult.ok ? 'ok' : 'danger'}`}>
                  {testResult.detail}
                </div>
              ) : null}
            </fieldset>

            <fieldset className="form-stack">
              <legend>2. API Key Khusus Akun WA Ini (Web API Anda &rarr; Akun WA Ini)</legend>
              <p className="hint" style={{ margin: 0 }}>
                Buat atau lihat API Key yang diizinkan mengakses perangkat <strong>{device.label || device.id}</strong>. Anda juga dapat membuat kunci lintas beberapa nomor di menu <strong>API Keys</strong>.
              </p>

              {(() => {
                const scopedKeys = apiKeys.filter(
                  (k) => k.role === 'scoped' && k.allowed_device_ids.includes(device.id),
                );
                return scopedKeys.length > 0 ? (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem' }}>
                    {scopedKeys.map((k) => (
                      <span
                        key={k.id}
                        className={`status-pill ${k.enabled ? 'ok' : 'danger'}`}
                      >
                        {k.name} (<code className="mono">{k.key_prefix}</code>)
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="hint">Belum ada API Key khusus untuk akun WA ini.</span>
                );
              })()}

              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                <input
                  id="di-new-key-name"
                  type="text"
                  aria-label="Nama API Key baru untuk akun ini"
                  style={{ flex: 1, minInlineSize: '180px' }}
                  maxLength={80}
                  placeholder={`Contoh: Bot ${device.label || device.id}`}
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={creatingKey}
                  onClick={() => void handleCreateDeviceKey()}
                >
                  {creatingKey ? 'Membuat...' : '+ Buat API Key Perangkat'}
                </button>
              </div>

              {createdKey ? (
                <div className="secret-reveal-banner">
                  <strong style={{ fontSize: '0.88rem' }}>
                    API Key Baru ({createdKey.key.name}) — hanya ditampilkan sekali:
                  </strong>
                  <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <code className="mono" style={{ flex: 1, wordBreak: 'break-all', fontSize: '0.82rem' }}>
                      {createdKey.raw_key}
                    </code>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => {
                        void navigator.clipboard?.writeText(createdKey.raw_key);
                        notify('success', 'API Key disalin');
                      }}
                    >
                      Salin
                    </button>
                  </div>
                  <pre className="code-block" style={{ margin: 0 }}>{`curl -X POST ${origin}/api/messages \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: ${createdKey.raw_key}" \\
  -d '{"phone": "081234567890", "message": "Halo dari ${device.label || device.id}"}'`}</pre>
                </div>
              ) : null}
            </fieldset>
          </div>

          <div className="dialog-footer">
            <button type="button" className="btn" onClick={() => dialogRef.current?.close()}>
              Batal
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Menyimpan...' : 'Simpan Integrasi'}
            </button>
          </div>
        </form>
      ) : null}
    </dialog>
  );
}
