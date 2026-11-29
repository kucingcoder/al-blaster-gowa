import { useEffect, useId, useRef } from 'react';
import type { Message } from '../types';
import { formatTimestamp, priorityLabel, statusLabel } from '../utils';

interface MessageDetailModalProps {
  message: Message | null;
  onClose: () => void;
}

export function MessageDetailModal({ message, onClose }: MessageDetailModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (message && !dialog.open) {
      dialog.showModal();
    } else if (!message && dialog.open) {
      dialog.close();
    }
  }, [message]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);

    // Fallback for browsers without native `<dialog closedby="any">` support
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) dialog.close();
      };
      dialog.addEventListener('pointerdown', onDown);
      dialog.addEventListener('pointerup', onUp);
      return () => {
        dialog.removeEventListener('close', handleClose);
        dialog.removeEventListener('pointerdown', onDown);
        dialog.removeEventListener('pointerup', onUp);
      };
    }

    return () => dialog.removeEventListener('close', handleClose);
  }, [onClose]);

  return (
    <dialog ref={dialogRef} aria-labelledby={titleId} {...({ closedby: 'any' } as Record<string, string>)}>
      <div className="dialog-header">
        <h1 id={titleId}>Detail Pesan #{message?.id ?? ''}</h1>
        <button
          type="button"
          className="btn btn-sm"
          autoFocus
          onClick={() => dialogRef.current?.close()}
        >
          Tutup
        </button>
      </div>

      {message ? (
        <div className="dialog-body form-stack">
          <div className="form-grid">
            <div>
              <strong>Penerima</strong>
              <div className="mono">{message.recipient}</div>
            </div>
            <div>
              <strong>Status &amp; Prioritas</strong>
              <div>
                {statusLabel(message.status)} · {priorityLabel(message.priority)} ({message.priority})
              </div>
            </div>
            <div>
              <strong>Perangkat</strong>
              <div className="mono">
                {message.device_id_used || message.requested_device_id || 'Default'}
                {message.auto_failover ? ' (Failover otomatis aktif)' : ' (Tetap di nomor ini)'}
              </div>
            </div>
            <div>
              <strong>WhatsApp Message ID</strong>
              <div className="mono">{message.gowa_message_id || '—'}</div>
            </div>
            <div>
              <strong>Dibuat</strong>
              <div>{formatTimestamp(message.created_at)}</div>
            </div>
            <div>
              <strong>Terkirim</strong>
              <div>{formatTimestamp(message.sent_at)}</div>
            </div>
          </div>

          <div>
            <strong>Template Asli</strong>
            <div className="preview-box">{message.template_text || '(kosong)'}</div>
          </div>

          <div>
            <strong>Teks Final yang Dikirim</strong>
            <div className="preview-box">{message.rendered_text || '(belum dirender/dikirim)'}</div>
          </div>

          {message.media_url ? (
            <div>
              <strong>Media URL ({message.message_type})</strong>
              <div className="mono">{message.media_url}</div>
            </div>
          ) : null}

          {message.last_error ? (
            <div>
              <strong>Error Terakhir (Percobaan {message.attempts}/{message.max_attempts})</strong>
              <div className="status-pill danger">{message.last_error}</div>
            </div>
          ) : null}
        </div>
      ) : null}
    </dialog>
  );
}
