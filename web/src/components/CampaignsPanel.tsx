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
    'phone,name\n15550101234,Alice\n15550105678,Bob',
  );
  const [mediaType, setMediaType] = useState<'text' | 'image' | 'file'>('text');
  const [mediaUrl, setMediaUrl] = useState('');
  const [templateText, setTemplateText] = useState(
    '{Hello|Hi|Good {morning|afternoon}} {{name}}, we have an important update for you!',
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
  const sampleVars = parsedRecipients[0]?.variables ?? { name: 'Alice' };
  const preview = (() => {
    void previewSeed;
    return previewTemplate(templateText, sampleVars);
  })();

  const handleCsvUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setRawRecipients(text);
    notify('info', 'CSV loaded', `${parseRecipientsText(text).length} recipient rows detected.`);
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
      notify('error', 'Recipient list is empty', 'Enter at least one WhatsApp phone number.');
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
        `Campaign "${res.campaign.name}" created`,
        `${res.enqueued} messages queued${res.rejected.length > 0 ? `, ${res.rejected.length} numbers rejected` : ''}.`,
      );
      setName('');
      onRefresh();
    } catch (err) {
      notify('error', 'Failed to create campaign', err instanceof Error ? err.message : undefined);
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
      notify('error', 'Campaign action failed', err instanceof Error ? err.message : undefined);
    }
  };

  return (
    <div className="two-col-grid">
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Create Smart Blast Campaign</h2>
            <p className="card-subtitle">
              Use Spintax {'{A|B}'} &amp; variables {'{{name}}'} so every message is unique and avoids spam patterns.
            </p>
          </div>
        </div>

        <form className="form-stack" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label htmlFor="camp-name">
              Campaign Name <span aria-hidden="true">*</span>
            </label>
            <input
              id="camp-name"
              name="campaign_name"
              type="text"
              required
              placeholder="e.g., November End-of-Month Promo"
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
              <span role="img" aria-label="Error">!</span> Campaign name is required.
            </span>
          </div>

          <div className="field">
            <label htmlFor="camp-csv">Import CSV / TXT File (optional)</label>
            <span id="camp-csv-hint" className="hint">
              Example header format: <span className="mono">phone,name,code</span>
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
              Recipients List ({parsedRecipients.length} parsed) <span aria-hidden="true">*</span>
            </label>
            <span id="camp-rec-hint" className="hint">
              One recipient per line: phone number only, or CSV <span className="mono">phone,name,...</span>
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
              <span role="img" aria-label="Error">!</span> Enter at least one recipient number.
            </span>
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="camp-type">Message Type</label>
              <select
                id="camp-type"
                value={mediaType}
                onChange={(e) => setMediaType(e.target.value as 'text' | 'image' | 'file')}
              >
                <option value="text">Text</option>
                <option value="image">Image (URL)</option>
                <option value="file">File / Document (URL)</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="camp-priority">Priority</label>
              <select
                id="camp-priority"
                value={priority}
                onChange={(e) => setPriority(Number(e.target.value))}
              >
                <option value={0}>Normal (0) — Scheduled blast</option>
                <option value={5}>High (5) — Important announcement</option>
              </select>
            </div>
          </div>

          {mediaType !== 'text' ? (
            <div className="field">
              <label htmlFor="camp-media">
                Media URL <span aria-hidden="true">*</span>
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
              Message / Caption Template <span aria-hidden="true">*</span>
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
              <span role="img" aria-label="Error">!</span> Text message template cannot be empty.
            </span>
          </div>

          <div className="preview-box">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
              <strong>Random Preview (Row 1)</strong>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setPreviewSeed((s) => s + 1)}
              >
                Shuffle Preview
              </button>
            </div>
            <div>{preview}</div>
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="camp-dev">Sender Device / Number</label>
              <select
                id="camp-dev"
                value={deviceId}
                onChange={(e) => setDeviceId(e.target.value)}
              >
                <option value="">System Default (Default Number/Device)</option>
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label || d.id}{d.phone_number ? ` · ${d.phone_number}` : ''} ({d.gowa_state})
                  </option>
                ))}
              </select>
            </div>

            <div className="field">
              <label htmlFor="camp-sched">Schedule Start Time (optional)</label>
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
              Auto-failover to another device if primary device has issues (disconnected, timelock, errors, or daily quota reached)
            </label>
          </div>

          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting
              ? 'Creating Campaign...'
              : `Launch Blast (${parsedRecipients.length} recipients)`}
          </button>
        </form>
      </section>

      <section className="card">
        <div className="card-header">
          <div>
            <h2 id={captionId} className="card-title">
              Campaigns ({campaigns.length})
            </h2>
            <p className="card-subtitle">
              Track progress and pause or resume campaigns anytime.
            </p>
          </div>
        </div>

        {campaigns.length === 0 ? (
          <p style={{ color: 'var(--text-muted)' }}>No campaigns created yet.</p>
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
                    {c.sent_count} sent · {c.failed_count} failed · {c.total_count} total ({pct}%) · {formatTimestamp(c.created_at)}
                  </div>

                  <div className="progress-track" aria-label={`Progress ${pct}%`}>
                    <div className="progress-fill" style={{ inlineSize: `${pct}%` }} />
                  </div>

                  <div className="row-actions" style={{ marginTop: '0.65rem' }}>
                    {c.status === 'running' ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-warn"
                        onClick={() => handleCampaignAction(c.id, 'pause')}
                      >
                        Pause
                      </button>
                    ) : null}
                    {c.status === 'paused' ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => handleCampaignAction(c.id, 'resume')}
                      >
                        Resume
                      </button>
                    ) : null}
                    {c.status === 'running' || c.status === 'paused' ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => handleCampaignAction(c.id, 'cancel')}
                      >
                        Cancel Remaining
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleCampaignAction(c.id, 'delete')}
                      >
                        Delete Campaign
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
