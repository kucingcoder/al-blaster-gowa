import { useEffect, useRef, useState } from 'react';
import { api, setStoredApiKey } from '../api';
import type { SettingsPublic } from '../types';

interface SetupWizardProps {
  defaults: SettingsPublic | null;
  onCompleted: (firstDeviceCreated: boolean) => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

type AntiBanPreset = 'safe' | 'balanced' | 'fast';

const PRESETS: Record<
  AntiBanPreset,
  {
    title: string;
    desc: string;
    delayMin: number;
    delayMax: number;
    batchSize: number;
    cdMin: number;
    cdMax: number;
    dailyCap: number;
  }
> = {
  safe: {
    title: 'Konservatif (Nomor Baru)',
    desc: 'Jeda 7–18 detik · Batch 10 · Maks 100/hari',
    delayMin: 7000,
    delayMax: 18000,
    batchSize: 10,
    cdMin: 120,
    cdMax: 240,
    dailyCap: 100,
  },
  balanced: {
    title: 'Seimbang (Rekomendasi)',
    desc: 'Jeda 4–12 detik · Batch 20 · Maks 250/hari',
    delayMin: 4000,
    delayMax: 12000,
    batchSize: 20,
    cdMin: 90,
    cdMax: 180,
    dailyCap: 250,
  },
  fast: {
    title: 'Cepat (Akun Terverifikasi)',
    desc: 'Jeda 1,5–4 detik · Batch 40 · Maks 600/hari',
    delayMin: 1500,
    delayMax: 4000,
    batchSize: 40,
    cdMin: 45,
    cdMax: 90,
    dailyCap: 600,
  },
};

export function SetupWizard({ defaults, onCompleted, notify }: SetupWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const [waDeviceName, setWaDeviceName] = useState(defaults?.wa_device_name || 'al-blaster');
  const [countryCode, setCountryCode] = useState(defaults?.default_country_code || '62');
  const [timezone, setTimezone] = useState(defaults?.timezone || 'Asia/Jakarta');

  const [protectDashboard, setProtectDashboard] = useState(true);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [preset, setPreset] = useState<AntiBanPreset>('balanced');
  const [activeHoursEnabled, setActiveHoursEnabled] = useState(true);
  const [hourStart, setHourStart] = useState('08:00');
  const [hourEnd, setHourEnd] = useState('21:00');
  const [simulateTyping, setSimulateTyping] = useState(true);

  const [addFirstDevice, setAddFirstDevice] = useState(true);
  const [firstDevLabel, setFirstDevLabel] = useState('WA Utama');
  const [firstDevId, setFirstDevId] = useState('wa-utama');
  const [firstDevPhone, setFirstDevPhone] = useState('');

  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!defaults) return;
    setWaDeviceName(defaults.wa_device_name || 'al-blaster');
    setCountryCode(defaults.default_country_code || '62');
    setTimezone(defaults.timezone || 'Asia/Jakarta');
  }, [defaults]);

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  const generateMasterKey = () => {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    const key = 'alb_master_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    setApiKeyInput(key);
    setProtectDashboard(true);
  };

  const handleNextFromStep1 = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.querySelector<HTMLElement>(':invalid')?.focus();
      return;
    }
    if (!waDeviceName.trim()) {
      notify('error', 'Nama gateway wajib diisi');
      return;
    }
    setStep(2);
  };

  const handleNextFromStep2 = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (protectDashboard && !apiKeyInput.trim()) {
      generateMasterKey();
    }
    setStep(3);
  };

  const handleFinish = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSubmitting(true);
    const chosen = PRESETS[preset];
    const finalApiKey = protectDashboard ? apiKeyInput.trim() : '';

    try {
      await api.completeSetup({
        wa_device_name: waDeviceName.trim(),
        default_country_code: countryCode.trim(),
        timezone: timezone.trim(),
        api_key: finalApiKey || undefined,
        clear_api_key: !finalApiKey,
        delay_min_ms: chosen.delayMin,
        delay_max_ms: chosen.delayMax,
        batch_size: chosen.batchSize,
        batch_cooldown_min_sec: chosen.cdMin,
        batch_cooldown_max_sec: chosen.cdMax,
        daily_limit_per_device: chosen.dailyCap,
        active_hours_enabled: activeHoursEnabled,
        active_hour_start: hourStart,
        active_hour_end: hourEnd,
        simulate_typing: simulateTyping,
      });

      if (finalApiKey) {
        setStoredApiKey(finalApiKey);
      } else {
        setStoredApiKey('');
      }

      let deviceCreated = false;
      if (addFirstDevice) {
        await api.createDevice({
          id: firstDevId.trim() || undefined,
          label: firstDevLabel.trim() || 'WA Utama',
          phone_number: firstDevPhone.trim() || undefined,
          auto_connect: true,
        });
        deviceCreated = true;
      }

      notify(
        'success',
        'Setup awal selesai',
        deviceCreated
          ? 'Silakan scan QR Code / Pairing Code untuk menautkan akun WA pertama.'
          : 'Dashboard siap digunakan.',
      );
      onCompleted(deviceCreated);
    } catch (err) {
      notify('error', 'Setup gagal disimpan', err instanceof Error ? err.message : undefined);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="setup-shell">
      <main className="setup-card form-stack">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap' }}>
          <div className="brand">
            <div className="brand-mark" aria-hidden="true">
              al
            </div>
            <div>
              <h1 style={{ margin: 0, fontSize: '1.2rem' }}>Selamat Datang di al-blaster</h1>
              <p className="card-subtitle">
                Konfigurasi awal WhatsApp Gateway mandiri tanpa perlu mengedit file <code>.env</code>
              </p>
            </div>
          </div>
          <span className="status-pill coral">Pure Rust · Pertama Kali</span>
        </div>

        <nav aria-label="Progres setup awal">
          <ol className="stepper-list">
            <li
              className={`step-pill ${step === 1 ? 'active' : step > 1 ? 'done' : ''}`}
              aria-current={step === 1 ? 'step' : undefined}
            >
              <strong>1.</strong> Identitas &amp; Lokal
            </li>
            <li
              className={`step-pill ${step === 2 ? 'active' : step > 2 ? 'done' : ''}`}
              aria-current={step === 2 ? 'step' : undefined}
            >
              <strong>2.</strong> Keamanan &amp; Anti-Ban
            </li>
            <li
              className={`step-pill ${step === 3 ? 'active' : ''}`}
              aria-current={step === 3 ? 'step' : undefined}
            >
              <strong>3.</strong> Nomor WhatsApp
            </li>
          </ol>
        </nav>

        {step === 1 ? (
          <form className="form-stack" onSubmit={handleNextFromStep1}>
            <h2 ref={headingRef} tabIndex={-1} className="card-title" style={{ marginTop: '0.25rem' }}>
              Langkah 1: Identitas Gateway &amp; Zona Waktu
            </h2>
            <p className="card-subtitle" style={{ marginTop: '-0.6rem' }}>
              Semua pengaturan ini dapat diubah kapan saja melalui halaman Pengaturan di website.
            </p>

            <div className="field">
              <label htmlFor="setup-devname">
                Nama Perangkat di WhatsApp HP <span aria-hidden="true">*</span>
              </label>
              <span id="setup-devname-hint" className="hint">
                Ditampilkan pada menu <em>Perangkat Tertaut</em> di aplikasi WhatsApp (mis. Server Kantor, al-blaster).
              </span>
              <input
                id="setup-devname"
                name="wa_device_name"
                type="text"
                required
                maxLength={64}
                aria-describedby="setup-devname-hint"
                enterKeyHint="next"
                value={waDeviceName}
                onChange={(e) => setWaDeviceName(e.target.value)}
              />
            </div>

            <div className="form-grid">
              <div className="field">
                <label htmlFor="setup-cc">
                  Kode Negara Default <span aria-hidden="true">*</span>
                </label>
                <span className="hint">Konversi otomatis awalan 08xx (Indonesia: 62)</span>
                <input
                  id="setup-cc"
                  name="default_country_code"
                  type="text"
                  inputMode="numeric"
                  required
                  pattern="\d{1,4}"
                  value={countryCode}
                  onChange={(e) => setCountryCode(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="setup-tz">Zona Waktu (IANA)</label>
                <span className="hint">Acuan jam kirim aktif &amp; reset kuota harian</span>
                <select
                  id="setup-tz"
                  name="timezone"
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

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button type="submit" className="btn btn-primary">
                Lanjut ke Keamanan &amp; Anti-Ban &rarr;
              </button>
            </div>
          </form>
        ) : null}

        {step === 2 ? (
          <form className="form-stack" onSubmit={handleNextFromStep2}>
            <h2 ref={headingRef} tabIndex={-1} className="card-title" style={{ marginTop: '0.25rem' }}>
              Langkah 2: Keamanan Akses &amp; Profil Anti-Ban
            </h2>

            <fieldset className="form-stack">
              <legend>Master API Key (Akses Admin &amp; REST API)</legend>
              <div className="checkbox-row">
                <input
                  id="setup-protect"
                  type="checkbox"
                  checked={protectDashboard}
                  onChange={(e) => setProtectDashboard(e.target.checked)}
                />
                <label htmlFor="setup-protect">
                  Aktifkan Master API Key untuk melindungi Dashboard dan seluruh endpoint API
                </label>
              </div>

              {protectDashboard ? (
                <div className="field">
                  <label htmlFor="setup-apikey">Master API Key</label>
                  <span className="hint">
                    Otomatis disimpan di browser ini setelah setup selesai. Salin jika dibutuhkan di aplikasi lain.
                  </span>
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <input
                      id="setup-apikey"
                      type="text"
                      className="mono"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder="Klik Generate atau ketik kunci rahasia..."
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                    />
                    <button type="button" className="btn" onClick={generateMasterKey}>
                      Generate
                    </button>
                  </div>
                </div>
              ) : null}
            </fieldset>

            <fieldset className="form-stack">
              <legend>Profil Ritme Pengiriman Anti-Ban</legend>
              <div className="preset-grid">
                {(Object.keys(PRESETS) as AntiBanPreset[]).map((key) => {
                  const p = PRESETS[key];
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`preset-btn ${preset === key ? 'selected' : ''}`}
                      onClick={() => setPreset(key)}
                    >
                      <strong style={{ fontSize: '0.88rem' }}>{p.title}</strong>
                      <span className="hint">{p.desc}</span>
                    </button>
                  );
                })}
              </div>

              <div className="checkbox-row">
                <input
                  id="setup-hours"
                  type="checkbox"
                  checked={activeHoursEnabled}
                  onChange={(e) => setActiveHoursEnabled(e.target.checked)}
                />
                <label htmlFor="setup-hours">Batasi pengiriman blast pada jam aktif</label>
              </div>

              {activeHoursEnabled ? (
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="setup-hstart">Jam Mulai</label>
                    <input
                      id="setup-hstart"
                      type="time"
                      value={hourStart}
                      onChange={(e) => setHourStart(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="setup-hend">Jam Selesai</label>
                    <input
                      id="setup-hend"
                      type="time"
                      value={hourEnd}
                      onChange={(e) => setHourEnd(e.target.value)}
                    />
                  </div>
                </div>
              ) : null}

              <div className="checkbox-row">
                <input
                  id="setup-typing"
                  type="checkbox"
                  checked={simulateTyping}
                  onChange={(e) => setSimulateTyping(e.target.checked)}
                />
                <label htmlFor="setup-typing">
                  Aktifkan simulasi mengetik (&ldquo;typing...&rdquo;) sebelum mengirim pesan
                </label>
              </div>
            </fieldset>

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
              <button type="button" className="btn" onClick={() => setStep(1)}>
                &larr; Kembali
              </button>
              <button type="submit" className="btn btn-primary">
                Lanjut ke Akun WhatsApp &rarr;
              </button>
            </div>
          </form>
        ) : null}

        {step === 3 ? (
          <form className="form-stack" onSubmit={handleFinish}>
            <h2 ref={headingRef} tabIndex={-1} className="card-title" style={{ marginTop: '0.25rem' }}>
              Langkah 3: Akun WhatsApp Pertama (Opsional)
            </h2>
            <p className="card-subtitle" style={{ marginTop: '-0.6rem' }}>
              Buat slot perangkat WhatsApp pertama agar siap langsung ditautkan lewat QR / Pairing Code setelah setup selesai.
            </p>

            <div className="checkbox-row">
              <input
                id="setup-adddev"
                type="checkbox"
                checked={addFirstDevice}
                onChange={(e) => setAddFirstDevice(e.target.checked)}
              />
              <label htmlFor="setup-adddev">Langsung buat perangkat WhatsApp pertama sekarang</label>
            </div>

            {addFirstDevice ? (
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="setup-dev-label">Nama / Label Akun WA</label>
                  <input
                    id="setup-dev-label"
                    type="text"
                    value={firstDevLabel}
                    onChange={(e) => setFirstDevLabel(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="setup-dev-id">ID Perangkat</label>
                  <input
                    id="setup-dev-id"
                    type="text"
                    className="mono"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={firstDevId}
                    onChange={(e) => setFirstDevId(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="setup-dev-phone">Nomor HP Pairing Code (opsional)</label>
                  <span className="hint">Kosong = QR Code standar</span>
                  <input
                    id="setup-dev-phone"
                    type="text"
                    placeholder="081234567890"
                    value={firstDevPhone}
                    onChange={(e) => setFirstDevPhone(e.target.value)}
                  />
                </div>
              </div>
            ) : null}

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
              <button type="button" className="btn" onClick={() => setStep(2)}>
                &larr; Kembali
              </button>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Menyimpan Konfigurasi...' : 'Selesaikan Setup & Buka Dashboard'}
              </button>
            </div>
          </form>
        ) : null}
      </main>
    </div>
  );
}
