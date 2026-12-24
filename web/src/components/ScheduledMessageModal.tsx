import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../api';
import type { Device, ScheduledMessage } from '../types';
import { previewTemplate } from '../utils';

interface ScheduledMessageModalProps {
  open: boolean;
  devices: Device[];
  editing: ScheduledMessage | null;
  onClose: () => void;
  onSaved: () => void;
  notify: (tone: 'success' | 'error', title: string, message?: string) => void;
}

function toLocalDateTimeInput(iso?: string | null): string {
  const d = iso ? new Date(iso) : new Date(Date.now() + 60 * 60 * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function ScheduledMessageModal({
  open,
  devices,
  editing,
  onClose,
  onSaved,
  notify,
}: ScheduledMessageModalProps) {
  const titleId = useId();
  const phoneErrorId = useId();
  const msgErrorId = useId();
  const schedErrorId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [phone, setPhone] = useState('');
  const [nameVar, setNameVar] = useState('');
  const [messageType, setMessageType] = useState<'text' | 'image' | 'file'>('text');
  const [mediaUrl, setMediaUrl] = useState('');
  const [message, setMessage] = useState('');
  const [priority, setPriority] = useState(0);
  const [bypassHours, setBypassHours] = useState(false);
  const [deviceId, setDeviceId] = useState('');
  const [autoFailover, setAutoFailover] = useState(false);
  const [scheduledLocal, setScheduledLocal] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [phoneInvalid, setPhoneInvalid] = useState(false);
  const [msgInvalid, setMsgInvalid] = useState(false);
  const [schedInvalid, setSchedInvalid] = useState(false);

  useEffect(() => {
    if (!open) return;
    setFormError('');
    setPhoneInvalid(false);
    setMsgInvalid(false);
    setSchedInvalid(false);

    if (editing) {
      setPhone(editing.raw_recipient || editing.recipient);
      setNameVar(editing.variables?.name ?? '');
      setMessageType(editing.message_type);
      setMediaUrl(editing.media_url || '');
      setMessage(editing.message || '');
      setPriority(editing.priority);
      setBypassHours(editing.bypass_active_hours);
      setDeviceId(editing.requested_device_id ?? '');
      setAutoFailover(editing.auto_failover);
      setScheduledLocal(toLocalDateTimeInput(editing.scheduled_at));
    } else {
      setPhone('');
      setNameVar('');
      setMessageType('text');
      setMediaUrl('');
      setMessage('');
      setPriority(0);
      setBypassHours(false);
      setDeviceId('');
      setAutoFailover(false);
      setScheduledLocal(toLocalDateTimeInput(null));
    }
  }, [open, editing]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, [onClose]);

  const previewText = previewTemplate(message, nameVar ? { name: nameVar } : {});

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setFormError('');

    const missingPhone = !phone.trim();
    const missingMsg = messageType === 'text' && !message.trim();
    const missingSched = !scheduledLocal;

    if (!e.currentTarget.checkValidity() || missingPhone || missingMsg || missingSched) {
      setPhoneInvalid(missingPhone);
      setMsgInvalid(missingMsg);
      setSchedInvalid(missingSched);
      const firstInvalid = e.currentTarget.querySelector<HTMLElement>(':invalid');
      firstInvalid?.focus();
      return;
    }

    const parsedDate = new Date(scheduledLocal);
    if (Number.isNaN(parsedDate.getTime())) {
      setSchedInvalid(true);
      setFormError('Invalid scheduled date/time.');
      return;
    }

    const variables: Record<string, string> = nameVar.trim() ? { name: nameVar.trim() } : {};
    const scheduled_at = parsedDate.toISOString();

    setSubmitting(true);
    try {
      if (editing) {
        await api.updateScheduledMessage(editing.id, {
          phone: phone.trim(),
          message,
          message_type: messageType,
          media_url: messageType === 'text' ? '' : mediaUrl.trim(),
          variables,
          priority,
          bypass_active_hours: bypassHours,
          device_id: deviceId || undefined,
          clear_device_id: !deviceId && Boolean(editing.requested_device_id),
          auto_failover: autoFailover,
          scheduled_at,
        });
        notify('success', 'Scheduled message updated', `Changes saved for ${phone.trim()}.`);
      } else {
        await api.createScheduledMessage({
          phone: phone.trim(),
          message,
          message_type: messageType,
          media_url: messageType === 'text' ? '' : mediaUrl.trim(),
          variables,
          priority,
          bypass_active_hours: bypassHours,
          device_id: deviceId || undefined,
          auto_failover: autoFailover,
          scheduled_at,
        });
        notify('success', 'Message scheduled', `Will be sent to ${phone.trim()} at the scheduled time.`);
      }
      onSaved();
      dialogRef.current?.close();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save scheduled message');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog ref={dialogRef} aria-labelledby={titleId} {...({ closedby: 'closerequest' } as Record<string, string>)}>
      <div className="dialog-header">
        <h1 id={titleId}>{editing ? `Edit Scheduled Message #${editing.id}` : 'Schedule Message'}</h1>
        <button
          type="button"
          className="btn btn-sm"
          aria-label="Close dialog"
          onClick={() => dialogRef.current?.close()}
        >
          Close
        </button>
      </div>

      <form onSubmit={handleSubmit} noValidate>
        <div className="dialog-body form-stack">
          {formError ? (
            <div className="status-pill danger" role="alert">
              {formError}
            </div>
          ) : null}

          <div className="form-grid">
            <div className="field">
              <label htmlFor="sm-phone">
                WhatsApp Number / Group JID <span aria-hidden="true">*</span>
              </label>
              <span id="sm-phone-hint" className="hint">
                Examples: 6281234567890, 08123456789, or ...@g.us
              </span>
              <input
                id="sm-phone"
                name="phone"
                type="text"
                inputMode="tel"
                required
                autoFocus
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={phone}
                aria-invalid={phoneInvalid ? 'true' : 'false'}
                aria-describedby={phoneInvalid ? `sm-phone-hint ${phoneErrorId}` : 'sm-phone-hint'}
                onChange={(e) => {
                  setPhone(e.target.value);
                  if (phoneInvalid && e.target.value.trim()) setPhoneInvalid(false);
                }}
              />
              <span id={phoneErrorId} className="error-msg">
                <span role="img" aria-label="Error">!</span> Enter a WhatsApp number or group JID.
              </span>
            </div>

            <div className="field">
              <label htmlFor="sm-schedule">
                Scheduled Time <span aria-hidden="true">*</span>
              </label>
              <span id="sm-sched-hint" className="hint">
                Sent once at this date &amp; time, then removed automatically
              </span>
              <input
                id="sm-schedule"
                name="scheduled_at"
                type="datetime-local"
                required
                value={scheduledLocal}
                aria-invalid={schedInvalid ? 'true' : 'false'}
                aria-describedby={schedInvalid ? `sm-sched-hint ${schedErrorId}` : 'sm-sched-hint'}
                onChange={(e) => {
                  setScheduledLocal(e.target.value);
                  if (schedInvalid && e.target.value) setSchedInvalid(false);
                }}
              />
              <span id={schedErrorId} className="error-msg">
                <span role="img" aria-label="Error">!</span> Select a scheduled date and time.
              </span>
            </div>
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="sm-name-var">Variable {'{{name}}'} (optional)</label>
              <input
                id="sm-name-var"
                name="name_var"
                type="text"
                value={nameVar}
                onChange={(e) => setNameVar(e.target.value)}
              />
            </div>

            <div className="field">
              <label htmlFor="sm-type">Message Type</label>
              <select
                id="sm-type"
                name="message_type"
                value={messageType}
                onChange={(e) => setMessageType(e.target.value as 'text' | 'image' | 'file')}
              >
                <option value="text">Text</option>
                <option value="image">Image (URL)</option>
                <option value="file">Document / File (URL)</option>
              </select>
            </div>
          </div>

          {messageType !== 'text' ? (
            <div className="field">
              <label htmlFor="sm-media-url">
                Media URL ({messageType === 'image' ? 'Image' : 'File'}) <span aria-hidden="true">*</span>
              </label>
              <input
                id="sm-media-url"
                name="media_url"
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
            <label htmlFor="sm-message">
              {messageType === 'text' ? 'Message Body' : 'Caption'} (supports Spintax {'{A|B}'})
            </label>
            <textarea
              id="sm-message"
              name="message"
              required={messageType === 'text'}
              value={message}
              aria-invalid={msgInvalid ? 'true' : 'false'}
              aria-describedby={msgInvalid ? msgErrorId : undefined}
              onChange={(e) => {
                setMessage(e.target.value);
                if (msgInvalid && e.target.value.trim()) setMsgInvalid(false);
              }}
            />
            <span id={msgErrorId} className="error-msg">
              <span role="img" aria-label="Error">!</span> Text message body is required.
            </span>
          </div>

          <div className="preview-box">
            <strong>Rendered Preview:</strong>
            <div>{previewText || '(empty)'}</div>
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="sm-device">Sender Device / Number</label>
              <select
                id="sm-device"
                name="device_id"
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
              <label htmlFor="sm-priority">Queue Priority</label>
              <select
                id="sm-priority"
                name="priority"
                value={priority}
                onChange={(e) => setPriority(Number(e.target.value))}
              >
                <option value={0}>Normal (0) — Standard</option>
                <option value={5}>High (5) — Important notification</option>
                <option value={10}>Urgent / OTP (10) — Fast lane</option>
              </select>
            </div>
          </div>

          <div className="checkbox-row">
            <input
              id="sm-failover"
              type="checkbox"
              checked={autoFailover}
              onChange={(e) => setAutoFailover(e.target.checked)}
            />
            <label htmlFor="sm-failover">
              Auto-failover to another healthy device
            </label>
          </div>

          <div className="checkbox-row">
            <input
              id="sm-bypass"
              type="checkbox"
              checked={bypassHours}
              onChange={(e) => setBypassHours(e.target.checked)}
            />
            <label htmlFor="sm-bypass">
              Bypass active hours
            </label>
          </div>
        </div>

        <div className="dialog-footer">
          <button
            type="button"
            className="btn"
            onClick={() => dialogRef.current?.close()}
          >
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting
              ? 'Saving...'
              : editing
                ? 'Save Changes'
                : 'Schedule Message'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
