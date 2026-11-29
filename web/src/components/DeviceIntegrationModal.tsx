import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../api';
import type { Device } from '../types';

interface DeviceIntegrationModalProps {
  device: Device | null;
  onClose: () => void;
  onSaved: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

export function DeviceIntegrationModal({
  device,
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
  const [deviceApiKey, setDeviceApiKey] = useState('');

  const [clearWebhookApiKey, setClearWebhookApiKey] = useState(false);
  const [clearWebhookSecret, setClearWebhookSecret] = useState(false);
  const [clearDeviceApiKey, setClearDeviceApiKey] = useState(false);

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
    setDeviceApiKey('');
    setClearWebhookApiKey(false);
    setClearWebhookSecret(false);
    setClearDeviceApiKey(false);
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
        device_api_key: deviceApiKey.trim() || undefined,
        clear_device_api_key: clearDeviceApiKey || undefined,
      });
      notify('success', 'Konfigurasi Webhook & API Key disimpan');
      onSaved();
      onClose();
    } catch (err) {
      notify('error', 'Gagal menyimpan konfigurasi', err instanceof Error ? err.message : undefined);
    } finally {
      setSaving(false);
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
              <legend>1. Webhook Pesan Masuk (al-blaster &rarr; Web API Anda)</legend>
              <p className="hint" style={{ margin: 0 }}>
                Setiap pesan WhatsApp yang masuk ke nomor <strong>{device.phone_number || device.id}</strong> akan diteruskan secara real-time via HTTP POST ke endpoint Anda.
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
              <legend>2. Device API Key (Web API Anda &rarr; Akun WA Ini)</legend>
              <p className="hint" style={{ margin: 0 }}>
                Opsional: kunci khusus yang hanya mengizinkan aplikasi mengirim/membaca pesan milik perangkat <strong>{device.id}</strong> (otomatis terkunci ke nomor ini, tanpa akses ke perangkat lain maupun pengaturan global).
              </p>

              <div className="field">
                <label htmlFor="di-dev-key">
                  Device API Key{' '}
                  {device.has_device_api_key && !clearDeviceApiKey
                    ? `(aktif: ${device.device_api_key_hint ?? '••••'})`
                    : '(belum diatur)'}
                </label>
                <div style={{ display: 'flex', gap: '0.45rem' }}>
                  <input
                    id="di-dev-key"
                    type="text"
                    className="mono"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder={
                      device.has_device_api_key && !clearDeviceApiKey
                        ? 'Isi hanya jika ingin mengganti kunci'
                        : 'Klik Generate untuk membuat API Key perangkat'
                    }
                    value={deviceApiKey}
                    onChange={(e) => {
                      setDeviceApiKey(e.target.value);
                      if (e.target.value) setClearDeviceApiKey(false);
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setDeviceApiKey(genToken(`alb_${device.id}_`));
                      setClearDeviceApiKey(false);
                    }}
                  >
                    Generate
                  </button>
                  {device.has_device_api_key ? (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => {
                        setDeviceApiKey('');
                        setClearDeviceApiKey(true);
                      }}
                    >
                      Cabut Kunci
                    </button>
                  ) : null}
                </div>
              </div>

              <div>
                <div className="hint" style={{ marginBottom: '0.3rem' }}>
                  Contoh request kirim menggunakan Device API Key ini:
                </div>
                <pre className="code-block">{`curl -X POST ${origin}/api/messages \\
  -H "Content-Type: application/json" \\
  -H "X-API-Key: ${deviceApiKey.trim() || '<DEVICE_API_KEY>'}" \\
  -d '{"phone": "081234567890", "message": "Halo dari ${device.label || device.id}"}'`}</pre>
              </div>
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
