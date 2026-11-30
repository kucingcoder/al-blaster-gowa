import { useEffect, useRef } from 'react';
import type { ToastItem } from '../types';

interface ToastRegionProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

function ToastCard({
  toast,
  onDismiss,
}: {
  toast: ToastItem;
  onDismiss: (id: string) => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const pausedRef = useRef(false);

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;

    const modalOpen = Boolean(document.querySelector('dialog:modal'));
    if (!modalOpen && typeof el.showPopover === 'function') {
      try {
        el.showPopover();
      } catch {
        // ignore if already open
      }
    }

    const startTimer = () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        if (!pausedRef.current) onDismiss(toast.id);
      }, 5000);
    };

    startTimer();
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      if (typeof el.hidePopover === 'function') {
        try {
          el.hidePopover();
        } catch {
          // ignore
        }
      }
    };
  }, [toast.id, onDismiss]);

  return (
    <div
      ref={cardRef}
      id={`toast-${toast.id}`}
      {...({ popover: 'manual' } as Record<string, string>)}
      className={`toast-card ${toast.tone}`}
      onFocusCapture={() => {
        pausedRef.current = true;
      }}
      onBlurCapture={() => {
        pausedRef.current = false;
      }}
    >
      <div className="toast-body">
        <strong>{toast.title}</strong>
        {toast.message ? <p>{toast.message}</p> : null}
      </div>
      <button
        type="button"
        className="btn btn-sm"
        aria-label="Dismiss notification"
        onClick={() => onDismiss(toast.id)}
      >
        ×
      </button>
    </div>
  );
}

export function ToastRegion({ toasts, onDismiss }: ToastRegionProps) {
  const liveText =
    toasts.length > 0
      ? `${toasts[toasts.length - 1].title}${toasts[toasts.length - 1].message ? `: ${toasts[toasts.length - 1].message}` : ''}`
      : '';

  return (
    <div role="region" aria-label="Notifications" className="toast-region">
      <div className="visually-hidden" aria-live="polite">
        {liveText}
      </div>
      {toasts.map((t) => (
        <ToastCard key={t.id} toast={t} onDismiss={onDismiss} />
      ))}
    </div>
  );
}
