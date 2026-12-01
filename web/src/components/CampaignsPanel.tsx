import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { useServerTable } from '../hooks/useServerTable';
import type { Campaign, Device } from '../types';
import { formatTimestamp, parseRecipientsText, previewTemplate, statusLabel } from '../utils';
import { DataTable, type DataTableColumn } from './DataTable';

interface CampaignsPanelProps {
  devices: Device[];
  refreshTick: number;
  onRefresh: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

const CAMPAIGN_STATUS_TABS = [
  { key: 'all', label: 'All' },
  { key: 'running', label: 'Running' },
  { key: 'paused', label: 'Paused' },
  { key: 'completed', label: 'Completed' },
  { key: 'cancelled', label: 'Cancelled' },
];

export function CampaignsPanel({
  devices,
  refreshTick,
  onRefresh,
  notify,
}: CampaignsPanelProps) {
  const captionId = useId();
  const createDialogRef = useRef<HTMLDialogElement>(null);
  const createTitleId = useId();
  const [createModalOpen, setCreateModalOpen] = useState(false);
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

  const [statusFilter, setStatusFilter] = useState('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  const filters = useMemo(() => ({ status: statusFilter }), [statusFilter]);

  useEffect(() => {
    const dialog = createDialogRef.current;
    if (!dialog) return;
    if (createModalOpen && !dialog.open) {
      dialog.showModal();
    } else if (!createModalOpen && dialog.open) {
      dialog.close();
    }
  }, [createModalOpen]);

  useEffect(() => {
    const dialog = createDialogRef.current;
    if (!dialog) return;
    const onClose = () => {
      dialog.returnValue = '';
      setCreateModalOpen(false);
    };
    dialog.addEventListener('close', onClose);
    return () => dialog.removeEventListener('close', onClose);
  }, []);

  const table = useServerTable<Campaign, typeof filters>({
    initialLimit: 10,
    initialSortBy: 'created_at',
    initialSortDir: 'desc',
    filters,
    refreshTick,
    fetcher: ({ limit, offset, search, sort_by, sort_dir, filters: f }) =>
      api.listCampaignsPage({
        status: f.status,
        search,
        sort_by,
        sort_dir,
        limit,
        offset,
      }),
  });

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
      setNameInvalid(false);
      setRecInvalid(false);
      setTplInvalid(false);
      createDialogRef.current?.close();
      table.refresh();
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
    setBusyId(id);
    try {
      if (action === 'pause') await api.pauseCampaign(id);
      else if (action === 'resume') await api.resumeCampaign(id);
      else if (action === 'cancel') await api.cancelCampaign(id);
      else await api.deleteCampaign(id);
      table.refresh();
      onRefresh();
    } catch (err) {
      notify('error', 'Campaign action failed', err instanceof Error ? err.message : undefined);
    } finally {
      setBusyId(null);
    }
  };

  const columns: Array<DataTableColumn<Campaign>> = [
    {
      key: 'name',
      label: 'Campaign',
      sortable: true,
      isRowHeader: true,
      render: (c) => (
        <>
          <strong>{c.name}</strong>
          <div className="mono" style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
            {c.media_type} · {c.requested_device_id || 'Default'}
          </div>
        </>
      ),
    },
    {
      key: 'status',
      label: 'Status',
      width: '125px',
      sortable: true,
      render: (c) => (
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
      ),
    },
    {
      key: 'total_count',
      label: 'Progress',
      width: '210px',
      sortable: true,
      render: (c) => {
        const done = c.sent_count + c.failed_count + c.cancelled_count;
        const pct = c.total_count > 0 ? Math.round((done / c.total_count) * 100) : 0;
        return (
          <div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>
              {c.sent_count}/{c.total_count} sent ({pct}%)
              {c.failed_count > 0 ? ` · ${c.failed_count} failed` : ''}
            </div>
            <div className="progress-track" aria-label={`Progress ${pct}%`}>
              <div className="progress-fill" style={{ inlineSize: `${pct}%` }} />
            </div>
          </div>
        );
      },
    },
    {
      key: 'created_at',
      label: 'Created',
      width: '165px',
      sortable: true,
      render: (c) => (
        <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
          {formatTimestamp(c.created_at)}
        </span>
      ),
    },
    {
      key: 'actions',
      label: 'Actions',
      width: '200px',
      render: (c) => (
        <div className="row-actions">
          {c.status === 'running' ? (
            <button
              type="button"
              className="btn btn-sm btn-warn"
              disabled={busyId === c.id}
              onClick={() => handleCampaignAction(c.id, 'pause')}
            >
              Pause
            </button>
          ) : null}
          {c.status === 'paused' ? (
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={busyId === c.id}
              onClick={() => handleCampaignAction(c.id, 'resume')}
            >
              Resume
            </button>
          ) : null}
          {c.status === 'running' || c.status === 'paused' ? (
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={busyId === c.id}
              onClick={() => handleCampaignAction(c.id, 'cancel')}
            >
              Cancel
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyId === c.id}
              onClick={() => handleCampaignAction(c.id, 'delete')}
            >
              Delete
            </button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="form-stack">
      <div className="page-header">
        <div>
          <h1 className="page-title">Campaigns</h1>
          <p className="page-subtitle">
            Bulk broadcast campaigns with spintax, variables, and scheduling.
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
          <span className="status-pill coral">{table.total} Campaigns</span>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setNameInvalid(false);
              setRecInvalid(false);
              setTplInvalid(false);
              setCreateModalOpen(true);
            }}
          >
            + New Campaign
          </button>
        </div>
      </div>

      <section className="card">
        <div className="card-header">
          <div>
            <h2 id={captionId} className="card-title">
              Campaigns ({table.total})
            </h2>
          </div>
          <button type="button" className="btn btn-sm" onClick={() => table.refresh()}>
            Refresh
          </button>
        </div>

        <DataTable
          ariaLabel="Campaigns"
          labelledBy={captionId}
          columns={columns}
          rows={table.items}
          getRowKey={(c) => c.id}
          total={table.total}
          limit={table.limit}
          offset={table.offset}
          loading={table.loading}
          sortBy={table.sortBy}
          sortDir={table.sortDir}
          onSortChange={table.handleSortChange}
          onPageChange={table.setOffset}
          onLimitChange={table.handleLimitChange}
          searchValue={table.search}
          searchPlaceholder="Search campaign name..."
          onSearchChange={table.setSearch}
          emptyText="No campaigns found."
          filters={
            <div className="filter-pills" role="group" aria-label="Filter campaign status">
              {CAMPAIGN_STATUS_TABS.map((t) => (
                <button
                  key={t.key}
                  type="button"
                  className={`btn btn-sm ${statusFilter === t.key ? 'btn-primary' : ''}`}
                  aria-pressed={statusFilter === t.key}
                  onClick={() => setStatusFilter(t.key)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          }
        />
      </section>

      <dialog
        ref={createDialogRef}
        className="dialog-wide"
        aria-labelledby={createTitleId}
        {...({ closedby: 'closerequest' } as Record<string, string>)}
      >
        <div className="dialog-header">
          <div>
            <h1 id={createTitleId}>New Campaign</h1>
            <p className="hint" style={{ margin: '0.15rem 0 0' }}>
              Supports {'{A|B}'} spintax and {'{{name}}'} variables.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-sm"
            aria-label="Close dialog"
            onClick={() => createDialogRef.current?.close()}
          >
            Close
          </button>
        </div>

        <form onSubmit={handleSubmit} noValidate>
          <div className="dialog-body form-stack">
            <div className="form-grid">
              <div className="field">
                <label htmlFor="camp-name">
                  Campaign Name <span aria-hidden="true">*</span>
                </label>
                <input
                  id="camp-name"
                  name="campaign_name"
                  type="text"
                  required
                  autoFocus
                  placeholder="e.g., November Promo"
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
                  Header format: <span className="mono">phone,name,code</span>
                </span>
                <input
                  id="camp-csv"
                  type="file"
                  accept=".csv,.txt,text/csv,text/plain"
                  aria-describedby="camp-csv-hint"
                  onChange={handleCsvUpload}
                />
              </div>
            </div>

            <div className="two-col-grid">
              <div className="field">
                <label htmlFor="camp-recipients">
                  Recipients ({parsedRecipients.length}) <span aria-hidden="true">*</span>
                </label>
                <span id="camp-rec-hint" className="hint">
                  One per line: phone number or CSV <span className="mono">phone,name,...</span>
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

              <div className="form-stack">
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
                    <strong>Preview (Row 1)</strong>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setPreviewSeed((s) => s + 1)}
                    >
                      Shuffle
                    </button>
                  </div>
                  <div>{preview}</div>
                </div>
              </div>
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
                  <option value={0}>Normal (0)</option>
                  <option value={5}>High (5)</option>
                </select>
              </div>

              <div className="field">
                <label htmlFor="camp-dev">Sender Device</label>
                <select
                  id="camp-dev"
                  value={deviceId}
                  onChange={(e) => setDeviceId(e.target.value)}
                >
                  <option value="">System Default</option>
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.label || d.id}{d.phone_number ? ` · ${d.phone_number}` : ''} ({d.gowa_state})
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label htmlFor="camp-sched">Schedule Start (optional)</label>
                <input
                  id="camp-sched"
                  type="datetime-local"
                  value={scheduledLocal}
                  onChange={(e) => setScheduledLocal(e.target.value)}
                />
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

            <div className="checkbox-row">
              <input
                id="camp-failover"
                type="checkbox"
                checked={autoFailover}
                onChange={(e) => setAutoFailover(e.target.checked)}
              />
              <label htmlFor="camp-failover">
                Auto-failover to another healthy device if unavailable
              </label>
            </div>
          </div>

          <div className="dialog-footer">
            <button
              type="button"
              className="btn"
              onClick={() => createDialogRef.current?.close()}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              {submitting
                ? 'Creating...'
                : `Start Campaign (${parsedRecipients.length} recipients)`}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
