import type { JSX } from 'react';

export interface ToastNotice {
  id: number;
  kind: 'error' | 'info';
  text: string;
}

export interface ToastsProps {
  notices: ToastNotice[];
  onDismiss: (id: number) => void;
}

/**
 * The notices the app owns, shown along the bottom edge. UI SDK's toaster keeps a queue and timers of its own,
 * so this renders plain elements; the store decides what is in the list and when it leaves.
 */
export function Toasts({ notices, onDismiss }: ToastsProps): JSX.Element | null {
  if (notices.length === 0) return null;
  return (
    <div data-slot="toasts" role="status" aria-live="polite">
      {notices.map((notice) => (
        <div key={notice.id} data-slot="toast" data-kind={notice.kind}>
          <span data-slot="toast-text">{notice.text}</span>
          <button type="button" data-slot="toast-dismiss" onClick={() => onDismiss(notice.id)}>
            Dismiss
          </button>
        </div>
      ))}
    </div>
  );
}
