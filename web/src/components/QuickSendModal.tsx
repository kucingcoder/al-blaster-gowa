import { useEffect, useId, useRef, useState } from 'react';
import { api } from '../api';
import type { Device } from '../types';
import { previewTemplate } from '../utils';

interface QuickSendModalProps {
  open: boolean;
  devices: Device[];
  onClose: () => void;
  onQueued: () => void;
  notify: (tone: 'success' | 'error', title: string, message?: string) => void;
}

export function QuickSendModal({
  open,
  devices,
  onClose,
  onQueued,
  notify,
}: QuickSendModalProps) {
  const titleId = useId();
  const phoneErrorId = useId();
  const msgErrorId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [phone, setPhone] = useState('');
  const [nameVar, setNameVar] = useState('');
  const [messageType, setMessageType] = useState<'text' | 'image' | 'file'>('text');
  const [mediaUrl, setMediaUrl] = useState('');
  const [message, setMessage] = useState('{Halo|Hai} {{name}}, ini pesan uji dari al-blaster.');
  const [priority, setPriority] = useState(0);
  const [bypassHours, setBypassHours] = useState(false);
  const [deviceId, setDeviceId] = useState('');
  const [autoFailover, setAutoFailover] = useState(false);
  const [scheduledLocal, setScheduledLocal] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [phoneInvalid, setPhoneInvalid] = useState(false);
  const [msgInvalid, setMsgInvalid] = useState(false);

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

    const form = e.currentTarget;
    if (!form.checkValidity()) {
      setPhoneInvalid(!phone.trim());
      setMsgInvalid(messageType === 'text' && !message.trim());
      const firstInvalid = form.querySelector<HTMLElement>(':invalid');
      firstInvalid?.focus();
      return;
    }

    setSubmitting(true);
    try {
      const scheduled_at = scheduledLocal
        ? new Date(scheduledLocal).toISOString()
        : undefined;
      await api.enqueueMessage({
        phone: phone.trim(),
        message,
        message_type: messageType,
        media_url: messageType === 'text' ? '' : mediaUrl.trim(),
        variables: nameVar.trim() ? { name: nameVar.trim() } : {},
        priority,
        bypass_active_hours: bypassHours,
        device_id: deviceId || undefined,
        auto_failover: autoFailover,
        scheduled_at,
      });
      notify('success', 'Pesan masuk antrian', `Tujuan ${phone.trim()} siap diproses worker.`);
      setPhone('');
      setFormError('');
      onQueued();
      dialogRef.current?.close();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gagal memasukkan pesan ke antrian');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog ref={dialogRef} aria-labelledby={titleId} {...({ closedby: 'closerequest' } as Record<string, string>)}>
      <div className="dialog-header">
        <h1 id={titleId}>Kirim Pesan ke Antrian</h1>
        <button
          type="button"
          className="btn btn-sm"
          aria-label="Tutup dialog"
          onClick={() => dialogRef.current?.close()}
        >
          Tutup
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
              <label htmlFor="qs-phone">
                Nomor WhatsApp / JID Grup <span aria-hidden="true">*</span>
              </label>
              <span id="qs-phone-hint" className="hint">
                Contoh: 081234567890, 62812..., atau ...@g.us
              </span>
              <input
                id="qs-phone"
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
                aria-describedby={phoneInvalid ? `qs-phone-hint ${phoneErrorId}` : 'qs-phone-hint'}
                onChange={(e) => {
                  setPhone(e.target.value);
                  if (phoneInvalid && e.target.value.trim()) setPhoneInvalid(false);
                }}
                onBlur={(e) => setPhoneInvalid(!e.target.validity.valid)}
              />
              <span id={phoneErrorId} className="error-msg">
                <span role="img" aria-label="Error">!</span> Masukkan nomor WhatsApp atau JID grup.
              </span>
            </div>

            <div className="field">
              <label htmlFor="qs-name-var">Variabel {'{{name}}'} (opsional)</label>
              <span id="qs-name-hint" className="hint">
                Otomatis menggantikan placeholder {'{{name}}'} pada teks
              </span>
              <input
                id="qs-name-var"
                name="name_var"
                type="text"
                aria-describedby="qs-name-hint"
                value={nameVar}
                onChange={(e) => setNameVar(e.target.value)}
              />
            </div>
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="qs-type">Tipe Pesan</label>
              <select
                id="qs-type"
                name="message_type"
                value={messageType}
                onChange={(e) => setMessageType(e.target.value as 'text' | 'image' | 'file')}
              >
                <option value="text">Teks</option>
                <option value="image">Gambar (URL)</option>
                <option value="file">Dokumen / File (URL)</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="qs-priority">Prioritas Antrian</label>
              <select
                id="qs-priority"
                name="priority"
                value={priority}
                onChange={(e) => setPriority(Number(e.target.value))}
              >
                <option value={0}>Normal (0) — Blast standar</option>
                <option value={5}>Tinggi (5) — Notifikasi penting</option>
                <option value={10}>Urgent / OTP (10) — Jalur cepat</option>
              </select>
            </div>
          </div>

          {messageType !== 'text' ? (
            <div className="field">
              <label htmlFor="qs-media-url">
                URL Media ({messageType === 'image' ? 'Gambar' : 'File'}) <span aria-hidden="true">*</span>
              </label>
              <span id="qs-media-hint" className="hint">
                URL publik media yang dapat diunduh server al-blaster (http:// atau https://)
              </span>
              <input
                id="qs-media-url"
                name="media_url"
                type="url"
                required
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-describedby="qs-media-hint"
                value={mediaUrl}
                onChange={(e) => setMediaUrl(e.target.value)}
              />
            </div>
          ) : null}

          <div className="field">
            <label htmlFor="qs-message">
              {messageType === 'text' ? 'Isi Pesan' : 'Caption'} (mendukung Spintax {'{A|B}'})
            </label>
            <textarea
              id="qs-message"
              name="message"
              required={messageType === 'text'}
              value={message}
              aria-invalid={msgInvalid ? 'true' : 'false'}
              aria-describedby={msgInvalid ? msgErrorId : undefined}
              onChange={(e) => {
                setMessage(e.target.value);
                if (msgInvalid && e.target.value.trim()) setMsgInvalid(false);
              }}
              onBlur={(e) => setMsgInvalid(messageType === 'text' && !e.target.validity.valid)}
            />
            <span id={msgErrorId} className="error-msg">
              <span role="img" aria-label="Error">!</span> Isi pesan teks wajib diisi.
            </span>
          </div>

          <div className="preview-box">
            <strong>Preview Hasil Render:</strong>
            <div>{previewText || '(kosong)'}</div>
          </div>

          <div className="form-grid">
            <div className="field">
              <label htmlFor="qs-device">Perangkat / Nomor Pengirim</label>
              <select
                id="qs-device"
                name="device_id"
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
              <label htmlFor="qs-schedule">Jadwalkan Kirim (opsional)</label>
              <input
                id="qs-schedule"
                name="scheduled_at"
                type="datetime-local"
                value={scheduledLocal}
                onChange={(e) => setScheduledLocal(e.target.value)}
              />
            </div>
          </div>

          <div className="checkbox-row">
            <input
              id="qs-failover"
              type="checkbox"
              checked={autoFailover}
              onChange={(e) => setAutoFailover(e.target.checked)}
            />
            <label htmlFor="qs-failover">
              Ganti nomor otomatis jika perangkat utama bermasalah (terputus, timelock, error, atau kuota habis)
            </label>
          </div>

          <div className="checkbox-row">
            <input
              id="qs-bypass"
              type="checkbox"
              checked={bypassHours}
              onChange={(e) => setBypassHours(e.target.checked)}
            />
            <label htmlFor="qs-bypass">
              Kirim di luar jam aktif jika dibutuhkan (bypass active hours)
            </label>
          </div>
        </div>

        <div className="dialog-footer">
          <button
            type="button"
            className="btn"
            onClick={() => dialogRef.current?.close()}
          >
            Batal
          </button>
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? 'Memasukkan...' : 'Masukkan ke Antrian'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
