import { type JSX, type ReactNode, useEffect, useSyncExternalStore } from 'react';
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@ui-sdk/react/alert-dialog';

export interface ConfirmOptions {
  title: string;
  body?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface Request {
  id: number;
  options: ConfirmOptions;
  resolve: (confirmed: boolean) => void;
}

// Requests wait in arrival order; ConfirmHost shows the first and replaces the array on every change.
let requests: Request[] = [];
let nextId = 1;
let mountedHosts = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const readRequests = () => requests;

function settle(id: number, confirmed: boolean) {
  const request = requests.find((item) => item.id === id);
  if (!request) return;
  requests = requests.filter((item) => item !== request);
  emit();
  request.resolve(confirmed);
}

/** Asks a question over the page and resolves with the answer. Without a ConfirmHost it uses window.confirm. */
export function confirm(options: ConfirmOptions): Promise<boolean> {
  if (mountedHosts === 0) {
    const text = typeof options.body === 'string' ? `\n\n${options.body}` : '';
    return Promise.resolve(window.confirm(options.title + text));
  }
  return new Promise((resolve) => {
    requests = [...requests, { id: nextId++, options, resolve }];
    emit();
  });
}

/** Renders the questions asked with confirm(). Mount it once, near the app root. */
export function ConfirmHost(): JSX.Element {
  useEffect(() => {
    mountedHosts += 1;
    return () => {
      mountedHosts -= 1;
    };
  }, []);

  const queue = useSyncExternalStore(subscribe, readRequests, readRequests);
  const current = queue[0];
  const options = current?.options;

  return (
    // Keyed by request so each question opens fresh and takes focus.
    <AlertDialog
      key={current?.id ?? 'idle'}
      open={current !== undefined}
      onOpenChange={(open, details) => {
        if (!open && current) settle(current.id, details.returnValue === 'confirm');
      }}
    >
      <AlertDialogBackdrop />
      {options && (
        <AlertDialogContent className="on-page">
          <AlertDialogTitle>{options.title}</AlertDialogTitle>
          {options.body !== undefined && <AlertDialogDescription>{options.body}</AlertDialogDescription>}
          <div data-slot="confirm-actions">
            <AlertDialogClose value="cancel">{options.cancelLabel ?? 'Cancel'}</AlertDialogClose>
            <AlertDialogClose value="confirm" data-variant={options.danger ? 'danger' : 'primary'}>
              {options.confirmLabel}
            </AlertDialogClose>
          </div>
        </AlertDialogContent>
      )}
    </AlertDialog>
  );
}
