import type { ActivityLog } from '../types';
import { formatTimestamp } from '../utils';

interface LogsPanelProps {
  logs: ActivityLog[];
  onRefresh: () => void;
}

export function LogsPanel({ logs, onRefresh }: LogsPanelProps) {
  return (
    <section className="card">
      <div className="card-header">
        <div>
          <h2 className="card-title">Log Aktivitas &amp; Anti-Ban</h2>
          <p className="card-subtitle">
            Rekaman batch cooldown, webhook timelock GoWA, retry backoff, dan sinkronisasi perangkat.
          </p>
        </div>
        <button type="button" className="btn btn-sm" onClick={onRefresh}>
          Muat Ulang
        </button>
      </div>

      {logs.length === 0 ? (
        <p style={{ color: 'var(--text-muted)' }}>Belum ada log aktivitas tercatat.</p>
      ) : (
        <div className="form-stack">
          {logs.map((log) => (
            <div
              key={log.id}
              style={{
                border: '1px solid var(--border)',
                borderRadius: 'var(--radius-sm)',
                padding: '0.7rem 0.9rem',
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                gap: '0.5rem',
                alignItems: 'center',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', minInlineSize: 0 }}>
                <span
                  className={`status-pill ${
                    log.level === 'error'
                      ? 'danger'
                      : log.level === 'warn'
                        ? 'warn'
                        : log.level === 'success'
                          ? 'ok'
                          : 'info'
                  }`}
                >
                  {log.category}
                </span>
                <span>{log.message}</span>
              </div>
              <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                {log.device_id ? `${log.device_id} · ` : ''}
                {formatTimestamp(log.created_at)}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
