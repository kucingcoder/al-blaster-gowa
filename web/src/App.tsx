import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, subscribeEvents } from './api';
import { ApiDocsPanel } from './components/ApiDocsPanel';
import { ApiKeysPanel } from './components/ApiKeysPanel';
import { BrandLogo } from './components/BrandLogo';
import { CampaignsPanel } from './components/CampaignsPanel';
import { DevicesPanel } from './components/DevicesPanel';
import { LogsPanel } from './components/LogsPanel';
import { OverviewPanel } from './components/OverviewPanel';
import { PasswordToggleButton } from './components/PasswordToggleButton';
import { QueuePanel } from './components/QueuePanel';
import { QuickSendModal } from './components/QuickSendModal';
import { ScheduledMessagesPanel } from './components/ScheduledMessagesPanel';
import { SettingsPanel } from './components/SettingsPanel';
import { SetupWizard } from './components/SetupWizard';
import { ToastRegion } from './components/ToastRegion';
import { UpdateModal } from './components/UpdateModal';
import type {
  ApiKeyItem,
  DashboardStats,
  Device,
  Message,
  PairingSnapshot,
  SettingsPublic,
  ToastItem,
  UpdateStatus,
} from './types';

type TabKey =
  | 'overview'
  | 'queue'
  | 'scheduled'
  | 'campaigns'
  | 'devices'
  | 'logs'
  | 'api_keys'
  | 'settings'
  | 'docs';

export function App() {
  const searchRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<TabKey>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [theme, setTheme] = useState<'auto' | 'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem('al_blaster_theme');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // ignore
    }
    return 'auto';
  });

  const [bootLoading, setBootLoading] = useState(true);
  const [setupCompleted, setSetupCompleted] = useState(true);
  const [setupDefaults, setSetupDefaults] = useState<SettingsPublic | null>(null);

  const [authNeeded, setAuthNeeded] = useState(false);
  const [passwordRequired, setPasswordRequired] = useState(true);
  const [gatewayName, setGatewayName] = useState('al-blaster');
  const [authError, setAuthError] = useState('');
  const [passwordDraft, setPasswordDraft] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [loggingIn, setLoggingIn] = useState(false);

  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [settings, setSettings] = useState<SettingsPublic | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [apiKeys, setApiKeys] = useState<ApiKeyItem[]>([]);
  const [recentMessages, setRecentMessages] = useState<Message[]>([]);

  const [queueTick, setQueueTick] = useState(0);
  const [scheduledTick, setScheduledTick] = useState(0);
  const [campaignsTick, setCampaignsTick] = useState(0);
  const [logsTick, setLogsTick] = useState(0);
  const [keysTick, setKeysTick] = useState(0);

  const [searchQuery, setSearchQuery] = useState('');
  const [topSearchDraft, setTopSearchDraft] = useState('');

  const [quickSendOpen, setQuickSendOpen] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<UpdateStatus | null>(null);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [pairings, setPairings] = useState<Record<string, PairingSnapshot>>({});
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'auto') {
      root.removeAttribute('data-theme');
    } else {
      root.setAttribute('data-theme', theme);
    }
    try {
      localStorage.setItem('al_blaster_theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const notify = useCallback(
    (tone: ToastItem['tone'], title: string, message?: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-3), { id, tone, title, message }]);
    },
    [],
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshOverviewQueue = useCallback(async () => {
    const [st, msgRes] = await Promise.all([
      api.getStats(),
      api.listMessages({
        limit: 8,
        offset: 0,
      }),
    ]);
    setStats(st);
    setRecentMessages(msgRes.items);
    setQueueTick((t) => t + 1);
    setCampaignsTick((t) => t + 1);
  }, []);

  const refreshAll = useCallback(async () => {
    try {
      const auth = await api.authStatus();
      setSetupCompleted(auth.setup_completed);
      setPasswordRequired(auth.password_required);
      if (auth.wa_device_name) setGatewayName(auth.wa_device_name);

      if (!auth.setup_completed) {
        const setupInfo = await api.getSetup().catch(() => null);
        if (setupInfo) setSetupDefaults(setupInfo.defaults);
        setAuthNeeded(false);
        return;
      }

      if (!auth.authenticated) {
        setAuthNeeded(true);
        return;
      }
      setAuthNeeded(false);

      const [st, s, devs, msgRes, keyRows] = await Promise.all([
        api.getStats(),
        api.getSettings(),
        api.listDevices(),
        api.listMessages({
          limit: 8,
          offset: 0,
        }),
        api.listApiKeys(),
      ]);

      setStats(st);
      setSettings(s);
      setDevices(devs);
      setRecentMessages(msgRes.items);
      setApiKeys(keyRows);
      setQueueTick((t) => t + 1);
      setCampaignsTick((t) => t + 1);
      setLogsTick((t) => t + 1);
      setKeysTick((t) => t + 1);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthNeeded(true);
      }
    } finally {
      setBootLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const runUpdateCheck = useCallback(async (force = false) => {
    setCheckingUpdate(true);
    try {
      const res = await api.checkUpdate(force);
      setUpdateInfo(res);
    } catch {
      // Ignore background update check failures silently
    } finally {
      setCheckingUpdate(false);
    }
  }, []);

  useEffect(() => {
    if (bootLoading || !setupCompleted || authNeeded) return;
    void runUpdateCheck(false);
    const timer = window.setInterval(() => {
      void runUpdateCheck(false);
    }, 6 * 3600 * 1000);
    return () => window.clearInterval(timer);
  }, [bootLoading, setupCompleted, authNeeded, runUpdateCheck]);

  useEffect(() => {
    if (bootLoading || !setupCompleted || authNeeded) return;
    let queueTimer: number | null = null;
    let logTimer: number | null = null;

    const scheduleQueueRefresh = () => {
      if (queueTimer !== null) return;
      queueTimer = window.setTimeout(() => {
        queueTimer = null;
        void refreshOverviewQueue();
      }, 250);
    };

    const scheduleLogRefresh = () => {
      if (logTimer !== null) return;
      logTimer = window.setTimeout(() => {
        logTimer = null;
        setLogsTick((t) => t + 1);
      }, 300);
    };

    const unsub = subscribeEvents((ev) => {
      if (ev.type === 'worker_state') {
        setStats((prev) => (prev ? { ...prev, worker: ev.worker } : prev));
      } else if (ev.type === 'queue_changed' || ev.type === 'message_updated') {
        scheduleQueueRefresh();
      } else if (ev.type === 'scheduled_changed') {
        setScheduledTick((t) => t + 1);
      } else if (ev.type === 'devices_changed') {
        void api.listDevices().then(setDevices).catch(() => {});
        scheduleQueueRefresh();
      } else if (ev.type === 'pairing_updated') {
        setPairings((prev) => ({ ...prev, [ev.pairing.device_id]: ev.pairing }));
        if (ev.pairing.status === 'connected' || ev.pairing.status === 'logged_out') {
          void api.listDevices().then(setDevices).catch(() => {});
          scheduleQueueRefresh();
        }
      } else if (ev.type === 'activity_logged') {
        scheduleLogRefresh();
      }
    });

    return () => {
      if (queueTimer !== null) window.clearTimeout(queueTimer);
      if (logTimer !== null) window.clearTimeout(logTimer);
      unsub();
    };
  }, [bootLoading, setupCompleted, authNeeded, refreshOverviewQueue]);

  const handleAuthSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAuthError('');
    setLoggingIn(true);
    try {
      await api.login(passwordDraft);
      setPasswordDraft('');
      setShowLoginPassword(false);
      await refreshAll();
    } catch (err) {
      setAuthError(
        err instanceof Error
          ? err.message
          : 'Incorrect dashboard password. Please check your password and try again.',
      );
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogoutDashboard = async () => {
    await api.logout().catch(() => {});
    if (passwordRequired) {
      setAuthNeeded(true);
      notify('info', 'Signed out of dashboard', 'Enter your dashboard password to sign back in.');
    } else {
      navigateTo('settings');
      notify('info', 'Password not set', 'Set a Dashboard Admin Password in Settings to lock the dashboard.');
    }
  };

  const appName = settings?.wa_device_name || gatewayName || 'al-blaster';

  useEffect(() => {
    document.title = `${appName} — WhatsApp Gateway`;
  }, [appName]);

  if (bootLoading) {
    return (
      <div className="setup-shell">
        <div className="card" style={{ padding: '1.5rem 2rem' }}>
          <strong>Loading al-blaster...</strong>
        </div>
      </div>
    );
  }

  if (!setupCompleted) {
    return (
      <>
        <SetupWizard
          defaults={setupDefaults}
          onCompleted={() => {
            setSetupCompleted(true);
            setTab('overview');
            void refreshAll();
          }}
          notify={notify}
        />
        <ToastRegion toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  if (authNeeded) {
    return (
      <div className="setup-shell">
        <main className="setup-card auth-gate">
          <div className="brand" style={{ marginBottom: '1rem' }}>
            <BrandLogo size={42} />
            <div>
              <h1 className="brand-title">Sign in</h1>
              <p className="brand-sub">{appName}</p>
            </div>
          </div>
          <div className="illu-frame" style={{ marginBottom: '1rem' }}>
            <img
              src="/illu-gateway.webp"
              alt=""
              width={720}
              height={402}
              decoding="async"
              className="illu-banner"
              style={{ maxBlockSize: '130px' }}
            />
          </div>
          <form className="form-stack" onSubmit={handleAuthSubmit}>
            {authError ? (
              <div className="status-pill danger" role="alert">
                {authError}
              </div>
            ) : null}
            <div className="field">
              <label htmlFor="auth-pwd">Password</label>
              <div className="password-row">
                <input
                  id="auth-pwd"
                  type={showLoginPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  autoFocus
                  aria-invalid={authError ? 'true' : 'false'}
                  value={passwordDraft}
                  onChange={(e) => {
                    setPasswordDraft(e.target.value);
                    if (authError) setAuthError('');
                  }}
                />
                <PasswordToggleButton
                  visible={showLoginPassword}
                  onToggle={() => setShowLoginPassword((v) => !v)}
                />
              </div>
            </div>
            <button type="submit" className="btn btn-primary" disabled={loggingIn}>
              {loggingIn ? 'Signing in...' : 'Sign In'}
            </button>
          </form>
        </main>
        <ToastRegion toasts={toasts} onDismiss={dismissToast} />
      </div>
    );
  }

  const pendingQueueCount = (stats?.counts.queued ?? 0) + (stats?.counts.processing ?? 0);
  const navigateTo = (next: TabKey) => {
    setTab(next);
    setMobileMenuOpen(false);
  };

  return (
    <div className="app-shell">
      <div
        className={`sidebar-backdrop ${mobileMenuOpen ? 'open' : ''}`}
        onClick={() => setMobileMenuOpen(false)}
      />

      <aside className={`sidebar ${mobileMenuOpen ? 'open' : ''}`} aria-label="Navigation sidebar">
        <div className="sidebar-brand">
          <div className="brand">
            <BrandLogo size={38} />
            <div style={{ minInlineSize: 0 }}>
              <strong className="brand-title" style={{ display: 'block' }}>
                {appName}
              </strong>
              <span className="brand-sub">WhatsApp Gateway</span>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm sidebar-close-btn"
            aria-label="Close menu"
            onClick={() => setMobileMenuOpen(false)}
          >
            ✕
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="Main menu">
          <div>
            <div className="nav-section-label">Menu</div>
            <div className="nav-list">
              <button
                type="button"
                className="nav-tab"
                aria-current={tab === 'overview' ? 'page' : undefined}
                onClick={() => navigateTo('overview')}
              >
                <span className="nav-tab-inner">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="3" y="3" width="7" height="7" rx="1.5" />
                    <rect x="14" y="3" width="7" height="7" rx="1.5" />
                    <rect x="3" y="14" width="7" height="7" rx="1.5" />
                    <rect x="14" y="14" width="7" height="7" rx="1.5" />
                  </svg>
                  Overview
                </span>
              </button>

              <button
                type="button"
                className="nav-tab"
                aria-current={tab === 'queue' ? 'page' : undefined}
                onClick={() => navigateTo('queue')}
              >
                <span className="nav-tab-inner">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
                  </svg>
                  Queue
                </span>
                {pendingQueueCount > 0 ? (
                  <span className="nav-badge">{pendingQueueCount}</span>
                ) : null}
              </button>

              <button
                type="button"
                className="nav-tab"
                aria-current={tab === 'scheduled' ? 'page' : undefined}
                onClick={() => navigateTo('scheduled')}
              >
                <span className="nav-tab-inner">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="9" />
                    <path d="M12 7v5l3 2" />
                  </svg>
                  Scheduled
                </span>
              </button>

              <button
                type="button"
                className="nav-tab"
                aria-current={tab === 'campaigns' ? 'page' : undefined}
                onClick={() => navigateTo('campaigns')}
              >
                <span className="nav-tab-inner">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" />
                  </svg>
                  Campaigns
                </span>
              </button>
            </div>
          </div>

          <div>
            <div className="nav-section-label">Gateway</div>
            <div className="nav-list">
              <button
                type="button"
                className="nav-tab"
                aria-current={tab === 'devices' ? 'page' : undefined}
                onClick={() => navigateTo('devices')}
              >
                <span className="nav-tab-inner">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="6" y="2" width="12" height="20" rx="2.5" />
                    <path d="M12 18h.01" />
                  </svg>
                  Devices
                </span>
                <span className="nav-badge">
                  {stats?.devices_ready ?? 0}/{devices.length}
                </span>
              </button>

              <button
                type="button"
                className="nav-tab"
                aria-current={tab === 'logs' ? 'page' : undefined}
                onClick={() => navigateTo('logs')}
              >
                <span className="nav-tab-inner">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <path d="M14 2v6h6M16 13H8M16 17H8M10 9H8" />
                  </svg>
                  Activity Logs
                </span>
              </button>
            </div>
          </div>

          <div>
            <div className="nav-section-label">System</div>
            <div className="nav-list">
              <button
                type="button"
                className="nav-tab"
                aria-current={tab === 'api_keys' ? 'page' : undefined}
                onClick={() => navigateTo('api_keys')}
              >
                <span className="nav-tab-inner">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4" />
                  </svg>
                  API Keys
                </span>
                {apiKeys.filter((k) => k.enabled).length > 0 ? (
                  <span className="nav-badge neutral">
                    {apiKeys.filter((k) => k.enabled).length}
                  </span>
                ) : null}
              </button>

              <button
                type="button"
                className="nav-tab"
                aria-current={tab === 'settings' ? 'page' : undefined}
                onClick={() => navigateTo('settings')}
              >
                <span className="nav-tab-inner">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="3" />
                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
                  </svg>
                  Settings
                </span>
              </button>

              <button
                type="button"
                className="nav-tab"
                aria-current={tab === 'docs' ? 'page' : undefined}
                onClick={() => navigateTo('docs')}
              >
                <span className="nav-tab-inner">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M16 18l6-6-6-6M8 6l-6 6 6 6" />
                  </svg>
                  API Docs
                </span>
              </button>
            </div>
          </div>
        </nav>

        <div className="sidebar-footer">
          {updateInfo ? (
            <button
              type="button"
              className={`btn btn-sm ${updateInfo.update_available ? 'btn-update' : ''}`}
              style={{ justifyContent: 'space-between' }}
              onClick={() => setUpdateModalOpen(true)}
            >
              <span className="mono">v{updateInfo.current_version}</span>
              <span>{updateInfo.update_available ? `Update v${updateInfo.latest_version}` : 'Updates'}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-sm"
            style={{ justifyContent: 'flex-start' }}
            onClick={() =>
              setTheme((t) => (t === 'auto' ? 'light' : t === 'light' ? 'dark' : 'auto'))
            }
          >
            Theme: {theme === 'auto' ? 'Auto' : theme === 'dark' ? 'Dark' : 'Light'}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            style={{ justifyContent: 'flex-start' }}
            onClick={() => void handleLogoutDashboard()}
          >
            {passwordRequired ? 'Sign Out' : 'Set Password'}
          </button>
        </div>
      </aside>

      <div className="workspace-col">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="btn btn-sm mobile-menu-btn"
              aria-label="Open navigation menu"
              onClick={() => setMobileMenuOpen(true)}
            >
              ☰
            </button>

            <form
              className="topbar-search"
              onSubmit={(e) => {
                e.preventDefault();
                setSearchQuery(topSearchDraft);
                setTab('queue');
              }}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <circle cx="11" cy="11" r="8" />
                <path d="M21 21l-4.35-4.35" />
              </svg>
              <label htmlFor="global-search" className="visually-hidden">
                Search messages or phone numbers
              </label>
              <input
                ref={searchRef}
                id="global-search"
                type="search"
                placeholder="Search phone number or error..."
                value={topSearchDraft}
                onChange={(e) => setTopSearchDraft(e.target.value)}
              />
              <span className="topbar-search-kbd" aria-hidden="true">
                ⌘K
              </span>
            </form>
          </div>

          <div className="topbar-actions">
            {updateInfo?.update_available ? (
              <button
                type="button"
                className="btn btn-sm btn-update"
                title={`Version v${updateInfo.latest_version} is available — click for update instructions`}
                onClick={() => setUpdateModalOpen(true)}
              >
                <span className="dot" aria-hidden="true" />
                Update v{updateInfo.latest_version}
              </button>
            ) : null}
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setQuickSendOpen(true)}
            >
              + Send Message
            </button>
          </div>
        </header>

        <main className="main-content">
          {!passwordRequired ? (
            <div className="secret-reveal-banner" role="alert" style={{ marginBottom: '1rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                <div>
                  <strong>Dashboard password not set</strong>
                  <div className="hint">Create an admin password in Settings to secure access.</div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => navigateTo('settings')}
                >
                  Set Password
                </button>
              </div>
            </div>
          ) : null}

          {tab === 'overview' ? (
            <OverviewPanel
              stats={stats}
              devices={devices}
              settings={settings}
              messages={recentMessages}
              onNavigate={(next) => navigateTo(next)}
              onRefresh={() => void refreshAll()}
              notify={notify}
            />
          ) : null}

          {tab === 'queue' ? (
            <QueuePanel
              stats={stats}
              devices={devices}
              searchQuery={searchQuery}
              onSearchChange={setSearchQuery}
              refreshTick={queueTick}
              onRefresh={() => void refreshOverviewQueue()}
              notify={notify}
            />
          ) : null}

          {tab === 'scheduled' ? (
            <ScheduledMessagesPanel
              devices={devices}
              refreshTick={scheduledTick}
              onRefresh={() => void refreshOverviewQueue()}
              notify={notify}
            />
          ) : null}

          {tab === 'campaigns' ? (
            <CampaignsPanel
              devices={devices}
              refreshTick={campaignsTick}
              onRefresh={() => void refreshOverviewQueue()}
              notify={notify}
            />
          ) : null}

          {tab === 'devices' ? (
            <DevicesPanel
              devices={devices}
              apiKeys={apiKeys}
              settings={settings}
              pairings={pairings}
              onPairingSnapshot={(snap) =>
                setPairings((prev) => ({ ...prev, [snap.device_id]: snap }))
              }
              onRefresh={() => void refreshAll()}
              notify={notify}
            />
          ) : null}

          {tab === 'logs' ? (
            <LogsPanel devices={devices} refreshTick={logsTick} />
          ) : null}

          {tab === 'api_keys' ? (
            <ApiKeysPanel
              devices={devices}
              refreshTick={keysTick}
              onRefresh={() => void api.listApiKeys().then(setApiKeys).catch(() => {})}
              notify={notify}
            />
          ) : null}

          {tab === 'settings' ? (
            <SettingsPanel
              settings={settings}
              onSaved={() => void refreshAll()}
              notify={notify}
            />
          ) : null}

          {tab === 'docs' ? (
            <ApiDocsPanel
              devices={devices}
              settings={settings}
              notify={notify}
            />
          ) : null}
        </main>
      </div>

      <QuickSendModal
        open={quickSendOpen}
        devices={devices}
        onClose={() => setQuickSendOpen(false)}
        onQueued={() => void refreshAll()}
        notify={notify}
      />

      <UpdateModal
        open={updateModalOpen}
        status={updateInfo}
        checking={checkingUpdate}
        onCheckAgain={() => void runUpdateCheck(true)}
        onClose={() => setUpdateModalOpen(false)}
        notify={notify}
      />

      <ToastRegion toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

export default App;
