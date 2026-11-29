import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, subscribeEvents } from './api';
import { ApiDocsPanel } from './components/ApiDocsPanel';
import { ApiKeysPanel } from './components/ApiKeysPanel';
import { BrandLogo } from './components/BrandLogo';
import { CampaignsPanel } from './components/CampaignsPanel';
import { DevicesPanel } from './components/DevicesPanel';
import { LogsPanel } from './components/LogsPanel';
import { OverviewPanel } from './components/OverviewPanel';
import { QueuePanel } from './components/QueuePanel';
import { QuickSendModal } from './components/QuickSendModal';
import { SettingsPanel } from './components/SettingsPanel';
import { SetupWizard } from './components/SetupWizard';
import { ToastRegion } from './components/ToastRegion';
import type {
  ActivityLog,
  ApiKeyItem,
  Campaign,
  CreatedApiKeyResponse,
  DashboardStats,
  Device,
  Message,
  PairingSnapshot,
  SettingsPublic,
  ToastItem,
} from './types';

type TabKey =
  | 'overview'
  | 'queue'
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
  const [authError, setAuthError] = useState('');
  const [passwordDraft, setPasswordDraft] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [loggingIn, setLoggingIn] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);

  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [settings, setSettings] = useState<SettingsPublic | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [apiKeys, setApiKeys] = useState<ApiKeyItem[]>([]);
  const [initialRevealedKey, setInitialRevealedKey] = useState<CreatedApiKeyResponse | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [totalMessages, setTotalMessages] = useState(0);
  const [logs, setLogs] = useState<ActivityLog[]>([]);

  const [statusFilter, setStatusFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [topSearchDraft, setTopSearchDraft] = useState('');

  const [quickSendOpen, setQuickSendOpen] = useState(false);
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

  const refreshQueue = useCallback(async () => {
    const [st, msgRes] = await Promise.all([
      api.getStats(),
      api.listMessages({
        status: statusFilter,
        search: searchQuery,
        limit: 80,
        offset: 0,
      }),
    ]);
    setStats(st);
    setMessages(msgRes.items);
    setTotalMessages(msgRes.total);
  }, [statusFilter, searchQuery]);

  const refreshAll = useCallback(async () => {
    try {
      const auth = await api.authStatus();
      setSetupCompleted(auth.setup_completed);
      setPasswordRequired(auth.password_required);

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

      const [st, s, devs, camps, msgRes, logRows, keyRows] = await Promise.all([
        api.getStats(),
        api.getSettings(),
        api.listDevices(),
        api.listCampaigns(),
        api.listMessages({
          status: statusFilter,
          search: searchQuery,
          limit: 80,
          offset: 0,
        }),
        api.listLogs(),
        api.listApiKeys(),
      ]);

      setStats(st);
      setSettings(s);
      setDevices(devs);
      setCampaigns(camps);
      setMessages(msgRes.items);
      setTotalMessages(msgRes.total);
      setLogs(logRows);
      setApiKeys(keyRows);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthNeeded(true);
      }
    } finally {
      setBootLoading(false);
    }
  }, [statusFilter, searchQuery]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    if (bootLoading || !setupCompleted || authNeeded) return;
    let timer: number | null = null;
    const scheduleQueueRefresh = () => {
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        void refreshQueue();
      }, 250);
    };

    const unsub = subscribeEvents(
      (ev) => {
        if (ev.type === 'worker_state') {
          setStats((prev) => (prev ? { ...prev, worker: ev.worker } : prev));
        } else if (ev.type === 'queue_changed' || ev.type === 'message_updated') {
          scheduleQueueRefresh();
          void api.listCampaigns().then(setCampaigns).catch(() => {});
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
          setLogs((prev) => [ev.log, ...prev.slice(0, 99)]);
        }
      },
      (connected) => setSseConnected(connected),
    );

    return () => {
      if (timer !== null) window.clearTimeout(timer);
      unsub();
    };
  }, [bootLoading, setupCompleted, authNeeded, refreshQueue]);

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
          : 'Password dashboard salah. Periksa kembali password Anda.',
      );
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogoutDashboard = async () => {
    await api.logout().catch(() => {});
    if (passwordRequired) {
      setAuthNeeded(true);
      notify('info', 'Keluar dari sesi dashboard', 'Masukkan password dashboard untuk masuk kembali.');
    } else {
      navigateTo('settings');
      notify('info', 'Password belum diatur', 'Atur Password Dashboard Admin di halaman Pengaturan untuk mengunci dashboard.');
    }
  };

  if (bootLoading) {
    return (
      <div className="setup-shell">
        <div className="card" style={{ padding: '1.5rem 2rem' }}>
          <strong>Memuat al-blaster...</strong>
        </div>
      </div>
    );
  }

  if (!setupCompleted) {
    return (
      <>
        <SetupWizard
          defaults={setupDefaults}
          onCompleted={({ firstDeviceCreated, initialApiKey }) => {
            setSetupCompleted(true);
            if (initialApiKey) {
              setInitialRevealedKey(initialApiKey);
              setTab('api_keys');
            } else if (firstDeviceCreated) {
              setTab('devices');
            }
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
            <BrandLogo size={44} />
            <div>
              <h1 className="brand-title">Masuk ke al-blaster</h1>
              <p className="brand-sub">Pure-Rust WhatsApp Gateway &amp; Anti-Ban</p>
            </div>
          </div>
          <p className="card-subtitle" style={{ marginBottom: '1rem' }}>
            Masukkan password admin Dashboard Web untuk mengelola gateway (API Key hanya digunakan untuk REST API eksternal).
          </p>
          <form className="form-stack" onSubmit={handleAuthSubmit}>
            {authError ? (
              <div className="status-pill danger" role="alert">
                {authError}
              </div>
            ) : null}
            <div className="field">
              <label htmlFor="auth-pwd">Password Dashboard</label>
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
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-pressed={showLoginPassword}
                  onClick={() => setShowLoginPassword((v) => !v)}
                >
                  {showLoginPassword ? 'Sembunyi' : 'Lihat'}
                </button>
              </div>
            </div>
            <button type="submit" className="btn btn-primary" disabled={loggingIn}>
              {loggingIn ? 'Memverifikasi...' : 'Masuk Dashboard'}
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

      <aside className={`sidebar ${mobileMenuOpen ? 'open' : ''}`} aria-label="Sidebar navigasi">
        <div className="sidebar-brand">
          <div className="brand">
            <BrandLogo size={38} />
            <div style={{ minInlineSize: 0 }}>
              <strong className="brand-title" style={{ display: 'block' }}>
                al-blaster
              </strong>
              <span className="brand-sub">Pure Rust WA Gateway</span>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-sm sidebar-close-btn"
            aria-label="Tutup menu"
            onClick={() => setMobileMenuOpen(false)}
          >
            ✕
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="Menu utama">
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
                  Antrian Pesan
                </span>
                {pendingQueueCount > 0 ? (
                  <span className="nav-badge">{pendingQueueCount}</span>
                ) : null}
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
                  Campaign Blast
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
                  Perangkat WA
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
                  Log Anti-Ban
                </span>
              </button>
            </div>
          </div>

          <div>
            <div className="nav-section-label">Sistem</div>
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
                  Pengaturan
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
                  Dokumentasi API
                </span>
              </button>
            </div>
          </div>
        </nav>

        <div className="sidebar-footer">
          <button
            type="button"
            className="btn btn-sm"
            style={{ justifyContent: 'flex-start' }}
            onClick={() =>
              setTheme((t) => (t === 'auto' ? 'light' : t === 'light' ? 'dark' : 'auto'))
            }
          >
            Tema: {theme === 'auto' ? 'Otomatis' : theme === 'dark' ? 'Gelap' : 'Terang'}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            style={{ justifyContent: 'flex-start' }}
            onClick={() => void handleLogoutDashboard()}
          >
            {passwordRequired ? 'Keluar' : 'Atur Password'}
          </button>
        </div>
      </aside>

      <div className="workspace-col">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="btn btn-sm mobile-menu-btn"
              aria-label="Buka menu navigasi"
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
                Cari pesan atau nomor
              </label>
              <input
                ref={searchRef}
                id="global-search"
                type="search"
                placeholder="Cari nomor atau isi pesan..."
                value={topSearchDraft}
                onChange={(e) => setTopSearchDraft(e.target.value)}
              />
              <span className="topbar-search-kbd" aria-hidden="true">
                ⌘K
              </span>
            </form>
          </div>

          <div className="topbar-actions">
            <span className={`status-pill ${sseConnected ? 'ok' : 'neutral'}`}>
              <span className="dot" aria-hidden="true" />
              {sseConnected ? 'Live' : 'Menghubungkan...'}
            </span>

            <div className="gateway-chip">
              <BrandLogo size={28} />
              <div className="gateway-chip-text">
                <strong>{settings?.wa_device_name || 'al-blaster'}</strong>
                <span>{passwordRequired ? 'Password Aktif' : 'Belum Ada Password'}</span>
              </div>
            </div>

            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setQuickSendOpen(true)}
            >
              + Kirim Pesan
            </button>
          </div>
        </header>

        <main className="main-content">
          {!passwordRequired ? (
            <div className="secret-reveal-banner" role="alert" style={{ marginBottom: '1rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                <div>
                  <strong>Password Dashboard Belum Diatur</strong>
                  <div className="hint">
                    Agar Dashboard Web terlindungi, segera buat Password Admin di menu Pengaturan.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => navigateTo('settings')}
                >
                  Atur Password Sekarang
                </button>
              </div>
            </div>
          ) : null}

          {tab === 'overview' ? (
            <OverviewPanel
              stats={stats}
              devices={devices}
              settings={settings}
              messages={messages}
              onNavigate={(next) => navigateTo(next)}
              onRefresh={() => void refreshAll()}
              notify={notify}
            />
          ) : null}

          {tab === 'queue' ? (
            <QueuePanel
              stats={stats}
              messages={messages}
              totalMessages={totalMessages}
              statusFilter={statusFilter}
              searchQuery={searchQuery}
              onFilterChange={setStatusFilter}
              onSearchChange={setSearchQuery}
              onRefresh={() => void refreshAll()}
              notify={notify}
            />
          ) : null}

          {tab === 'campaigns' ? (
            <CampaignsPanel
              campaigns={campaigns}
              devices={devices}
              onRefresh={() => void refreshAll()}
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
            <LogsPanel
              logs={logs}
              onRefresh={() => void api.listLogs().then(setLogs)}
            />
          ) : null}

          {tab === 'api_keys' ? (
            <ApiKeysPanel
              apiKeys={apiKeys}
              devices={devices}
              initialRevealedKey={initialRevealedKey}
              onDismissInitialRevealed={() => setInitialRevealedKey(null)}
              onRefresh={() => void refreshAll()}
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

      <ToastRegion toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

export default App;
