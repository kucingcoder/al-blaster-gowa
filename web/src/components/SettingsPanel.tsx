import { useEffect, useState } from 'react';
import { api } from '../api';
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

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showCurrentPwd, setShowCurrentPwd] = useState(false);
  const [showNewPwd, setShowNewPwd] = useState(false);
  const [savingPwd, setSavingPwd] = useState(false);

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
      notify('success', 'Pengaturan disimpan', 'Semua konfigurasi tersimpan permanen di database.');
      onSaved();
    } catch (err) {
      notify('error', 'Gagal menyimpan pengaturan', err instanceof Error ? err.message : undefined);
    } finally {
      setSaving(false);
    }
  };

  const handlePasswordChange = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.querySelector<HTMLElement>(':invalid')?.focus();
      return;
    }
    if (newPassword.length < 6) {
      notify('error', 'Password baru minimal 6 karakter');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      notify('error', 'Konfirmasi password baru tidak sama');
      return;
    }

    setSavingPwd(true);
    try {
      await api.changePassword({
        current_password: settings?.has_admin_password ? currentPassword : undefined,
        new_password: newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmNewPassword('');
      notify('success', 'Password dashboard diperbarui');
      onSaved();
    } catch (err) {
      notify('error', 'Gagal mengubah password', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingPwd(false);
    }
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
              <h2 className="card-title">Akses REST API Multi-Key</h2>
              <p className="card-subtitle">
                Kunci API sekarang dikelola di menu <strong>API Keys</strong> (mendukung banyak kunci dengan hak akses penuh atau terbatas per akun WA).
              </p>
            </div>
            <p className="hint" style={{ margin: 0 }}>
              API Key hanya berlaku untuk autentikasi REST API (<code>X-API-Key</code> / <code>Authorization: Bearer</code>) dan tidak dapat digunakan untuk login Dashboard Web.
            </p>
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

      <section className="card form-stack">
        <div>
          <h2 className="card-title">Password Admin Dashboard Web</h2>
          <p className="card-subtitle">
            {settings?.has_admin_password
              ? 'Ubah password untuk masuk ke halaman admin Dashboard Web.'
              : 'Belum ada password dashboard! Segera buat password untuk mengunci akses Dashboard Web.'}
          </p>
        </div>

        <form className="form-stack" onSubmit={handlePasswordChange} noValidate>
          <div className="form-grid">
            {settings?.has_admin_password ? (
              <div className="field">
                <label htmlFor="st-cur-pwd">Password Saat Ini</label>
                <div className="password-row">
                  <input
                    id="st-cur-pwd"
                    type={showCurrentPwd ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-pressed={showCurrentPwd}
                    onClick={() => setShowCurrentPwd((v) => !v)}
                  >
                    {showCurrentPwd ? 'Sembunyi' : 'Lihat'}
                  </button>
                </div>
              </div>
            ) : null}

            <div className="field">
              <label htmlFor="st-new-pwd">Password Dashboard Baru</label>
              <div className="password-row">
                <input
                  id="st-new-pwd"
                  type={showNewPwd ? 'text' : 'password'}
                  autoComplete="new-password"
                  minLength={6}
                  maxLength={128}
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-pressed={showNewPwd}
                  onClick={() => setShowNewPwd((v) => !v)}
                >
                  {showNewPwd ? 'Sembunyi' : 'Lihat'}
                </button>
              </div>
            </div>

            <div className="field">
              <label htmlFor="st-cnf-pwd">Ulangi Password Baru</label>
              <input
                id="st-cnf-pwd"
                type={showNewPwd ? 'text' : 'password'}
                autoComplete="new-password"
                minLength={6}
                maxLength={128}
                required
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
              />
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
            <button type="submit" className="btn btn-primary" disabled={savingPwd}>
              {savingPwd ? 'Memperbarui Password...' : 'Simpan Password Dashboard'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
