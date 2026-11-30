import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { CreatedApiKeyResponse, SettingsPublic } from '../types';
import { BrandLogo } from './BrandLogo';

interface SetupWizardProps {
  defaults: SettingsPublic | null;
  onCompleted: (result: {
    firstDeviceCreated: boolean;
    initialApiKey: CreatedApiKeyResponse | null;
  }) => void;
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
    title: 'Conservative (New Number)',
    desc: 'Delay 7–18s · Batch 10 · Max 100/day',
    delayMin: 7000,
    delayMax: 18000,
    batchSize: 10,
    cdMin: 120,
    cdMax: 240,
    dailyCap: 100,
  },
  balanced: {
    title: 'Balanced (Recommended)',
    desc: 'Delay 4–12s · Batch 20 · Max 250/day',
    delayMin: 4000,
    delayMax: 12000,
    batchSize: 20,
    cdMin: 90,
    cdMax: 180,
    dailyCap: 250,
  },
  fast: {
    title: 'Fast (Warm / Verified Account)',
    desc: 'Delay 1.5–4s · Batch 40 · Max 600/day',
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
  const [timezone, setTimezone] = useState(defaults?.timezone || 'UTC');

  const [adminPassword, setAdminPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [showConfirmPwd, setShowConfirmPwd] = useState(false);

  const [preset, setPreset] = useState<AntiBanPreset>('balanced');
  const [activeHoursEnabled, setActiveHoursEnabled] = useState(true);
  const [hourStart, setHourStart] = useState('08:00');
  const [hourEnd, setHourEnd] = useState('21:00');
  const [simulateTyping, setSimulateTyping] = useState(true);

  const [addFirstDevice, setAddFirstDevice] = useState(true);
  const [firstDevLabel, setFirstDevLabel] = useState('Primary WA');
  const [firstDevId, setFirstDevId] = useState('wa-primary');
  const [firstDevPhone, setFirstDevPhone] = useState('');

  const [createFirstApiKey, setCreateFirstApiKey] = useState(true);
  const [firstApiKeyName, setFirstApiKeyName] = useState('Primary Backend');

  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!defaults) return;
    setWaDeviceName(defaults.wa_device_name || 'al-blaster');
    setCountryCode(defaults.default_country_code || '62');
    setTimezone(defaults.timezone || 'UTC');
  }, [defaults]);

  useEffect(() => {
    headingRef.current?.focus();
  }, [step]);

  const handleNextFromStep1 = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.querySelector<HTMLElement>(':invalid')?.focus();
      return;
    }
    if (!waDeviceName.trim()) {
      notify('error', 'Gateway name is required');
      return;
    }
    setStep(2);
  };

  const handleNextFromStep2 = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.querySelector<HTMLElement>(':invalid')?.focus();
      return;
    }
    if (adminPassword.length < 6) {
      notify('error', 'Dashboard password must be at least 6 characters');
      return;
    }
    if (adminPassword !== confirmPassword) {
      notify('error', 'Password confirmation does not match');
      return;
    }
    setStep(3);
  };

  const handleFinish = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (adminPassword.length < 6 || adminPassword !== confirmPassword) {
      notify('error', 'Please review your dashboard password in Step 2');
      setStep(2);
      return;
    }

    setSubmitting(true);
    const chosen = PRESETS[preset];

    try {
      const setupRes = await api.completeSetup({
        admin_password: adminPassword,
        wa_device_name: waDeviceName.trim(),
        default_country_code: countryCode.trim(),
        timezone: timezone.trim(),
        initial_api_key_name: createFirstApiKey ? firstApiKeyName.trim() || undefined : undefined,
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

      let deviceCreated = false;
      if (addFirstDevice) {
        await api.createDevice({
          id: firstDevId.trim() || undefined,
          label: firstDevLabel.trim() || 'Primary WA',
          phone_number: firstDevPhone.trim() || undefined,
          auto_connect: true,
        });
        deviceCreated = true;
      }

      notify(
        'success',
        'Initial setup complete',
        setupRes.initial_api_key
          ? 'Dashboard password is active and your first API Key has been created.'
          : deviceCreated
            ? 'Scan the QR Code or enter the Pairing Code to link your first WhatsApp account.'
            : 'Dashboard is ready.',
      );
      onCompleted({
        firstDeviceCreated: deviceCreated,
        initialApiKey: setupRes.initial_api_key ?? null,
      });
    } catch (err) {
      notify('error', 'Failed to save setup', err instanceof Error ? err.message : undefined);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="setup-shell">
      <main className="setup-card form-stack">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap' }}>
          <div className="brand">
            <BrandLogo size={44} />
            <div>
              <h1 style={{ margin: 0, fontSize: '1.2rem' }}>Welcome to al-blaster</h1>
              <p className="card-subtitle">
                Initial configuration for your standalone WhatsApp Gateway — no manual <code>.env</code> editing required
              </p>
            </div>
          </div>
          <span className="status-pill coral">Pure Rust · First Run</span>
        </div>

        <nav aria-label="Initial setup progress">
          <ol className="stepper-list">
            <li
              className={`step-pill ${step === 1 ? 'active' : step > 1 ? 'done' : ''}`}
              aria-current={step === 1 ? 'step' : undefined}
            >
              <strong>1. Gateway Identity</strong>
            </li>
            <li
              className={`step-pill ${step === 2 ? 'active' : step > 2 ? 'done' : ''}`}
              aria-current={step === 2 ? 'step' : undefined}
            >
              <strong>2. Password &amp; Anti-Ban</strong>
            </li>
            <li
              className={`step-pill ${step === 3 ? 'active' : ''}`}
              aria-current={step === 3 ? 'step' : undefined}
            >
              <strong>3. WA Device &amp; API Key</strong>
            </li>
          </ol>
        </nav>

        {step === 1 ? (
          <form className="form-stack" onSubmit={handleNextFromStep1} noValidate>
            <h2 ref={headingRef} tabIndex={-1} className="card-title" style={{ marginTop: '0.25rem' }}>
              Step 1: Gateway Identity &amp; Phone Format
            </h2>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="setup-name">Device Name in WhatsApp Mobile</label>
                <span className="hint">Shown under Linked Devices in your WhatsApp app</span>
                <input
                  id="setup-name"
                  type="text"
                  required
                  maxLength={64}
                  value={waDeviceName}
                  onChange={(e) => setWaDeviceName(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="setup-cc">Default Country Code</label>
                <span className="hint">Used to normalize local numbers starting with 0 (e.g. 1, 44, 62)</span>
                <input
                  id="setup-cc"
                  type="text"
                  inputMode="numeric"
                  required
                  value={countryCode}
                  onChange={(e) => setCountryCode(e.target.value)}
                />
              </div>

              <div className="field">
                <label htmlFor="setup-tz">Timezone (IANA)</label>
                <span className="hint">Used for active sending hours &amp; daily quotas</span>
                <select
                  id="setup-tz"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                >
                  <option value="UTC">UTC</option>
                  <option value="America/New_York">America/New_York (ET)</option>
                  <option value="America/Chicago">America/Chicago (CT)</option>
                  <option value="America/Los_Angeles">America/Los_Angeles (PT)</option>
                  <option value="Europe/London">Europe/London (GMT/BST)</option>
                  <option value="Europe/Berlin">Europe/Berlin (CET)</option>
                  <option value="Asia/Dubai">Asia/Dubai (GST)</option>
                  <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
                  <option value="Asia/Jakarta">Asia/Jakarta (WIB)</option>
                  <option value="Asia/Singapore">Asia/Singapore (SGT)</option>
                  <option value="Asia/Tokyo">Asia/Tokyo (JST)</option>
                  <option value="Australia/Sydney">Australia/Sydney (AEST)</option>
                </select>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '0.5rem' }}>
              <button type="submit" className="btn btn-primary">
                Next: Dashboard Password &rarr;
              </button>
            </div>
          </form>
        ) : null}

        {step === 2 ? (
          <form className="form-stack" onSubmit={handleNextFromStep2} noValidate>
            <h2 ref={headingRef} tabIndex={-1} className="card-title" style={{ marginTop: '0.25rem' }}>
              Step 2: Create Dashboard Login Password &amp; Anti-Ban Profile
            </h2>

            <fieldset className="form-stack">
              <legend>Web Dashboard Admin Password</legend>
              <p className="hint" style={{ margin: 0 }}>
                This password is used exclusively to sign into the Web Dashboard. REST API integrations use separate{' '}
                <strong>API Keys</strong> that you can create and scope anytime.
              </p>

              <div className="form-grid">
                <div className="field">
                  <label htmlFor="setup-pwd">New Dashboard Password</label>
                  <span className="hint">Minimum 6 characters (mix of letters &amp; numbers recommended)</span>
                  <div className="password-row">
                    <input
                      id="setup-pwd"
                      type={showPwd ? 'text' : 'password'}
                      autoComplete="new-password"
                      minLength={6}
                      maxLength={128}
                      required
                      value={adminPassword}
                      onChange={(e) => setAdminPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-pressed={showPwd}
                      aria-label={showPwd ? 'Hide password' : 'Show password'}
                      onClick={() => setShowPwd((v) => !v)}
                    >
                      {showPwd ? 'Hide' : 'Show'}
                    </button>
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="setup-pwd2">Confirm Dashboard Password</label>
                  <span className="hint">Make sure both passwords match</span>
                  <div className="password-row">
                    <input
                      id="setup-pwd2"
                      type={showConfirmPwd ? 'text' : 'password'}
                      autoComplete="new-password"
                      minLength={6}
                      maxLength={128}
                      required
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-pressed={showConfirmPwd}
                      aria-label={showConfirmPwd ? 'Hide confirm password' : 'Show confirm password'}
                      onClick={() => setShowConfirmPwd((v) => !v)}
                    >
                      {showConfirmPwd ? 'Hide' : 'Show'}
                    </button>
                  </div>
                </div>
              </div>
            </fieldset>

            <fieldset className="form-stack">
              <legend>Anti-Ban Pacing Profile</legend>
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
                <label htmlFor="setup-hours">Restrict bulk blasts to active sending hours</label>
              </div>

              {activeHoursEnabled ? (
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="setup-hstart">Start Time</label>
                    <input
                      id="setup-hstart"
                      type="time"
                      value={hourStart}
                      onChange={(e) => setHourStart(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="setup-hend">End Time</label>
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
                  Enable typing simulation (&ldquo;typing...&rdquo;) before sending messages
                </label>
              </div>
            </fieldset>

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
              <button type="button" className="btn" onClick={() => setStep(1)}>
                &larr; Back
              </button>
              <button type="submit" className="btn btn-primary">
                Next: WA Device &amp; API Key &rarr;
              </button>
            </div>
          </form>
        ) : null}

        {step === 3 ? (
          <form className="form-stack" onSubmit={handleFinish}>
            <h2 ref={headingRef} tabIndex={-1} className="card-title" style={{ marginTop: '0.25rem' }}>
              Step 3: First WhatsApp Account &amp; Initial API Key (Optional)
            </h2>
            <p className="card-subtitle" style={{ marginTop: '-0.6rem' }}>
              You can also add or manage WhatsApp accounts and multiple API Keys anytime from the dashboard.
            </p>

            <fieldset className="form-stack">
              <legend>First WhatsApp Account</legend>
              <div className="checkbox-row">
                <input
                  id="setup-adddev"
                  type="checkbox"
                  checked={addFirstDevice}
                  onChange={(e) => setAddFirstDevice(e.target.checked)}
                />
                <label htmlFor="setup-adddev">Create my first WhatsApp device slot now</label>
              </div>

              {addFirstDevice ? (
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="setup-dev-label">WA Account Label / Name</label>
                    <input
                      id="setup-dev-label"
                      type="text"
                      value={firstDevLabel}
                      onChange={(e) => setFirstDevLabel(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="setup-dev-id">Device ID</label>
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
                    <label htmlFor="setup-dev-phone">Phone Number for Pairing Code (optional)</label>
                    <span className="hint">Leave blank to use standard QR Code</span>
                    <input
                      id="setup-dev-phone"
                      type="text"
                      placeholder="15550101234"
                      value={firstDevPhone}
                      onChange={(e) => setFirstDevPhone(e.target.value)}
                    />
                  </div>
                </div>
              ) : null}
            </fieldset>

            <fieldset className="form-stack">
              <legend>First API Key for REST API Integration</legend>
              <div className="checkbox-row">
                <input
                  id="setup-addkey"
                  type="checkbox"
                  checked={createFirstApiKey}
                  onChange={(e) => setCreateFirstApiKey(e.target.checked)}
                />
                <label htmlFor="setup-addkey">
                  Generate 1 Full API (Master) Key after setup completes
                </label>
              </div>

              {createFirstApiKey ? (
                <div className="field">
                  <label htmlFor="setup-key-name">API Key Name</label>
                  <input
                    id="setup-key-name"
                    type="text"
                    maxLength={80}
                    value={firstApiKeyName}
                    onChange={(e) => setFirstApiKeyName(e.target.value)}
                  />
                </div>
              ) : null}
            </fieldset>

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
              <button type="button" className="btn" onClick={() => setStep(2)}>
                &larr; Back
              </button>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Saving Configuration...' : 'Finish Setup & Open Dashboard'}
              </button>
            </div>
          </form>
        ) : null}
      </main>
    </div>
  );
}
