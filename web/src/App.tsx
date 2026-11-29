import { useCallback, useEffect, useRef, useState } from 'react';
import { api, getStoredApiKey, setStoredApiKey, subscribeEvents } from './api';
import { ApiDocsPanel } from './components/ApiDocsPanel';
import { CampaignsPanel } from './components/CampaignsPanel';
import { DevicesPanel } from './components/DevicesPanel';
import { InboundPanel } from './components/InboundPanel';
import { LogsPanel } from './components/LogsPanel';
import { OverviewPanel } from './components/OverviewPanel';
import { QueuePanel } from './components/QueuePanel';
import { QuickSendModal } from './components/QuickSendModal';
import { SettingsPanel } from './components/SettingsPanel';
import { SetupWizard } from './components/SetupWizard';
import { ToastRegion } from './components/ToastRegion';
import type {
  ActivityLog,
  Campaign,
  DashboardStats,
  Device,
  InboundMessage,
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
  | 'inbound'
  | 'logs'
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
  const [authRequired, setAuthRequired] = useState(false);
  const [authError, setAuthError] = useState('');
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [sseConnected, setSseConnected] = useState(false);

  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [settings, setSettings] = useState<SettingsPublic | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [totalMessages, setTotalMessages] = useState(0);
  const [inbound, setInbound] = useState<InboundMessage[]>([]);
  const [totalInbound, setTotalInbound] = useState(0);
  const [logs, setLogs] = useState<ActivityLog[]>([]);

  const [statusFilter, setStatusFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [topSearchDraft, setTopSearchDraft] = useState('');
  const [inbDeviceFilter, setInbDeviceFilter] = useState('');
  const [inbStatusFilter, setInbStatusFilter] = useState('all');
  const [inbSearchQuery, setInbSearchQuery] = useState('');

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

  const refreshInbound = useCallback(async () => {
    const inbRes = await api.listInbound({
      device_id: inbDeviceFilter || undefined,
      status: inbStatusFilter,
      search: inbSearchQuery,
      limit: 80,
      offset: 0,
    });
    setInbound(inbRes.items);
    setTotalInbound(inbRes.total);
  }, [inbDeviceFilter, inbStatusFilter, inbSearchQuery]);

  const refreshAll = useCallback(async () => {
    try {
      const auth = await api.authStatus();
      setSetupCompleted(auth.setup_completed);
      setAuthRequired(auth.auth_required);

      if (!auth.setup_completed) {
        const setupInfo = await api.getSetup().catch(() => null);
        if (setupInfo) setSetupDefaults(setupInfo.defaults);
        setAuthNeeded(false);
        return;
      }

      if (auth.auth_required && (!auth.authorized || auth.access_scope !== 'master')) {
        setAuthNeeded(true);
        if (auth.authorized && auth.access_scope === 'device') {
          setAuthError('Kunci yang dimasukkan adalah Device API Key. Gunakan Master API Key untuk membuka dashboard.');
        }
        return;
      }
      setAuthNeeded(false);

      const [st, s, devs, camps, msgRes, inbRes, logRows] = await Promise.all([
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
        api.listInbound({
          device_id: inbDeviceFilter || undefined,
          status: inbStatusFilter,
          search: inbSearchQuery,
          limit: 80,
          offset: 0,
        }),
        api.listLogs(),
      ]);

      setStats(st);
      setSettings(s);
      setDevices(devs);
      setCampaigns(camps);
      setMessages(msgRes.items);
      setTotalMessages(msgRes.total);
      setInbound(inbRes.items);
      setTotalInbound(inbRes.total);
      setLogs(logRows);
    } catch (err) {
      if (err instanceof Error && err.message.includes('API Key')) {
        setAuthNeeded(true);
      }
    } finally {
      setBootLoading(false);
    }
  }, [statusFilter, searchQuery, inbDeviceFilter, inbStatusFilter, inbSearchQuery]);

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
        } else if (ev.type === 'inbound_received') {
          void refreshInbound().catch(() => {});
          scheduleQueueRefresh();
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
  }, [bootLoading, setupCompleted, authNeeded, refreshQueue, refreshInbound]);

  const handleAuthSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAuthError('');
    setStoredApiKey(apiKeyDraft);
    const auth = await api.authStatus().catch(() => null);
    if (auth && (!auth.authorized || auth.access_scope !== 'master')) {
      setStoredApiKey('');
      setAuthError('Master API Key tidak cocok. Periksa kembali kunci Anda.');
      return;
    }
    setApiKeyDraft('');
    await refreshAll();
  };

  const handleLogoutDashboard = () => {
    setStoredApiKey('');
    if (authRequired) {
      setAuthNeeded(true);
      notify('info', 'Sesi dikunci', 'Masukkan kembali Master API Key untuk membuka dashboard.');
    } else {
      notify('info', 'Mode Lokal Terbuka', 'Aktifkan Master API Key di Pengaturan bila ingin mengunci dashboard.');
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
          onCompleted={(firstDeviceCreated) => {
            setSetupCompleted(true);
            if (firstDeviceCreated) setTab('devices');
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
            <div className="brand-mark" aria-hidden="true">
              al
            </div>
            <div>
              <h1 className="brand-title">Masuk ke al-blaster</h1>
              <p className="brand-sub">Pure-Rust WhatsApp Gateway &amp; Anti-Ban</p>
            </div>
          </div>
          <p className="card-subtitle" style={{ marginBottom: '1rem' }}>
            Dashboard dilindungi Master API Key. Masukkan kunci Anda untuk melanjutkan.
          </p>
          <form className="form-stack" onSubmit={handleAuthSubmit}>
            {authError ? (
              <div className="status-pill danger" role="alert">
                {authError}
              </div>
            ) : null}
            <div className="field">
              <label htmlFor="auth-key">Master API Key</label>
              <input
                id="auth-key"
                type="password"
                required
                autoFocus
                aria-invalid={authError ? 'true' : 'false'}
                value={apiKeyDraft}
                onChange={(e) => {
                  setApiKeyDraft(e.target.value);
                  if (authError) setAuthError('');
                }}
              />
            </div>
            <button type="submit" className="btn btn-primary">
              Buka Dashboard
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
            <div className="brand-mark" aria-hidden="true">
              al
            </div>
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
                aria-current={tab === 'inbound' ? 'page' : undefined}
                onClick={() => navigateTo('inbound')}
              >
                <span className="nav-tab-inner">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                  </svg>
                  Pesan Masuk
                </span>
                {(stats?.webhook_failed_today ?? 0) > 0 ? (
                  <span className="nav-badge">{stats?.webhook_failed_today}</span>
                ) : null}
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
          {getStoredApiKey() || authRequired ? (
            <button
              type="button"
              className="btn btn-sm btn-danger"
              style={{ justifyContent: 'flex-start' }}
              onClick={handleLogoutDashboard}
            >
              Kunci / Keluar
            </button>
          ) : null}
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
              <div className="gateway-avatar" aria-hidden="true">
                WA
              </div>
              <div className="gateway-chip-text">
                <strong>{settings?.wa_device_name || 'al-blaster'}</strong>
                <span>{authRequired ? 'API Key Aktif' : 'Mode Lokal'}</span>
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
              settings={settings}
              pairings={pairings}
              onPairingSnapshot={(snap) =>
                setPairings((prev) => ({ ...prev, [snap.device_id]: snap }))
              }
              onRefresh={() => void refreshAll()}
              notify={notify}
            />
          ) : null}

          {tab === 'inbound' ? (
            <InboundPanel
              devices={devices}
              inbound={inbound}
              total={totalInbound}
              deviceFilter={inbDeviceFilter}
              statusFilter={inbStatusFilter}
              searchQuery={inbSearchQuery}
              onDeviceFilterChange={setInbDeviceFilter}
              onStatusFilterChange={setInbStatusFilter}
              onSearchChange={setInbSearchQuery}
              onRefresh={() => void refreshInbound()}
              notify={notify}
            />
          ) : null}

          {tab === 'logs' ? (
            <LogsPanel
              logs={logs}
              onRefresh={() => void api.listLogs().then(setLogs)}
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
