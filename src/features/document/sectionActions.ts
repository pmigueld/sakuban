import { createMenuController } from '@ui-sdk/core/menu';

export const sectionActionsMenu = createMenuController();

export function focusSelectedElement(): void {
  requestAnimationFrame(() => {
    document.querySelector<HTMLElement>('[data-ref][aria-current="true"]')?.focus({ preventScroll: true });
  });
}

export function openSectionActionsMenu(): void {
  if (sectionActionsMenu.isOpen()) return;
  void sectionActionsMenu.open({ focus: 'first' }).then((result) => {
    if (result.reason === 'escape-key') focusSelectedElement();
  });
}
