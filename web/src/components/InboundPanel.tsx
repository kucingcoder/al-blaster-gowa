import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../api';
import type { Device, InboundMessage } from '../types';
import { formatTimestamp } from '../utils';

interface InboundPanelProps {
  devices: Device[];
  inbound: InboundMessage[];
  total: number;
  deviceFilter: string;
  statusFilter: string;
  searchQuery: string;
  onDeviceFilterChange: (deviceId: string) => void;
  onStatusFilterChange: (status: string) => void;
  onSearchChange: (q: string) => void;
  onRefresh: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

function whBadgeTone(status: string): string {
  switch (status) {
    case 'delivered':
      return 'ok';
    case 'failed':
      return 'danger';
    case 'pending':
      return 'info';
    default:
      return 'neutral';
  }
}

function whStatusLabel(status: string): string {
  switch (status) {
    case 'delivered':
      return 'Terkirim';
    case 'failed':
      return 'Gagal';
    case 'pending':
      return 'Mengirim';
    default:
      return 'Tanpa Webhook';
  }
}

export function InboundPanel({
  devices,
  inbound,
  total,
  deviceFilter,
  statusFilter,
  searchQuery,
  onDeviceFilterChange,
  onStatusFilterChange,
  onSearchChange,
  onRefresh,
  notify,
}: InboundPanelProps) {
  const tableCaptionId = useId();
  const modalTitleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [searchDraft, setSearchDraft] = useState(searchQuery);
  const [selected, setSelected] = useState<InboundMessage | null>(null);
  const [retryingId, setRetryingId] = useState<number | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (selected && !dialog.open) {
      dialog.showModal();
    } else if (!selected && dialog.open) {
      dialog.close();
    }
  }, [selected]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const onClose = () => {
      dialog.returnValue = '';
      setSelected(null);
    };
    dialog.addEventListener('close', onClose);
    return () => dialog.removeEventListener('close', onClose);
  }, []);

  const handleRetryWebhook = async (item: InboundMessage) => {
    setRetryingId(item.id);
    try {
      const updated = await api.retryInboundWebhook(item.id);
      if (updated.webhook_status === 'delivered') {
        notify('success', 'Webhook berhasil dikirim ulang');
      } else {
        notify('error', 'Webhook masih gagal', updated.webhook_error || undefined);
      }
      onRefresh();
    } catch (err) {
      notify('error', 'Gagal mengirim ulang webhook', err instanceof Error ? err.message : undefined);
    } finally {
      setRetryingId(null);
    }
  };

  let prettyPayload = selected?.payload_json ?? '';
  if (selected?.payload_json) {
    try {
      prettyPayload = JSON.stringify(JSON.parse(selected.payload_json), null, 2);
    } catch {
      prettyPayload = selected.payload_json;
    }
  }

  return (
    <div className="form-stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Pesan Masuk &amp; Log Webhook</h1>
          <p className="page-subtitle">
            Rekaman pesan WhatsApp yang diterima setiap akun beserta status penerusan HTTP POST ke Web API Anda.
          </p>
        </div>
        <button type="button" className="btn btn-sm" onClick={onRefresh}>
          Muat Ulang
        </button>
      </div>

      <section className="card">
        <div className="toolbar">
          <div className="filter-pills" role="group" aria-label="Filter status webhook">
            {[
              ['all', `Semua (${total})`],
              ['delivered', 'Terkirim'],
              ['failed', 'Gagal'],
              ['not_configured', 'Tanpa Webhook'],
            ].map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`btn btn-sm ${statusFilter === key ? 'btn-primary' : ''}`}
                aria-pressed={statusFilter === key}
                onClick={() => onStatusFilterChange(key)}
              >
                {label}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
            <label htmlFor="inb-dev-filter" className="visually-hidden">
              Filter perangkat penerima
            </label>
            <select
              id="inb-dev-filter"
              style={{ inlineSize: 'auto', minBlockSize: '36px', fontSize: '0.85rem' }}
              value={deviceFilter}
              onChange={(e) => onDeviceFilterChange(e.target.value)}
            >
              <option value="">Semua Akun WA</option>
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label || d.id}
                </option>
              ))}
            </select>

            <search>
              <form
                className="search-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  onSearchChange(searchDraft);
                }}
              >
                <label htmlFor="inb-search" className="visually-hidden">
                  Cari pengirim atau isi pesan masuk
                </label>
                <input
                  id="inb-search"
                  type="search"
                  placeholder="Cari pengirim / teks..."
                  value={searchDraft}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSearchDraft(val);
                    if (val === '') onSearchChange('');
                  }}
                />
                <button type="submit" className="btn btn-sm">
                  Cari
                </button>
              </form>
            </search>
          </div>
        </div>

        {inbound.length === 0 ? (
          <p style={{ color: 'var(--text-muted)', margin: '0.5rem 0' }}>
            Belum ada pesan masuk tercatat. Atur Webhook URL pada tab <strong>Perangkat WA</strong> jika ingin meneruskan pesan masuk ke aplikasi Anda.
          </p>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-labelledby={tableCaptionId}
            className="table-wrapper"
          >
            <table className="data-table queue-table">
              <caption id={tableCaptionId} className="visually-hidden">
                Daftar pesan WhatsApp masuk dan status pengiriman webhook
              </caption>
              <thead>
                <tr>
                  <th style={{ inlineSize: '165px' }}>Pengirim</th>
                  <th style={{ inlineSize: '125px' }}>Status Webhook</th>
                  <th>Isi Pesan</th>
                  <th style={{ inlineSize: '110px' }}>Tipe</th>
                  <th style={{ inlineSize: '125px' }}>Akun Penerima</th>
                  <th style={{ inlineSize: '155px' }}>Waktu</th>
                  <th style={{ inlineSize: '140px' }}>Aksi</th>
                </tr>
              </thead>
              <tbody>
                {inbound.map((item) => (
                  <tr key={item.id}>
                    <th scope="row">
                      <div className="single-line">{item.push_name || item.sender_phone || 'Pengirim'}</div>
                      <div className="mono single-line" style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 400 }}>
                        {item.sender_phone || item.sender_jid}
                      </div>
                    </th>
                    <td>
                      <span className={`status-pill ${whBadgeTone(item.webhook_status)}`}>
                        {whStatusLabel(item.webhook_status)}
                        {item.webhook_http_status ? ` (${item.webhook_http_status})` : ''}
                      </span>
                    </td>
                    <td>
                      <div className="single-line">{item.text_body || `[${item.message_type}]`}</div>
                      {item.webhook_error ? (
                        <div className="single-line" style={{ color: 'var(--danger)', fontSize: '0.77rem' }}>
                          {item.webhook_error}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      {item.is_group ? 'Grup' : 'Personal'} · {item.message_type}
                    </td>
                    <td className="mono single-line">{item.device_id}</td>
                    <td style={{ fontSize: '0.79rem', color: 'var(--text-muted)' }}>
                      {formatTimestamp(item.received_at)}
                    </td>
                    <td>
                      <div className="row-actions">
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => setSelected(item)}
                        >
                          JSON
                        </button>
                        {item.webhook_status === 'failed' || item.webhook_status === 'delivered' ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-warn"
                            disabled={retryingId === item.id}
                            onClick={() => void handleRetryWebhook(item)}
                          >
                            {retryingId === item.id ? '...' : 'Ulangi'}
                          </button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <dialog
        ref={dialogRef}
        aria-labelledby={modalTitleId}
        {...({ closedby: 'any' } as Record<string, string>)}
      >
        <div className="dialog-header">
          <h1 id={modalTitleId}>Payload Webhook Pesan Masuk #{selected?.id}</h1>
          <button type="button" className="btn btn-sm" onClick={() => dialogRef.current?.close()}>
            Tutup
          </button>
        </div>
        <div className="dialog-body form-stack">
          {selected?.webhook_error ? (
            <div className="status-pill danger">{selected.webhook_error}</div>
          ) : null}
          <pre className="code-block">{prettyPayload}</pre>
        </div>
      </dialog>
    </div>
  );
}
