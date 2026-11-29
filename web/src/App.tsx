import { useCallback, useEffect, useState } from 'react';
import { api, setStoredApiKey, subscribeEvents } from './api';
import { CampaignsPanel } from './components/CampaignsPanel';
import { DevicesPanel } from './components/DevicesPanel';
import { LogsPanel } from './components/LogsPanel';
import { QueuePanel } from './components/QueuePanel';
import { QuickSendModal } from './components/QuickSendModal';
import { SettingsPanel } from './components/SettingsPanel';
import { ToastRegion } from './components/ToastRegion';
import type {
  ActivityLog,
  Campaign,
  DashboardStats,
  Device,
  Message,
  SettingsPublic,
  ToastItem,
} from './types';

type TabKey = 'queue' | 'campaigns' | 'devices' | 'logs' | 'settings';

export function App() {
  const [tab, setTab] = useState<TabKey>('queue');
  const [theme, setTheme] = useState<'auto' | 'light' | 'dark'>(() => {
    try {
      const saved = localStorage.getItem('al_blaster_theme');
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // ignore
    }
    return 'auto';
  });

  const [authNeeded, setAuthNeeded] = useState(false);
  const [authError, setAuthError] = useState('');
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [sseConnected, setSseConnected] = useState(false);

  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [settings, setSettings] = useState<SettingsPublic | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [totalMessages, setTotalMessages] = useState(0);
  const [logs, setLogs] = useState<ActivityLog[]>([]);

  const [statusFilter, setStatusFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [quickSendOpen, setQuickSendOpen] = useState(false);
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
      if (auth.auth_required && !auth.authorized) {
        setAuthNeeded(true);
        return;
      }
      setAuthNeeded(false);

      const [st, s, devs, camps, msgRes, logRows] = await Promise.all([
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
      ]);

      setStats(st);
      setSettings(s);
      setDevices(devs);
      setCampaigns(camps);
      setMessages(msgRes.items);
      setTotalMessages(msgRes.total);
      setLogs(logRows);
    } catch (err) {
      if (err instanceof Error && err.message.includes('API Key')) {
        setAuthNeeded(true);
      }
    }
  }, [statusFilter, searchQuery]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    if (authNeeded) return;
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
  }, [authNeeded, refreshQueue]);

  const handleAuthSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAuthError('');
    setStoredApiKey(apiKeyDraft);
    const auth = await api.authStatus().catch(() => null);
    if (auth && auth.auth_required && !auth.authorized) {
      setStoredApiKey('');
      setAuthError('API Key tidak cocok. Periksa kembali kunci Anda.');
      return;
    }
    await refreshAll();
  };

  if (authNeeded) {
    return (
      <div className="app-shell">
        <main className="main-content">
          <section className="card auth-gate">
            <h1 className="card-title" style={{ marginBottom: '0.4rem' }}>
              Masuk ke al-blaster
            </h1>
            <p className="card-subtitle" style={{ marginBottom: '1rem' }}>
              Server ini dilindungi API Key. Masukkan API Key untuk mengelola antrian dan kurir GoWA.
            </p>
            <form className="form-stack" onSubmit={handleAuthSubmit}>
              {authError ? (
                <div className="status-pill danger" role="alert">
                  {authError}
                </div>
              ) : null}
              <div className="field">
                <label htmlFor="auth-key">API Key</label>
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
          </section>
        </main>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">
            al
          </div>
          <div>
            <h1 className="brand-title">al-blaster</h1>
            <p className="brand-sub">Smart Rust Queue &amp; Anti-Ban Orchestrator · Kurir GoWA</p>
          </div>
        </div>

        <div className="topbar-actions">
          <span className={`status-pill ${sseConnected ? 'ok' : 'neutral'}`}>
            <span className="dot" aria-hidden="true" />
            {sseConnected ? 'Live' : 'Menghubungkan...'}
          </span>

          <button
            type="button"
            className="btn btn-sm"
            aria-label="Ubah tema tampilan"
            onClick={() =>
              setTheme((t) => (t === 'auto' ? 'dark' : t === 'dark' ? 'light' : 'auto'))
            }
          >
            Tema: {theme === 'auto' ? 'Otomatis' : theme === 'dark' ? 'Gelap' : 'Terang'}
          </button>

          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setQuickSendOpen(true)}
          >
            + Kirim Pesan
          </button>
        </div>
      </header>

      <nav className="nav-bar" aria-label="Menu utama" role="tablist">
        {(
          [
            ['queue', 'Antrian & Overview'],
            ['campaigns', 'Campaign Blast'],
            ['devices', `Perangkat GoWA (${devices.length})`],
            ['logs', 'Log Anti-Ban'],
            ['settings', 'Pengaturan & API'],
          ] as Array<[TabKey, string]>
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            className="nav-tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </nav>

      <main className="main-content">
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

        {tab === 'settings' ? (
          <SettingsPanel
            settings={settings}
            onSaved={() => void refreshAll()}
            notify={notify}
          />
        ) : null}
      </main>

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
