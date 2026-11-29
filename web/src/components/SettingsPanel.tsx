import { useEffect, useState } from 'react';
import { api, setStoredApiKey } from '../api';
import type { GowaHealthResult, SettingsPublic } from '../types';

interface SettingsPanelProps {
  settings: SettingsPublic | null;
  onSaved: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

export function SettingsPanel({ settings, onSaved, notify }: SettingsPanelProps) {
  const [gowaUrl, setGowaUrl] = useState('http://localhost:3000');
  const [gowaUser, setGowaUser] = useState('');
  const [gowaPass, setGowaPass] = useState('');
  const [gowaDefaultDev, setGowaDefaultDev] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [countryCode, setCountryCode] = useState('62');
  const [delayMinMs, setDelayMinMs] = useState(4000);
  const [delayMaxMs, setDelayMaxMs] = useState(12000);
  const [batchSize, setBatchSize] = useState(20);
  const [cdMinSec, setCdMinSec] = useState(90);
  const [cdMaxSec, setCdMaxSec] = useState(180);
  const [dailyCap, setDailyCap] = useState(250);
  const [activeHours, setActiveHours] = useState(true);
  const [hourStart, setHourStart] = useState('08:00');
  const [hourEnd, setHourEnd] = useState('21:00');
  const [timezone, setTimezone] = useState('Asia/Jakarta');
  const [highPrioBypass, setHighPrioBypass] = useState(true);
  const [simulateTyping, setSimulateTyping] = useState(true);
  const [checkNumber, setCheckNumber] = useState(false);
  const [maxRetries, setMaxRetries] = useState(3);
  const [autoPauseThreshold, setAutoPauseThreshold] = useState(5);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [probe, setProbe] = useState<GowaHealthResult | null>(null);

  useEffect(() => {
    if (!settings) return;
    setGowaUrl(settings.gowa_base_url);
    setGowaUser(settings.gowa_username);
    setGowaDefaultDev(settings.gowa_default_device_id);
    setCountryCode(settings.default_country_code);
    setDelayMinMs(settings.delay_min_ms);
    setDelayMaxMs(settings.delay_max_ms);
    setBatchSize(settings.batch_size);
    setCdMinSec(settings.batch_cooldown_min_sec);
    setCdMaxSec(settings.batch_cooldown_max_sec);
    setDailyCap(settings.daily_limit_per_device);
    setActiveHours(settings.active_hours_enabled);
    setHourStart(settings.active_hour_start);
    setHourEnd(settings.active_hour_end);
    setTimezone(settings.timezone);
    setHighPrioBypass(settings.high_priority_bypass_hours);
    setSimulateTyping(settings.simulate_typing);
    setCheckNumber(settings.check_number_before_send);
    setMaxRetries(settings.max_retries);
    setAutoPauseThreshold(settings.auto_pause_error_threshold);
  }, [settings]);

  const handleSave = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.querySelector<HTMLElement>(':invalid')?.focus();
      return;
    }

    setSaving(true);
    try {
      await api.updateSettings({
        gowa_base_url: gowaUrl.trim(),
        gowa_username: gowaUser.trim(),
        gowa_password: gowaPass || undefined,
        gowa_default_device_id: gowaDefaultDev.trim(),
        api_key: apiKeyInput.trim() || undefined,
        webhook_secret: webhookSecret.trim() || undefined,
        default_country_code: countryCode.trim(),
        delay_min_ms: Number(delayMinMs),
        delay_max_ms: Number(delayMaxMs),
        batch_size: Number(batchSize),
        batch_cooldown_min_sec: Number(cdMinSec),
        batch_cooldown_max_sec: Number(cdMaxSec),
        daily_limit_per_device: Number(dailyCap),
        active_hours_enabled: activeHours,
        active_hour_start: hourStart,
        active_hour_end: hourEnd,
        timezone: timezone.trim(),
        high_priority_bypass_hours: highPrioBypass,
        simulate_typing: simulateTyping,
        check_number_before_send: checkNumber,
        max_retries: Number(maxRetries),
        auto_pause_error_threshold: Number(autoPauseThreshold),
      });
      if (apiKeyInput.trim()) {
        setStoredApiKey(apiKeyInput.trim());
        setApiKeyInput('');
      }
      setGowaPass('');
      setWebhookSecret('');
      notify('success', 'Pengaturan disimpan', 'Aturan anti-ban & koneksi GoWA langsung diterapkan.');
      onSaved();
    } catch (err) {
      notify('error', 'Gagal menyimpan pengaturan', err instanceof Error ? err.message : undefined);
    } finally {
      setSaving(false);
    }
  };

  const handleTestGowa = async () => {
    setTesting(true);
    try {
      const res = await api.testGowa();
      setProbe(res);
      notify(res.reachable ? 'success' : 'error', 'Hasil cek GoWA', res.detail);
      if (res.reachable) onSaved();
    } catch (err) {
      notify('error', 'Gagal test koneksi GoWA', err instanceof Error ? err.message : undefined);
    } finally {
      setTesting(false);
    }
  };

  const generateRandomKey = () => {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const key = 'alb_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    setApiKeyInput(key);
  };

  const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:16969';

  return (
    <div className="two-col-grid">
      <form className="form-stack" onSubmit={handleSave} noValidate>
        <section className="card form-stack">
          <div className="card-header">
            <div>
              <h2 className="card-title">Koneksi Kurir GoWA</h2>
              <p className="card-subtitle">Sambungkan ke instance GoWA yang sedang berjalan.</p>
            </div>
            <button type="button" className="btn btn-sm" disabled={testing} onClick={handleTestGowa}>
              {testing ? 'Menguji...' : 'Test Koneksi'}
            </button>
          </div>

          {probe ? (
            <div className={`status-pill ${probe.reachable ? 'ok' : 'danger'}`}>
              {probe.detail} {probe.version ? `· GoWA ${probe.version}` : ''}
            </div>
          ) : null}

          <div className="field">
            <label htmlFor="st-gowa-url">URL Server GoWA</label>
            <input
              id="st-gowa-url"
              type="url"
              required
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={gowaUrl}
              onChange={(e) => setGowaUrl(e.target.value)}
            />
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="st-gowa-user">Basic Auth Username (opsional)</label>
              <input
                id="st-gowa-user"
                type="text"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={gowaUser}
                onChange={(e) => setGowaUser(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="st-gowa-pass">
                Basic Auth Password {settings?.has_gowa_password ? '(tersimpan)' : ''}
              </label>
              <input
                id="st-gowa-pass"
                type="password"
                placeholder={settings?.has_gowa_password ? 'Kosongkan jika tidak diubah' : ''}
                value={gowaPass}
                onChange={(e) => setGowaPass(e.target.value)}
              />
            </div>
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="st-dev-id">Default Device ID / Nomor Pengirim (opsional)</label>
              <span className="hint">Isi ID GoWA atau nomor WA (mis. 628xx/08xx) sebagai akun default saat request tidak memilih device. Jika kosong, memakai perangkat aktif pertama.</span>
              <input
                id="st-dev-id"
                type="text"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={gowaDefaultDev}
                onChange={(e) => setGowaDefaultDev(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="st-cc">Kode Negara Default</label>
              <span className="hint">Untuk konversi 08xx menjadi 628xx</span>
              <input
                id="st-cc"
                type="text"
                inputMode="numeric"
                required
                value={countryCode}
                onChange={(e) => setCountryCode(e.target.value)}
              />
            </div>
          </div>
        </section>

        <section className="card form-stack">
          <div className="card-header">
            <div>
              <h2 className="card-title">Smart Anti-Ban Engine</h2>
              <p className="card-subtitle">Atur ritme pengiriman agar menyerupai perilaku manusia.</p>
            </div>
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="st-dmin">Jeda Minimal Antar Pesan (ms)</label>
              <input
                id="st-dmin"
                type="number"
                min={500}
                required
                value={delayMinMs}
                onChange={(e) => setDelayMinMs(Number(e.target.value))}
              />
            </div>
            <div className="field">
              <label htmlFor="st-dmax">Jeda Maksimal Antar Pesan (ms)</label>
              <input
                id="st-dmax"
                type="number"
                min={500}
                required
                value={delayMaxMs}
                onChange={(e) => setDelayMaxMs(Number(e.target.value))}
              />
            </div>
            <div className="field">
              <label htmlFor="st-bsize">Ukuran Batch (pesan sebelum jeda)</label>
              <input
                id="st-bsize"
                type="number"
                min={0}
                required
                value={batchSize}
                onChange={(e) => setBatchSize(Number(e.target.value))}
              />
            </div>
            <div className="field">
              <label htmlFor="st-cap">Kuota Harian per Perangkat (0 = bebas)</label>
              <input
                id="st-cap"
                type="number"
                min={0}
                required
                value={dailyCap}
                onChange={(e) => setDailyCap(Number(e.target.value))}
              />
            </div>
            <div className="field">
              <label htmlFor="st-cdmin">Cooldown Batch Min (detik)</label>
              <input
                id="st-cdmin"
                type="number"
                min={5}
                required
                value={cdMinSec}
                onChange={(e) => setCdMinSec(Number(e.target.value))}
              />
            </div>
            <div className="field">
              <label htmlFor="st-cdmax">Cooldown Batch Max (detik)</label>
              <input
                id="st-cdmax"
                type="number"
                min={5}
                required
                value={cdMaxSec}
                onChange={(e) => setCdMaxSec(Number(e.target.value))}
              />
            </div>
          </div>

          <fieldset className="form-stack">
            <legend>Jam Kirim Aktif &amp; Zona Waktu</legend>
            <div className="checkbox-row">
              <input
                id="st-ah-en"
                type="checkbox"
                checked={activeHours}
                onChange={(e) => setActiveHours(e.target.checked)}
              />
              <label htmlFor="st-ah-en">Batasi pengiriman massal hanya di jam aktif</label>
            </div>

            <div className="form-grid">
              <div className="field">
                <label htmlFor="st-hstart">Jam Mulai</label>
                <input
                  id="st-hstart"
                  type="time"
                  value={hourStart}
                  onChange={(e) => setHourStart(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="st-hend">Jam Selesai</label>
                <input
                  id="st-hend"
                  type="time"
                  value={hourEnd}
                  onChange={(e) => setHourEnd(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="st-tz">Timezone (IANA)</label>
                <select
                  id="st-tz"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                >
                  <option value="Asia/Jakarta">Asia/Jakarta (WIB)</option>
                  <option value="Asia/Makassar">Asia/Makassar (WITA)</option>
                  <option value="Asia/Jayapura">Asia/Jayapura (WIT)</option>
                  <option value="UTC">UTC</option>
                </select>
              </div>
            </div>
          </fieldset>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="st-retries">Max Percobaan Retry</label>
              <input
                id="st-retries"
                type="number"
                min={1}
                max={10}
                value={maxRetries}
                onChange={(e) => setMaxRetries(Number(e.target.value))}
              />
            </div>
            <div className="field">
              <label htmlFor="st-err-th">Auto-Cooldown Setelah Error Beruntun</label>
              <input
                id="st-err-th"
                type="number"
                min={0}
                max={50}
                value={autoPauseThreshold}
                onChange={(e) => setAutoPauseThreshold(Number(e.target.value))}
              />
            </div>
          </div>

          <div className="checkbox-row">
            <input
              id="st-hp-bypass"
              type="checkbox"
              checked={highPrioBypass}
              onChange={(e) => setHighPrioBypass(e.target.checked)}
            />
            <label htmlFor="st-hp-bypass">
              Pesan Urgent/OTP (prioritas &ge; 10) tetap dikirim di luar jam aktif
            </label>
          </div>

          <div className="checkbox-row">
            <input
              id="st-typing"
              type="checkbox"
              checked={simulateTyping}
              onChange={(e) => setSimulateTyping(e.target.checked)}
            />
            <label htmlFor="st-typing">
              Simulasi indikator mengetik (&ldquo;typing...&rdquo;) 1–2,4 detik sebelum kirim
            </label>
          </div>

          <div className="checkbox-row">
            <input
              id="st-check"
              type="checkbox"
              checked={checkNumber}
              onChange={(e) => setCheckNumber(e.target.checked)}
            />
            <label htmlFor="st-check">
              Validasi nomor terdaftar di WhatsApp (/user/check) sebelum mengirim
            </label>
          </div>
        </section>

        <section className="card form-stack">
          <div className="card-header">
            <div>
              <h2 className="card-title">Keamanan API &amp; Webhook</h2>
              <p className="card-subtitle">
                Lindungi endpoint REST API dengan API Key dan terima event timelock dari GoWA.
              </p>
            </div>
          </div>

          <div className="field">
            <label htmlFor="st-api-key">
              API Key {settings?.has_api_key ? '(aktif)' : '(belum diatur — mode lokal terbuka)'}
            </label>
            <div style={{ display: 'flex', gap: '0.5rem' }}>
              <input
                id="st-api-key"
                type="text"
                className="mono"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={settings?.has_api_key ? 'Isi hanya jika ingin mengganti API Key' : 'Opsional'}
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
              />
              <button type="button" className="btn" onClick={generateRandomKey}>
                Generate
              </button>
            </div>
          </div>

          <div className="field">
            <label htmlFor="st-wh-secret">
              Webhook Secret HMAC GoWA {settings?.has_webhook_secret ? '(tersimpan)' : '(opsional)'}
            </label>
            <input
              id="st-wh-secret"
              type="password"
              placeholder={settings?.has_webhook_secret ? 'Kosongkan jika tidak diubah' : ''}
              value={webhookSecret}
              onChange={(e) => setWebhookSecret(e.target.value)}
            />
          </div>

          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Menyimpan...' : 'Simpan Semua Pengaturan'}
          </button>
        </section>
      </form>

      <aside className="card form-stack">
        <div className="card-header">
          <div>
            <h2 className="card-title">Dokumentasi Integrasi API</h2>
            <p className="card-subtitle">
              Aplikasi Anda cukup menembak API al-blaster; seluruh antrian dan anti-ban ditangani otomatis.
            </p>
          </div>
        </div>

        <div>
          <strong>1. Kirim Pesan Tunggal (OTP / Notifikasi Prioritas)</strong>
          <pre className="code-block">{`curl -X POST ${origin}/api/messages \\
  -H "Content-Type: application/json" \\
  ${settings?.has_api_key ? '-H "X-API-Key: <API_KEY>" \\\n  ' : ''}-d '{
    "phone": "081234567890",
    "message": "{Halo|Hai} {{name}}, kode OTP Anda: {{otp}}",
    "variables": { "name": "Andi", "otp": "482910" },
    "device_id": "081122334455",
    "auto_failover": false,
    "priority": 10,
    "idempotency_key": "otp-andi-482910"
  }'`}</pre>
        </div>

        <div>
          <strong>2. Kirim Bulk / Campaign Terjadwal</strong>
          <pre className="code-block">{`curl -X POST ${origin}/api/messages/bulk \\
  -H "Content-Type: application/json" \\
  ${settings?.has_api_key ? '-H "X-API-Key: <API_KEY>" \\\n  ' : ''}-d '{
    "campaign_name": "Tagihan November",
    "template_text": "{Halo|Selamat pagi} {{name}}, tagihan {{inv}} jatuh tempo.",
    "device_id": "081122334455",
    "auto_failover": true,
    "priority": 0,
    "recipients": [
      { "phone": "081234567890", "variables": { "name": "Budi", "inv": "#101" } },
      { "phone": "081298765432", "variables": { "name": "Siti", "inv": "#102" } }
    ]
  }'`}</pre>
        </div>

        <div>
          <strong>3. Webhook GoWA (Auto-Pause Timelock)</strong>
          <p className="hint" style={{ margin: '0.25rem 0 0.5rem' }}>
            Arahkan webhook GoWA ke endpoint berikut agar perangkat otomatis berhenti 30 menit saat menerima sinyal <code>device.reachout_timelock</code>:
          </p>
          <pre className="code-block">{`${origin}/api/webhooks/gowa`}</pre>
        </div>
      </aside>
    </div>
  );
}
