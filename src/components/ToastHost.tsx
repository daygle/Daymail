import { CheckCircle2, CircleAlert, Info, X } from 'lucide-react';
import type { Toast } from '../types';
import { cx } from '../lib/utils';

interface ToastHostProps {
  toasts: Toast[];
  onDismiss: (id: number) => void;
}

export function ToastHost({ toasts, onDismiss }: ToastHostProps) {
  return (
    <div className="toast-host" aria-live="polite" aria-atomic="false">
      {toasts.map((toast) => {
        const tone = toast.tone ?? 'info';
        return (
          <div key={toast.id} className={cx('toast', `toast-${tone}`)} role="status">
            <span className="toast-icon" aria-hidden="true">
              {tone === 'success' ? (
                <CheckCircle2 size={17} />
              ) : tone === 'error' ? (
                <CircleAlert size={17} />
              ) : (
                <Info size={17} />
              )}
            </span>
            <span className="toast-message">{toast.message}</span>
            {toast.actionLabel && toast.onAction && (
              <button
                type="button"
                className="toast-action"
                onClick={() => {
                  toast.onAction?.();
                  onDismiss(toast.id);
                }}
              >
                {toast.actionLabel}
              </button>
            )}
            <button
              type="button"
              className="toast-dismiss"
              onClick={() => onDismiss(toast.id)}
              aria-label="Dismiss notification"
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
