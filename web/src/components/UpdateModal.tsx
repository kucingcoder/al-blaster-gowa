import { useEffect, useId, useRef, useState } from 'react';
import type { UpdateStatus } from '../types';
import { formatTimestamp } from '../utils';

interface UpdateModalProps {
  open: boolean;
  status: UpdateStatus | null;
  checking: boolean;
  onCheckAgain: () => void;
  onClose: () => void;
  notify: (tone: 'success' | 'error' | 'info', title: string, message?: string) => void;
}

const DEFAULT_UPDATE_CMD = 'sudo apt-get update && sudo apt-get install --only-upgrade al-blaster';

export function UpdateModal({
  open,
  status,
  checking,
  onCheckAgain,
  onClose,
  notify,
}: UpdateModalProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open && !dialog.open) {
      setCopied(false);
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

  const cmd = status?.update_command || DEFAULT_UPDATE_CMD;
  const isDocker = cmd.startsWith('docker ');

  const copyCommand = async () => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopied(true);
      notify('success', 'Update command copied', 'Paste and run it on your server terminal.');
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      notify('error', 'Failed to copy command');
    }
  };

  const hasUpdate = Boolean(status?.update_available);

  return (
    <dialog ref={dialogRef} aria-labelledby={titleId} {...({ closedby: 'any' } as Record<string, string>)}>
      <div className="dialog-header">
        <div>
          <h1 id={titleId}>
            {hasUpdate ? `Update Available: v${status?.latest_version}` : 'al-blaster Software Update'}
          </h1>
          <p className="hint" style={{ margin: '0.15rem 0 0' }}>
            Current version: <span className="mono">v{status?.current_version || '—'}</span>
            {status?.latest_version ? (
              <>
                {' '}· Latest: <span className="mono">v{status.latest_version}</span>
              </>
            ) : null}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => dialogRef.current?.close()}
        >
          Close
        </button>
      </div>

      <div className="dialog-body form-stack">
        {hasUpdate ? (
          <div className="secret-reveal-banner" style={{ gap: '0.45rem' }}>
            <strong>A newer version (v{status?.latest_version}) is ready to install.</strong>
            <span className="hint">
              Updating upgrades only <span className="mono">al-blaster</span> and keeps your WhatsApp
              sessions, database, and settings intact.
            </span>
          </div>
        ) : status?.check_error ? (
          <div className="status-pill warn" style={{ whiteSpace: 'normal', alignSelf: 'flex-start' }}>
            Could not reach update server ({status.check_error}). You can still run the update command below manually.
          </div>
        ) : (
          <div className="status-pill ok" style={{ alignSelf: 'flex-start' }}>
            You are running the latest version.
          </div>
        )}

        <div className="form-stack" style={{ gap: '0.55rem' }}>
          <strong style={{ fontSize: '0.9rem' }}>
            {isDocker
              ? 'How to update your Docker container'
              : 'How to update on your Ubuntu / Debian server'}
          </strong>
          <ol className="form-stack" style={{ margin: 0, paddingInlineStart: '1.25rem', gap: '0.45rem', fontSize: '0.88rem' }}>
            <li>
              {isDocker
                ? 'Open a terminal in your Docker Compose directory.'
                : 'Open your server terminal (via SSH or console).'}
            </li>
            <li>Run the command below to update <span className="mono">al-blaster</span>:</li>
          </ol>

          <div className="code-block-wrap">
            <pre className="code-block" style={{ paddingRight: '5.5rem' }}>{cmd}</pre>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              autoFocus
              style={{ position: 'absolute', top: '0.55rem', right: '0.55rem' }}
              onClick={() => void copyCommand()}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>

          <ol start={3} className="form-stack" style={{ margin: 0, paddingInlineStart: '1.25rem', gap: '0.35rem', fontSize: '0.88rem' }}>
            <li>
              {isDocker
                ? 'Wait for the container to recreate, then reload this browser tab.'
                : 'Wait ~10 seconds for the service to restart, then reload this browser tab.'}
            </li>
          </ol>
        </div>

        {status?.checked_at ? (
          <div className="hint">Last checked: {formatTimestamp(status.checked_at)}</div>
        ) : null}
      </div>

      <div className="dialog-footer" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn"
            disabled={checking}
            onClick={onCheckAgain}
          >
            {checking ? 'Checking...' : 'Check Again'}
          </button>
          {status?.release_url ? (
            <a
              className="btn"
              href={status.release_url}
              target="_blank"
              rel="noreferrer"
              style={{ textDecoration: 'none' }}
            >
              Release Notes
            </a>
          ) : null}
        </div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => dialogRef.current?.close()}
        >
          Done
        </button>
      </div>
    </dialog>
  );
}
