import { useId, useState } from 'react';
import { api } from '../api';
import type { Campaign, Device } from '../types';
import { formatTimestamp, parseRecipientsText, previewTemplate, statusLabel } from '../utils';

interface CampaignsPanelProps {
  campaigns: Campaign[];
  devices: Device[];
  onRefresh: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

export function CampaignsPanel({
  campaigns,
  devices,
  onRefresh,
  notify,
}: CampaignsPanelProps) {
  const captionId = useId();
  const [name, setName] = useState('');
  const [rawRecipients, setRawRecipients] = useState(
    'phone,name\n081234567890,Budi\n081298765432,Siti',
  );
  const [mediaType, setMediaType] = useState<'text' | 'image' | 'file'>('text');
  const [mediaUrl, setMediaUrl] = useState('');
  const [templateText, setTemplateText] = useState(
    '{Halo|Hai|Selamat {pagi|siang}} {{name}}, ada info penting untuk Anda!',
  );
  const [priority, setPriority] = useState(0);
  const [deviceId, setDeviceId] = useState('');
  const [autoFailover, setAutoFailover] = useState(false);
  const [scheduledLocal, setScheduledLocal] = useState('');
  const [previewSeed, setPreviewSeed] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [nameInvalid, setNameInvalid] = useState(false);
  const [recInvalid, setRecInvalid] = useState(false);
  const [tplInvalid, setTplInvalid] = useState(false);

  const parsedRecipients = parseRecipientsText(rawRecipients);
  const sampleVars = parsedRecipients[0]?.variables ?? { name: 'Budi' };
  const preview = (() => {
    void previewSeed;
    return previewTemplate(templateText, sampleVars);
  })();

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setRawRecipients(text);
    notify('info', 'CSV dimuat', `${parseRecipientsText(text).length} baris penerima terdeteksi.`);
    e.target.value = '';
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!e.currentTarget.checkValidity()) {
      setNameInvalid(!name.trim());
      setRecInvalid(!rawRecipients.trim());
      setTplInvalid(mediaType === 'text' && !templateText.trim());
      e.currentTarget.querySelector<HTMLElement>(':invalid')?.focus();
      return;
    }
    if (parsedRecipients.length === 0) {
      notify('error', 'Daftar penerima kosong', 'Masukkan minimal satu nomor WhatsApp.');
      return;
    }

    setSubmitting(true);
    try {
      const scheduled_at = scheduledLocal ? new Date(scheduledLocal).toISOString() : undefined;
      const res = await api.bulkEnqueue({
        campaign_name: name.trim(),
        template_text: templateText,
        message_type: mediaType,
        media_url: mediaType === 'text' ? '' : mediaUrl.trim(),
        priority,
        device_id: deviceId || undefined,
        auto_failover: autoFailover,
        scheduled_at,
        recipients: parsedRecipients,
      });

      notify(
        'success',
        `Campaign "${res.campaign.name}" dibuat`,
        `${res.enqueued} pesan masuk antrian${res.rejected.length > 0 ? `, ${res.rejected.length} nomor ditolak` : ''}.`,
      );
      setName('');
      onRefresh();
    } catch (err) {
      notify('error', 'Gagal membuat campaign', err instanceof Error ? err.message : undefined);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCampaignAction = async (
    id: string,
    action: 'pause' | 'resume' | 'cancel' | 'delete',
  ) => {
    try {
      if (action === 'pause') await api.pauseCampaign(id);
      else if (action === 'resume') await api.resumeCampaign(id);
      else if (action === 'cancel') await api.cancelCampaign(id);
      else await api.deleteCampaign(id);
      onRefresh();
    } catch (err) {
      notify('error', 'Aksi campaign gagal', err instanceof Error ? err.message : undefined);
    }
  };

  return (
    <div className="two-col-grid">
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Buat Campaign Blast Cerdas</h2>
            <p className="card-subtitle">
              Gunakan Spintax {'{A|B}'} &amp; variabel {'{{name}}'} agar tiap pesan unik dan aman dari pola spam.
            </p>
          </div>
        </div>

        <form className="form-stack" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="camp-name">
              Nama Campaign <span aria-hidden="true">*</span>
            </label>
            <input
              id="camp-name"
              name="campaign_name"
              type="text"
              required
              placeholder="Contoh: Promo Akhir Bulan November"
              aria-invalid={nameInvalid ? 'true' : 'false'}
              aria-describedby={nameInvalid ? 'camp-name-err' : undefined}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (nameInvalid && e.target.value.trim()) setNameInvalid(false);
              }}
              onBlur={(e) => setNameInvalid(!e.target.validity.valid)}
            />
            <span id="camp-name-err" className="error-msg">
              <span role="img" aria-label="Error">!</span> Nama campaign wajib diisi.
            </span>
          </div>

          <div className="field">
            <label htmlFor="camp-csv">Import File CSV / TXT (opsional)</label>
            <span id="camp-csv-hint" className="hint">
              Format header contoh: <span className="mono">phone,name,kode</span>
            </span>
            <input
              id="camp-csv"
              type="file"
              accept=".csv,.txt,text/csv,text/plain"
              aria-describedby="camp-csv-hint"
              onChange={handleCsvUpload}
            />
          </div>

          <div className="field">
            <label htmlFor="camp-recipients">
              Daftar Penerima ({parsedRecipients.length} terbaca) <span aria-hidden="true">*</span>
            </label>
            <span id="camp-rec-hint" className="hint">
              Satu penerima per baris: nomor saja, atau CSV <span className="mono">phone,name,...</span>
            </span>
            <textarea
              id="camp-recipients"
              required
              className="mono"
              aria-invalid={recInvalid ? 'true' : 'false'}
              aria-describedby={recInvalid ? 'camp-rec-hint camp-rec-err' : 'camp-rec-hint'}
              value={rawRecipients}
              onChange={(e) => {
                setRawRecipients(e.target.value);
                if (recInvalid && e.target.value.trim()) setRecInvalid(false);
              }}
              onBlur={(e) => setRecInvalid(!e.target.validity.valid)}
            />
            <span id="camp-rec-err" className="error-msg">
              <span role="img" aria-label="Error">!</span> Masukkan minimal satu nomor penerima.
            </span>
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="camp-type">Tipe Pesan</label>
              <select
                id="camp-type"
                value={mediaType}
                onChange={(e) => setMediaType(e.target.value as 'text' | 'image' | 'file')}
              >
                <option value="text">Teks</option>
                <option value="image">Gambar (URL)</option>
                <option value="file">File / Dokumen (URL)</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="camp-priority">Prioritas</label>
              <select
                id="camp-priority"
                value={priority}
                onChange={(e) => setPriority(Number(e.target.value))}
              >
                <option value={0}>Normal (0) — Blast terjadwal</option>
                <option value={5}>Tinggi (5) — Pengumuman penting</option>
              </select>
            </div>
          </div>

          {mediaType !== 'text' ? (
            <div className="field">
              <label htmlFor="camp-media">
                URL Media <span aria-hidden="true">*</span>
              </label>
              <input
                id="camp-media"
                type="url"
                required
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={mediaUrl}
                onChange={(e) => setMediaUrl(e.target.value)}
              />
            </div>
          ) : null}

          <div className="field">
            <label htmlFor="camp-tpl">
              Template Pesan / Caption <span aria-hidden="true">*</span>
            </label>
            <textarea
              id="camp-tpl"
              required={mediaType === 'text'}
              aria-invalid={tplInvalid ? 'true' : 'false'}
              aria-describedby={tplInvalid ? 'camp-tpl-err' : undefined}
              value={templateText}
              onChange={(e) => {
                setTemplateText(e.target.value);
                if (tplInvalid && e.target.value.trim()) setTplInvalid(false);
              }}
              onBlur={(e) => setTplInvalid(mediaType === 'text' && !e.target.validity.valid)}
            />
            <span id="camp-tpl-err" className="error-msg">
              <span role="img" aria-label="Error">!</span> Template pesan teks tidak boleh kosong.
            </span>
          </div>

          <div className="preview-box">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
              <strong>Preview Acak (Baris 1)</strong>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setPreviewSeed((s) => s + 1)}
              >
                Acak Preview
              </button>
            </div>
            <div>{preview}</div>
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="camp-dev">Perangkat / Nomor Pengirim</label>
              <select
                id="camp-dev"
                value={deviceId}
                onChange={(e) => setDeviceId(e.target.value)}
              >
                <option value="">Default Sistem (Nomor/Akun Default)</option>
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label || d.id}{d.phone_number ? ` · ${d.phone_number}` : ''} ({d.gowa_state})
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="camp-sched">Mulai Kirim Pada (opsional)</label>
              <input
                id="camp-sched"
                type="datetime-local"
                value={scheduledLocal}
                onChange={(e) => setScheduledLocal(e.target.value)}
              />
            </div>
          </div>

          <div className="checkbox-row">
            <input
              id="camp-failover"
              type="checkbox"
              checked={autoFailover}
              onChange={(e) => setAutoFailover(e.target.checked)}
            />
            <label htmlFor="camp-failover">
              Ganti nomor otomatis jika perangkat utama bermasalah (terputus, timelock, error, atau kuota habis)
            </label>
          </div>

          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting
              ? 'Memasukkan Campaign...'
              : `Jalankan Blast (${parsedRecipients.length} penerima)`}
          </button>
        </form>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h2 id={captionId} className="card-title">
              Daftar Campaign ({campaigns.length})
            </h2>
            <p className="card-subtitle">
              Pantau progres dan jeda/lanjutkan campaign kapan saja.
            </p>
          </div>
        </div>

        {campaigns.length === 0 ? (
          <p style={{ color: 'var(--text-muted)' }}>Belum ada campaign yang dibuat.</p>
        ) : (
          <div className="form-stack" role="region" aria-labelledby={captionId}>
            {campaigns.map((c) => {
              const done = c.sent_count + c.failed_count + c.cancelled_count;
              const pct = c.total_count > 0 ? Math.round((done / c.total_count) * 100) : 0;
              return (
                <article
                  key={c.id}
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '0.85rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', alignItems: 'center' }}>
                    <strong>{c.name}</strong>
                    <span
                      className={`status-pill ${
                        c.status === 'completed'
                          ? 'ok'
                          : c.status === 'running'
                            ? 'info'
                            : c.status === 'paused'
                              ? 'warn'
                              : 'danger'
                      }`}
                    >
                      {statusLabel(c.status)}
                    </span>
                  </div>

                  <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', margin: '0.4rem 0' }}>
                    {c.sent_count} terkirim · {c.failed_count} gagal · {c.total_count} total ({pct}%) · {formatTimestamp(c.created_at)}
                  </div>

                  <div className="progress-track" aria-label={`Progres ${pct}%`}>
                    <div className="progress-fill" style={{ inlineSize: `${pct}%` }} />
                  </div>

                  <div className="row-actions" style={{ marginTop: '0.65rem' }}>
                    {c.status === 'running' ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-warn"
                        onClick={() => handleCampaignAction(c.id, 'pause')}
                      >
                        Jeda
                      </button>
                    ) : null}
                    {c.status === 'paused' ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => handleCampaignAction(c.id, 'resume')}
                      >
                        Lanjutkan
                      </button>
                    ) : null}
                    {c.status === 'running' || c.status === 'paused' ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => handleCampaignAction(c.id, 'cancel')}
                      >
                        Batalkan Sisa
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleCampaignAction(c.id, 'delete')}
                      >
                        Hapus Campaign
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
