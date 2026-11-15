import { useEffect, useRef, useState, type JSX } from 'react';
import { createToaster, Toast, ToastClose, ToastRegion, ToastTitle } from '@ui-sdk/react/toast';
import { XIcon } from 'lucide-react';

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
 * The notices the app owns, shown along the bottom edge. The store is the only clock: each toast stays
 * until its notice leaves the list, and a dismissal the reader makes is handed back through `onDismiss`.
 */
export function Toasts({ notices, onDismiss }: ToastsProps): JSX.Element {
  const [toaster] = useState(() => createToaster());
  const shown = useRef(new Set<number>());
  const onDismissRef = useRef(onDismiss);

  useEffect(() => {
    onDismissRef.current = onDismiss;
  });

  useEffect(() => {
    const ids = new Set(notices.map((notice) => notice.id));
    for (const notice of notices) {
      if (shown.current.has(notice.id)) continue;
      shown.current.add(notice.id);
      toaster(notice.text, {
        id: String(notice.id),
        type: notice.kind,
        duration: Infinity,
        // Our own dismissals report as 'imperative'; only the reader's go back to the store.
        onDismiss: ({ reason }) => {
          if (reason !== 'imperative') onDismissRef.current(notice.id);
        },
      });
    }
    for (const id of shown.current) {
      if (ids.has(id)) continue;
      shown.current.delete(id);
      toaster.dismiss(String(id));
    }
  }, [notices, toaster]);

  useEffect(
    () => () => {
      shown.current.clear();
      toaster.dismiss();
    },
    [toaster]
  );

  return (
    <ToastRegion toaster={toaster} side="bottom" align="center" expanded aria-label="Notifications">
      {() => (
        <Toast className="on-page">
          <ToastTitle />
          <ToastClose aria-label="Dismiss">
            <XIcon aria-hidden="true" size={14} />
          </ToastClose>
        </Toast>
      )}
    </ToastRegion>
  );
}
