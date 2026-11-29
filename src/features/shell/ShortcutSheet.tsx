import { Fragment, type JSX } from 'react';
import { setShortcutSheetOpen } from '../../store/actions';
import { useApp } from '../../store/store';
import { Dialog } from '../../ui/Dialog';
import { usePreferences } from '../theme/usePreferences';
import { shortcutCombos, shortcutGroups, shortcutKeys } from './shortcuts';

function SheetBody(): JSX.Element {
  const { readOnly } = usePreferences();
  return (
    <>
      <p className="shortcut-note">⌘ is Cmd on macOS and Ctrl elsewhere.</p>
      <div className="shortcut-sheet">
        {shortcutGroups(readOnly).map((group) => (
          <section key={group.name} className="shortcut-group" aria-label={group.name}>
            <h3 className="ui-label">{group.name}</h3>
            <dl className="shortcut-rows">
              {group.rows.map((shortcut) => (
                <div key={shortcut.id} className="shortcut-row" data-shortcut={shortcut.id} data-keys={shortcutKeys(shortcut.id)}>
                  <dt>
                    {shortcutCombos(shortcut).map((combo, index) => (
                      <Fragment key={combo}>
                        {index > 0 && <span className="shortcut-or">or</span>}
                        <span className="ui-kbd">{combo}</span>
                      </Fragment>
                    ))}
                  </dt>
                  <dd>{shortcut.label}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </>
  );
}

export function ShortcutSheet(): JSX.Element {
  const open = useApp((state) => state.shortcutSheetOpen);
  return (
    <Dialog open={open} onOpenChange={setShortcutSheetOpen} title="Keyboard shortcuts">
      {open && <SheetBody />}
    </Dialog>
  );
}
