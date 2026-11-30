import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { SettingsPublic } from '../types';
import { BrandLogo } from './BrandLogo';
import { PasswordToggleButton } from './PasswordToggleButton';

interface SetupWizardProps {
  defaults: SettingsPublic | null;
  onCompleted: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

type PacingPreset = 'safe' | 'balanced' | 'fast';

const PRESETS: Record<
  PacingPreset,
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
    title: 'Conservative',
    desc: '7–18s delay · 100/day · New numbers',
    delayMin: 7000,
    delayMax: 18000,
    batchSize: 10,
    cdMin: 120,
    cdMax: 240,
    dailyCap: 100,
  },
  balanced: {
    title: 'Balanced (Recommended)',
    desc: '4–12s delay · 250/day · Standard',
    delayMin: 4000,
    delayMax: 12000,
    batchSize: 20,
    cdMin: 90,
    cdMax: 180,
    dailyCap: 250,
  },
  fast: {
    title: 'Fast',
    desc: '1.5–4s delay · 600/day · Warm accounts',
    delayMin: 1500,
    delayMax: 4000,
    batchSize: 40,
    cdMin: 45,
    cdMax: 90,
    dailyCap: 600,
  },
};

export function SetupWizard({ defaults, onCompleted, notify }: SetupWizardProps) {
  const [step, setStep] = useState<1 | 2>(1);
  const hasTransitionedRef = useRef(false);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const pwdInputRef = useRef<HTMLInputElement>(null);

  const [waDeviceName, setWaDeviceName] = useState(defaults?.wa_device_name || 'al-blaster');
  const [countryCode, setCountryCode] = useState(defaults?.default_country_code || '62');
  const [timezone, setTimezone] = useState(defaults?.timezone || 'UTC');

  const [adminPassword, setAdminPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [showConfirmPwd, setShowConfirmPwd] = useState(false);

  const [preset, setPreset] = useState<PacingPreset>('balanced');
  const [activeHoursEnabled, setActiveHoursEnabled] = useState(false);
  const [hourStart, setHourStart] = useState('08:00');
  const [hourEnd, setHourEnd] = useState('21:00');
  const [simulateTyping, setSimulateTyping] = useState(true);

  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!defaults) return;
    setWaDeviceName(defaults.wa_device_name || 'al-blaster');
    setCountryCode(defaults.default_country_code || '62');
    setTimezone(defaults.timezone || 'UTC');
  }, [defaults]);

  useEffect(() => {
    if (!hasTransitionedRef.current) {
      hasTransitionedRef.current = true;
      return;
    }
    if (step === 2) {
      pwdInputRef.current?.focus();
    } else {
      nameInputRef.current?.focus();
    }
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

  const handleFinish = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!e.currentTarget.checkValidity()) {
      e.currentTarget.querySelector<HTMLElement>(':invalid')?.focus();
      return;
    }
    if (adminPassword.length < 6) {
      notify('error', 'Password must be at least 6 characters');
      return;
    }
    if (adminPassword !== confirmPassword) {
      notify('error', 'Password confirmation does not match');
      return;
    }

    setSubmitting(true);
    const chosen = PRESETS[preset];

    try {
      await api.completeSetup({
        admin_password: adminPassword,
        wa_device_name: waDeviceName.trim(),
        default_country_code: countryCode.trim(),
        timezone: timezone.trim(),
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

      notify('success', 'Setup complete', 'Your dashboard is ready.');
      onCompleted();
    } catch (err) {
      notify('error', 'Failed to save setup', err instanceof Error ? err.message : undefined);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="setup-shell">
      <main className="setup-card form-stack">
        <div className="brand">
          <BrandLogo size={42} />
          <div>
            <h1 style={{ margin: 0, fontSize: '1.2rem' }}>al-blaster</h1>
            <p className="card-subtitle">Initial setup</p>
          </div>
        </div>

        <div className="illu-frame">
          <img
            src="/illu-gateway.webp"
            alt=""
            width={720}
            height={402}
            decoding="async"
            className="illu-banner"
          />
        </div>

        <nav aria-label="Setup steps">
          <ol className="stepper-list">
            <li
              className={`step-pill ${step === 1 ? 'active' : 'done'}`}
              aria-current={step === 1 ? 'step' : undefined}
            >
              <strong>1. Gateway</strong>
            </li>
            <li
              className={`step-pill ${step === 2 ? 'active' : ''}`}
              aria-current={step === 2 ? 'step' : undefined}
            >
              <strong>2. Security &amp; Pacing</strong>
            </li>
          </ol>
        </nav>

        {step === 1 ? (
          <form className="form-stack" onSubmit={handleNextFromStep1} noValidate>
            <h2 className="card-title" style={{ marginTop: '0.25rem' }}>
              Gateway basics
            </h2>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="setup-name">Device Name</label>
                <span className="hint">Shown in WhatsApp Linked Devices</span>
                <input
                  ref={nameInputRef}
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
                <span className="hint">Normalizes leading 0 numbers (e.g. 62)</span>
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
                <label htmlFor="setup-tz">Timezone</label>
                <span className="hint">Used for active hours and daily limits</span>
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

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '0.25rem' }}>
              <button type="submit" className="btn btn-primary">
                Continue
              </button>
            </div>
          </form>
        ) : null}

        {step === 2 ? (
          <form className="form-stack" onSubmit={handleFinish} noValidate>
            <h2 className="card-title" style={{ marginTop: '0.25rem' }}>
              Password &amp; delivery pacing
            </h2>

            <fieldset className="form-stack">
              <legend>Dashboard Password</legend>
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="setup-pwd">Password</label>
                  <span className="hint">Minimum 6 characters</span>
                  <div className="password-row">
                    <input
                      ref={pwdInputRef}
                      id="setup-pwd"
                      type={showPwd ? 'text' : 'password'}
                      autoComplete="new-password"
                      minLength={6}
                      maxLength={128}
                      required
                      value={adminPassword}
                      onChange={(e) => setAdminPassword(e.target.value)}
                    />
                    <PasswordToggleButton
                      visible={showPwd}
                      onToggle={() => setShowPwd((v) => !v)}
                    />
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="setup-pwd2">Confirm Password</label>
                  <span className="hint">Re-enter password</span>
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
                    <PasswordToggleButton
                      visible={showConfirmPwd}
                      label={showConfirmPwd ? 'Hide confirm password' : 'Show confirm password'}
                      onToggle={() => setShowConfirmPwd((v) => !v)}
                    />
                  </div>
                </div>
              </div>
            </fieldset>

            <fieldset className="form-stack">
              <legend>Delivery Pacing</legend>
              <div className="preset-grid">
                {(Object.keys(PRESETS) as PacingPreset[]).map((key) => {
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
                  id="setup-typing"
                  type="checkbox"
                  checked={simulateTyping}
                  onChange={(e) => setSimulateTyping(e.target.checked)}
                />
                <label htmlFor="setup-typing">Simulate typing indicator before sending</label>
              </div>

              <div className="checkbox-row">
                <input
                  id="setup-hours"
                  type="checkbox"
                  checked={activeHoursEnabled}
                  onChange={(e) => setActiveHoursEnabled(e.target.checked)}
                />
                <label htmlFor="setup-hours">Send campaigns only during active hours</label>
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
            </fieldset>

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem' }}>
              <button type="button" className="btn" onClick={() => setStep(1)}>
                Back
              </button>
              <button type="submit" className="btn btn-primary" disabled={submitting}>
                {submitting ? 'Saving...' : 'Complete Setup'}
              </button>
            </div>
          </form>
        ) : null}
      </main>
    </div>
  );
}
