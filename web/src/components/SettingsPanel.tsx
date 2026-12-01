import { useEffect, useId, useState } from 'react';
import { api } from '../api';
import type { SettingsPublic } from '../types';
import { PasswordToggleButton } from './PasswordToggleButton';

interface SettingsPanelProps {
  settings: SettingsPublic | null;
  onSaved: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

const SETTINGS_SECTIONS = [
  { id: 'settings-gateway', title: 'Gateway Defaults', desc: 'Identity, fallback & webhook' },
  { id: 'settings-pacing', title: 'Delivery Pacing', desc: 'Delays, batches & daily quota' },
  { id: 'settings-schedule', title: 'Active Hours', desc: 'Time window & timezone' },
  { id: 'settings-safety', title: 'Safety & Retries', desc: 'Typing, checks & error guard' },
  { id: 'settings-security', title: 'Security', desc: 'Dashboard password' },
] as const;

export function SettingsPanel({ settings, onSaved, notify }: SettingsPanelProps) {
  const settingsFormId = useId();
  const [activeSection, setActiveSection] = useState<string>(SETTINGS_SECTIONS[0].id);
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
      notify('success', 'Settings saved');
      onSaved();
    } catch (err) {
      notify('error', 'Failed to save settings', err instanceof Error ? err.message : undefined);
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
      notify('error', 'New password must be at least 6 characters');
      return;
    }
    if (newPassword !== confirmNewPassword) {
      notify('error', 'Password confirmation does not match');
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
      notify('success', 'Dashboard password updated');
      onSaved();
    } catch (err) {
      notify('error', 'Failed to update password', err instanceof Error ? err.message : undefined);
    } finally {
      setSavingPwd(false);
    }
  };

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target.id) {
          setActiveSection(visible[0].target.id);
        }
      },
      { rootMargin: '-18% 0px -68% 0px', threshold: 0 },
    );
    for (const sec of SETTINGS_SECTIONS) {
      const el = document.getElementById(sec.id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, []);

  const jumpToSection = (sectionId: string) => {
    setActiveSection(sectionId);
    document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="form-stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">
            Configure gateway defaults, delivery pacing, active hours, and security.
          </p>
        </div>
        <button
          type="submit"
          form={settingsFormId}
          className="btn btn-primary"
          disabled={saving}
        >
          {saving ? 'Saving...' : 'Save Settings'}
        </button>
      </div>

      <div className="settings-shell">
        <nav className="settings-nav" aria-label="Settings categories">
          {SETTINGS_SECTIONS.map((sec) => (
            <button
              key={sec.id}
              type="button"
              className={`settings-nav-btn ${activeSection === sec.id ? 'active' : ''}`}
              aria-current={activeSection === sec.id ? 'location' : undefined}
              onClick={() => jumpToSection(sec.id)}
            >
              <span className="settings-nav-title">{sec.title}</span>
              <span className="hint">{sec.desc}</span>
            </button>
          ))}
        </nav>

        <div className="settings-content">
          <form
            id={settingsFormId}
            className="form-stack"
            onSubmit={handleSave}
            noValidate
          >
            <section id="settings-gateway" className="card form-stack settings-section">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Gateway Defaults</h2>
                  <p className="card-subtitle">
                    WhatsApp linked-device label, request fallbacks, and webhook timeout.
                  </p>
                </div>
              </div>

              <div className="settings-grid-2">
                <div className="field">
                  <label htmlFor="st-wa-name">Device Name in WhatsApp</label>
                  <input
                    id="st-wa-name"
                    type="text"
                    required
                    maxLength={64}
                    value={waDeviceName}
                    onChange={(e) => setWaDeviceName(e.target.value)}
                  />
                  <span className="hint">Shown under Linked Devices on WhatsApp.</span>
                </div>

                <div className="field">
                  <label htmlFor="st-dev-id">Default Device ID (optional)</label>
                  <input
                    id="st-dev-id"
                    type="text"
                    placeholder="Auto / first healthy device"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={defaultDev}
                    onChange={(e) => setDefaultDev(e.target.value)}
                  />
                  <span className="hint">Fallback when omitted in API requests.</span>
                </div>

                <div className="field">
                  <label htmlFor="st-cc">Default Country Code</label>
                  <input
                    id="st-cc"
                    type="text"
                    inputMode="numeric"
                    required
                    value={countryCode}
                    onChange={(e) => setCountryCode(e.target.value)}
                  />
                  <span className="hint">Normalizes leading 0 numbers (e.g. 62).</span>
                </div>

                <div className="field">
                  <label htmlFor="st-wh-to">Webhook Timeout (seconds)</label>
                  <input
                    id="st-wh-to"
                    type="number"
                    min={3}
                    max={60}
                    required
                    value={webhookTimeoutSec}
                    onChange={(e) => setWebhookTimeoutSec(Number(e.target.value))}
                  />
                  <span className="hint">Allowed range: 3–60 seconds.</span>
                </div>
              </div>
            </section>

            <section id="settings-pacing" className="card form-stack settings-section">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Delivery Pacing &amp; Quota</h2>
                  <p className="card-subtitle">
                    Randomized send delays, batch cooldowns, and daily per-device caps.
                  </p>
                </div>
              </div>

              <div className="settings-grid-2">
                <div className="field">
                  <label htmlFor="st-dmin">Min Delay Between Messages (ms)</label>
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
                  <label htmlFor="st-dmax">Max Delay Between Messages (ms)</label>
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
                  <label htmlFor="st-cdmin">Min Batch Cooldown (seconds)</label>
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
                  <label htmlFor="st-cdmax">Max Batch Cooldown (seconds)</label>
                  <input
                    id="st-cdmax"
                    type="number"
                    min={5}
                    required
                    value={cdMaxSec}
                    onChange={(e) => setCdMaxSec(Number(e.target.value))}
                  />
                </div>

                <div className="field">
                  <label htmlFor="st-bsize">Batch Size</label>
                  <input
                    id="st-bsize"
                    type="number"
                    min={0}
                    required
                    value={batchSize}
                    onChange={(e) => setBatchSize(Number(e.target.value))}
                  />
                  <span className="hint">Messages sent before taking a cooldown (0 = off).</span>
                </div>

                <div className="field">
                  <label htmlFor="st-cap">Daily Quota per Device</label>
                  <input
                    id="st-cap"
                    type="number"
                    min={0}
                    required
                    value={dailyCap}
                    onChange={(e) => setDailyCap(Number(e.target.value))}
                  />
                  <span className="hint">Maximum messages per device per day (0 = unlimited).</span>
                </div>
              </div>
            </section>

            <section id="settings-schedule" className="card form-stack settings-section">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Active Sending Hours</h2>
                  <p className="card-subtitle">
                    Control when bulk campaigns are allowed to dispatch messages.
                  </p>
                </div>
              </div>

              <label className="setting-toggle-card" htmlFor="st-ah-en">
                <input
                  id="st-ah-en"
                  type="checkbox"
                  checked={activeHours}
                  onChange={(e) => setActiveHours(e.target.checked)}
                />
                <span>
                  <span className="setting-toggle-title">
                    Restrict bulk campaigns to active sending hours
                  </span>
                  <span className="hint">
                    Queued campaign jobs wait until the next open window outside these hours.
                  </span>
                </span>
              </label>

              <div className="settings-grid-3">
                <div className="field">
                  <label htmlFor="st-hstart">Start Time</label>
                  <input
                    id="st-hstart"
                    type="time"
                    value={hourStart}
                    onChange={(e) => setHourStart(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="st-hend">End Time</label>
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

              <label className="setting-toggle-card" htmlFor="st-hp-bypass">
                <input
                  id="st-hp-bypass"
                  type="checkbox"
                  checked={highPrioBypass}
                  onChange={(e) => setHighPrioBypass(e.target.checked)}
                />
                <span>
                  <span className="setting-toggle-title">
                    Allow Urgent/OTP messages (priority &ge; 10) to bypass active hours
                  </span>
                  <span className="hint">
                    Keeps transactional alerts &amp; OTPs instant 24/7 even when campaigns pause overnight.
                  </span>
                </span>
              </label>
            </section>

            <section id="settings-safety" className="card form-stack settings-section">
              <div className="card-header">
                <div>
                  <h2 className="card-title">Anti-Ban &amp; Reliability</h2>
                  <p className="card-subtitle">
                    Human-like sending behavior, pre-send verification, and error thresholds.
                  </p>
                </div>
              </div>

              <div className="settings-grid-2">
                <div className="field">
                  <label htmlFor="st-retries">Max Retry Attempts</label>
                  <input
                    id="st-retries"
                    type="number"
                    min={1}
                    max={10}
                    value={maxRetries}
                    onChange={(e) => setMaxRetries(Number(e.target.value))}
                  />
                  <span className="hint">Retries on transient send failures (1–10).</span>
                </div>

                <div className="field">
                  <label htmlFor="st-err-th">Auto-Cooldown After Consecutive Errors</label>
                  <input
                    id="st-err-th"
                    type="number"
                    min={0}
                    max={50}
                    value={autoPauseThreshold}
                    onChange={(e) => setAutoPauseThreshold(Number(e.target.value))}
                  />
                  <span className="hint">Pauses device temporarily after N errors in a row (0 = off).</span>
                </div>
              </div>

              <label className="setting-toggle-card" htmlFor="st-typing">
                <input
                  id="st-typing"
                  type="checkbox"
                  checked={simulateTyping}
                  onChange={(e) => setSimulateTyping(e.target.checked)}
                />
                <span>
                  <span className="setting-toggle-title">
                    Simulate typing indicator (&ldquo;typing...&rdquo;) for 1–2.4s before sending
                  </span>
                  <span className="hint">Adds natural presence activity prior to message delivery.</span>
                </span>
              </label>

              <label className="setting-toggle-card" htmlFor="st-check">
                <input
                  id="st-check"
                  type="checkbox"
                  checked={checkNumber}
                  onChange={(e) => setCheckNumber(e.target.checked)}
                />
                <span>
                  <span className="setting-toggle-title">
                    Verify recipient is registered on WhatsApp before sending
                  </span>
                  <span className="hint">Skips invalid numbers before attempting delivery.</span>
                </span>
              </label>
            </section>

            <div className="settings-save-bar">
              <span className="hint">
                Applies to Gateway Defaults, Delivery Pacing, Active Hours, and Anti-Ban settings.
              </span>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Saving...' : 'Save All Settings'}
              </button>
            </div>
          </form>

          <section id="settings-security" className="card form-stack settings-section">
            <div className="card-header">
              <div>
                <h2 className="card-title">Dashboard Password</h2>
                <p className="card-subtitle">
                  {settings?.has_admin_password
                    ? 'Update your dashboard sign-in password.'
                    : 'Set a password to protect dashboard access.'}
                </p>
              </div>
            </div>

            <form className="form-stack" onSubmit={handlePasswordChange} noValidate>
              <div className="settings-grid-2">
                {settings?.has_admin_password ? (
                  <div className="field" style={{ gridColumn: '1 / -1' }}>
                    <label htmlFor="st-cur-pwd">Current Password</label>
                    <div className="password-row">
                      <input
                        id="st-cur-pwd"
                        type={showCurrentPwd ? 'text' : 'password'}
                        autoComplete="current-password"
                        required
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                      />
                      <PasswordToggleButton
                        visible={showCurrentPwd}
                        onToggle={() => setShowCurrentPwd((v) => !v)}
                      />
                    </div>
                  </div>
                ) : null}

                <div className="field">
                  <label htmlFor="st-new-pwd">New Dashboard Password</label>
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
                    <PasswordToggleButton
                      visible={showNewPwd}
                      onToggle={() => setShowNewPwd((v) => !v)}
                    />
                  </div>
                </div>

                <div className="field">
                  <label htmlFor="st-cnf-pwd">Confirm New Password</label>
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

              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button type="submit" className="btn btn-primary" disabled={savingPwd}>
                  {savingPwd ? 'Updating Password...' : 'Save Dashboard Password'}
                </button>
              </div>
            </form>
          </section>
        </div>
      </div>
    </div>
  );
}
