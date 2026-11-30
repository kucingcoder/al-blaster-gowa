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
      notify('success', 'Settings saved', 'All configuration changes are persisted to SQLite.');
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

  return (
    <div className="form-stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Gateway &amp; Anti-Ban Settings</h1>
          <p className="page-subtitle">
            All configuration is managed in the Web Dashboard and persisted in SQLite — no need to edit <code>.env</code> files.
          </p>
        </div>
      </div>

      <form className="two-col-grid" onSubmit={handleSave} noValidate>
        <div className="form-stack">
          <section className="card form-stack">
            <div>
              <h2 className="card-title">WhatsApp Gateway &amp; Identity</h2>
              <p className="card-subtitle">Device display name in WhatsApp mobile and default sender routing.</p>
            </div>

            <div className="field">
              <label htmlFor="st-wa-name">Gateway Device Name in WhatsApp Mobile</label>
              <span className="hint">
                Shown under <em>Linked Devices</em> on future QR / Pairing Code links.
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
                <label htmlFor="st-dev-id">Default Device ID / Sender Number (optional)</label>
                <span className="hint">
                  Default device ID or WA phone number when an API request omits <code>device_id</code>.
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
                <label htmlFor="st-cc">Default Country Code</label>
                <span className="hint">Used to normalize local numbers starting with 0 (e.g. 1, 44, 62)</span>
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
              <label htmlFor="st-wh-to">Webhook Delivery Timeout (seconds)</label>
              <span className="hint">HTTP POST timeout for incoming webhook forwarding (3–60 seconds)</span>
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
              <h2 className="card-title">Multi-Key REST API Access</h2>
              <p className="card-subtitle">
                API keys are managed under <strong>API Keys</strong> (supporting multiple full-access or device-scoped tokens).
              </p>
            </div>
            <p className="hint" style={{ margin: 0 }}>
              API Keys only authenticate REST API calls (<code>X-API-Key</code> / <code>Authorization: Bearer</code>) and cannot be used to sign into the Web Dashboard.
            </p>
          </section>
        </div>

        <section className="card form-stack">
          <div>
            <h2 className="card-title">Smart Anti-Ban Engine</h2>
            <p className="card-subtitle">Shape outbound pacing to mimic natural human messaging behavior.</p>
          </div>

          <div className="form-grid">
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
              <label htmlFor="st-bsize">Batch Size (messages before cooldown)</label>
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
              <label htmlFor="st-cap">Daily Quota per Device (0 = unlimited)</label>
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
          </div>

          <fieldset className="form-stack">
            <legend>Active Sending Hours &amp; Timezone</legend>
            <div className="checkbox-row">
              <input
                id="st-ah-en"
                type="checkbox"
                checked={activeHours}
                onChange={(e) => setActiveHours(e.target.checked)}
              />
              <label htmlFor="st-ah-en">Restrict bulk campaigns to active sending hours</label>
            </div>

            <div className="form-grid">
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
          </fieldset>

          <div className="form-grid">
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
              Allow Urgent/OTP messages (priority &ge; 10) to bypass active hours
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
              Simulate typing indicator (&ldquo;typing...&rdquo;) for 1–2.4s before sending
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
              Verify recipient is registered on WhatsApp before sending
            </label>
          </div>

          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving...' : 'Save All Settings'}
          </button>
        </section>
      </form>

      <section className="card form-stack">
        <div>
          <h2 className="card-title">Web Dashboard Admin Password</h2>
          <p className="card-subtitle">
            {settings?.has_admin_password
              ? 'Change the password required to sign into the Web Dashboard.'
              : 'No dashboard password set yet! Create one now to lock Web Dashboard access.'}
          </p>
        </div>

        <form className="form-stack" onSubmit={handlePasswordChange} noValidate>
          <div className="form-grid">
            {settings?.has_admin_password ? (
              <div className="field">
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
                  <button
                    type="button"
                    className="btn btn-sm"
                    aria-pressed={showCurrentPwd}
                    onClick={() => setShowCurrentPwd((v) => !v)}
                  >
                    {showCurrentPwd ? 'Hide' : 'Show'}
                  </button>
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
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-pressed={showNewPwd}
                  onClick={() => setShowNewPwd((v) => !v)}
                >
                  {showNewPwd ? 'Hide' : 'Show'}
                </button>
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

          <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
            <button type="submit" className="btn btn-primary" disabled={savingPwd}>
              {savingPwd ? 'Updating Password...' : 'Save Dashboard Password'}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
