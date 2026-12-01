import { useEffect, useId, useRef } from 'react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  tone?: 'danger' | 'warn';
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = 'Yes, Continue',
  tone = 'danger',
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);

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
      const val = dialog.returnValue;
      dialog.returnValue = '';
      if (val === 'confirm') {
        onConfirm();
      } else {
        onCancel();
      }
    };
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, [onConfirm, onCancel]);

  return (
    <dialog ref={dialogRef} aria-labelledby={titleId} {...({ closedby: 'closerequest' } as Record<string, string>)}>
      <div className="dialog-header">
        <h1 id={titleId}>{title}</h1>
      </div>
      <div className="dialog-body">
        <p style={{ margin: 0 }}>{description}</p>
      </div>
      <form method="dialog" className="dialog-footer">
        <button type="submit" value="cancel" className="btn" autoFocus>
          Cancel
        </button>
        <button
          type="submit"
          value="confirm"
          className={`btn ${tone === 'warn' ? 'btn-warn' : 'btn-danger'}`}
        >
          {confirmLabel}
        </button>
      </form>
    </dialog>
  );
}
