import { type JSX, type ReactNode, useEffect } from 'react';
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  createConfirm,
} from '@ui-sdk/react/alert-dialog';

export interface ConfirmOptions {
  title: string;
  body?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface Question extends ConfirmOptions {
  /** Where the focus goes back to once the question is answered. */
  from: Element | null;
}

// UI SDK's own queue: questions wait their turn, and one dialog shows the first.
const ask = createConfirm<Question>();
let mountedHosts = 0;
let answering: Element | null = null;

/**
 * Where to put the focus back. A question is often asked from a menu item, which is gone by the time
 * the answer comes; the button that opened its menu is still there.
 */
function returnTarget(): Element | null {
  const active = document.activeElement;
  const opener = active?.closest('[role="menu"]')?.getAttribute('aria-labelledby');
  return (opener ? document.getElementById(opener) : null) ?? active;
}

/** Asks a question over the page and resolves with the answer. Without a ConfirmHost it uses window.confirm. */
export function confirm(options: ConfirmOptions): Promise<boolean> {
  if (mountedHosts === 0) {
    const text = typeof options.body === 'string' ? `\n\n${options.body}` : '';
    return Promise.resolve(window.confirm(options.title + text));
  }
  return ask({ ...options, from: returnTarget() });
}

/** Renders the questions asked with confirm(). Mount it once, near the app root. */
export function ConfirmHost(): JSX.Element {
  useEffect(() => {
    mountedHosts += 1;
    return () => {
      mountedHosts -= 1;
    };
  }, []);

  return (
    <AlertDialog controller={ask.controller}>
      <AlertDialogBackdrop />
      <AlertDialogContent<Question>
        className="on-page"
        finalFocus={() => (answering?.isConnected ? (answering as HTMLElement) : null)}
      >
        {(state) => {
          const question = state.payload;
          if (!question) return null;
          answering = question.from;
          return (
            <>
              <AlertDialogTitle>{question.title}</AlertDialogTitle>
              {question.body !== undefined && <AlertDialogDescription>{question.body}</AlertDialogDescription>}
              <div data-slot="confirm-actions">
                <AlertDialogClose value="cancel">{question.cancelLabel ?? 'Cancel'}</AlertDialogClose>
                <AlertDialogClose value="confirm" data-variant={question.danger ? 'danger' : 'primary'}>
                  {question.confirmLabel}
                </AlertDialogClose>
              </div>
            </>
          );
        }}
      </AlertDialogContent>
    </AlertDialog>
  );
}
