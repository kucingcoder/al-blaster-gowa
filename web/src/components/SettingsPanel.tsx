import { useEffect, useState } from 'react';
import { api, setStoredApiKey } from '../api';
import type { SettingsPublic } from '../types';

interface SettingsPanelProps {
  settings: SettingsPublic | null;
  onSaved: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

export function SettingsPanel({ settings, onSaved, notify }: SettingsPanelProps) {
  const [waDeviceName, setWaDeviceName] = useState('al-blaster');
  const [webhookTimeoutSec, setWebhookTimeoutSec] = useState(15);
  const [defaultDev, setDefaultDev] = useState('');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [clearApiKey, setClearApiKey] = useState(false);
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

  useEffect(() => {
    if (!settings) return;
    setWaDeviceName(settings.wa_device_name || 'al-blaster');
    setWebhookTimeoutSec(settings.webhook_timeout_sec ?? 15);
    setDefaultDev(settings.gowa_default_device_id);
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
    setClearApiKey(false);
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
        wa_device_name: waDeviceName.trim(),
        webhook_timeout_sec: Number(webhookTimeoutSec),
        gowa_default_device_id: defaultDev.trim(),
        api_key: !clearApiKey ? apiKeyInput.trim() || undefined : undefined,
        clear_api_key: clearApiKey || undefined,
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
      if (clearApiKey) {
        setStoredApiKey('');
        setClearApiKey(false);
      } else if (apiKeyInput.trim()) {
        setStoredApiKey(apiKeyInput.trim());
        setApiKeyInput('');
      }
      notify('success', 'Pengaturan disimpan', 'Semua konfigurasi tersimpan permanen di database.');
      onSaved();
    } catch (err) {
      notify('error', 'Gagal menyimpan pengaturan', err instanceof Error ? err.message : undefined);
    } finally {
      setSaving(false);
    }
  };

  const generateRandomKey = () => {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const key = 'alb_master_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    setApiKeyInput(key);
    setClearApiKey(false);
  };

  return (
    <div className="form-stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Pengaturan Gateway &amp; Anti-Ban</h1>
          <p className="page-subtitle">
            Seluruh konfigurasi dikelola penuh dari website dan tersimpan di SQLite — tanpa perlu menyentuh file <code>.env</code>.
          </p>
        </div>
      </div>

      <form className="two-col-grid" onSubmit={handleSave} noValidate>
        <div className="form-stack">
          <section className="card form-stack">
            <div>
              <h2 className="card-title">Gateway WhatsApp &amp; Identitas</h2>
              <p className="card-subtitle">Identitas perangkat di WhatsApp HP dan pengirim bawaan.</p>
            </div>

            <div className="field">
              <label htmlFor="st-wa-name">Nama Perangkat Gateway di WhatsApp HP</label>
              <span className="hint">
                Ditampilkan pada daftar <em>Perangkat Tertaut</em> saat QR / Pairing Code berikutnya.
              </span>
              <input
                id="st-wa-name"
                type="text"
                required
                maxLength={64}
                value={waDeviceName}
                onChange={(e) => setWaDeviceName(e.target.value)}
              />
            </div>

            <div className="form-grid">
              <div className="field">
                <label htmlFor="st-dev-id">Default Device ID / Nomor Pengirim (opsional)</label>
                <span className="hint">
                  ID perangkat atau nomor WA (628xx/08xx) default bila request API tidak memilih device.
                </span>
                <input
                  id="st-dev-id"
                  type="text"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={defaultDev}
                  onChange={(e) => setDefaultDev(e.target.value)}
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

            <div className="field">
              <label htmlFor="st-wh-to">Timeout Pengiriman Webhook (detik)</label>
              <span className="hint">Batas tunggu HTTP POST webhook pesan masuk (3–60 detik)</span>
              <input
                id="st-wh-to"
                type="number"
                min={3}
                max={60}
                required
                value={webhookTimeoutSec}
                onChange={(e) => setWebhookTimeoutSec(Number(e.target.value))}
              />
            </div>
          </section>

          <section className="card form-stack">
            <div>
              <h2 className="card-title">Keamanan Dashboard &amp; Master API Key</h2>
              <p className="card-subtitle">
                Lindungi dashboard dan seluruh endpoint admin. Untuk akses terisolasi per 1 nomor WA, atur <strong>Device API Key</strong> di menu Perangkat WA.
              </p>
            </div>

            <div className="field">
              <label htmlFor="st-api-key">
                Master API Key{' '}
                {clearApiKey
                  ? '(akan dihapus saat disimpan)'
                  : settings?.has_api_key
                    ? '(aktif)'
                    : '(belum diatur — mode lokal terbuka)'}
              </label>
              <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                <input
                  id="st-api-key"
                  type="text"
                  className="mono"
                  style={{ flex: 1, minInlineSize: '200px' }}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={settings?.has_api_key ? 'Isi hanya jika ingin mengganti Master API Key' : 'Opsional'}
                  value={apiKeyInput}
                  onChange={(e) => {
                    setApiKeyInput(e.target.value);
                    if (e.target.value) setClearApiKey(false);
                  }}
                />
                <button type="button" className="btn" onClick={generateRandomKey}>
                  Generate
                </button>
                {settings?.has_api_key ? (
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => {
                      setApiKeyInput('');
                      setClearApiKey(true);
                    }}
                  >
                    Nonaktifkan Key
                  </button>
                ) : null}
              </div>
            </div>
          </section>
        </div>

        <section className="card form-stack">
          <div>
            <h2 className="card-title">Smart Anti-Ban Engine</h2>
            <p className="card-subtitle">Atur ritme pengiriman agar menyerupai perilaku manusia.</p>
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
              Validasi nomor terdaftar di WhatsApp sebelum mengirim
            </label>
          </div>

          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Menyimpan...' : 'Simpan Semua Pengaturan'}
          </button>
        </section>
      </form>
    </div>
  );
}
