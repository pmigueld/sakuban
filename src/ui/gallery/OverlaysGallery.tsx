import { type JSX, useRef, useState } from 'react';
import { DialogClose } from '@ui-sdk/react/dialog';
import {
  Menu as MenuRoot,
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from '@ui-sdk/react/menu';
import { CheckIcon, ChevronDownIcon, CopyIcon, EllipsisIcon, InfoIcon, PencilIcon, Share2Icon, Trash2Icon } from 'lucide-react';
import { ConfirmHost, confirm } from '../confirm';
import { Dialog } from '../Dialog';
import { Menu } from '../Menu';
import { Popover } from '../Popover';
import { Toasts, type ToastNotice } from '../Toasts';

/** Every overlay in the kit, laid out for checking both themes by eye. */
export function OverlaysGallery(): JSX.Element {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [notices, setNotices] = useState<ToastNotice[]>([
    { id: 1, kind: 'info', text: 'Project saved' },
    { id: 2, kind: 'error', text: "Couldn't reach the server" },
  ]);
  const nextNotice = useRef(3);
  const [sort, setSort] = useState('Name');
  const [density, setDensity] = useState('comfortable');
  const [fit, setFit] = useState(true);
  const [answer, setAnswer] = useState('Nothing asked yet');

  const notify = (kind: ToastNotice['kind'], text: string) => {
    const id = nextNotice.current++;
    setNotices((list) => [...list, { id, kind, text }]);
  };

  return (
    <div className="flex flex-col gap-6 p-6">
      <ConfirmHost />
      <section className="flex flex-wrap items-center gap-3">
        <span>Menu, icon trigger with items, a hint, a danger item and a separator</span>
        <Menu
          label="More actions"
          trigger={<EllipsisIcon size={16} />}
          items={[
            { label: 'Rename', icon: <PencilIcon size={16} />, hint: 'F2', onSelect: () => notify('info', 'Rename') },
            { label: 'Duplicate', icon: <CopyIcon size={16} />, onSelect: () => notify('info', 'Duplicated') },
            { label: 'Share', icon: <Share2Icon size={16} />, disabled: true, onSelect: () => {} },
            {
              label: 'Delete',
              icon: <Trash2Icon size={16} />,
              danger: true,
              separated: true,
              onSelect: () => notify('error', 'Deleted'),
            },
          ]}
        />
      </section>

      <section className="flex flex-wrap items-center gap-3">
        <span>Menu, button trigger, aligned left, with a choice that has a check</span>
        <Menu
          label="Sort"
          align="left"
          triggerVariant="button"
          trigger={
            <>
              Sort
              <ChevronDownIcon size={14} />
            </>
          }
          items={['Name', 'Date', 'Size'].map((choice) => ({
            label: choice,
            icon: sort === choice ? <CheckIcon size={16} /> : undefined,
            onSelect: () => setSort(choice),
          }))}
        />
      </section>

      <section className="flex flex-wrap items-center gap-3">
        <span>Menu parts composed directly: radio group, checkbox item, groups and separator</span>
        <MenuRoot>
          <MenuTrigger aria-label="View options" data-variant="button">
            View
            <ChevronDownIcon size={14} />
          </MenuTrigger>
          <MenuContent className="on-page" sideOffset={4}>
            <MenuGroup>
              <MenuGroupLabel>Density</MenuGroupLabel>
              <MenuRadioGroup value={density} onValueChange={(next) => setDensity(next)}>
                <MenuRadioItem value="compact">
                  <MenuItemIndicator keepMounted>
                    <CheckIcon size={14} />
                  </MenuItemIndicator>
                  Compact
                </MenuRadioItem>
                <MenuRadioItem value="comfortable">
                  <MenuItemIndicator keepMounted>
                    <CheckIcon size={14} />
                  </MenuItemIndicator>
                  Comfortable
                </MenuRadioItem>
              </MenuRadioGroup>
            </MenuGroup>
            <MenuSeparator />
            <MenuCheckboxItem value="fit" checked={fit} onCheckedChange={(next) => setFit(next)} closeOnSelect={false}>
              <MenuItemIndicator keepMounted>
                <CheckIcon size={14} />
              </MenuItemIndicator>
              Fit to window
            </MenuCheckboxItem>
          </MenuContent>
        </MenuRoot>
      </section>

      <section className="flex flex-wrap items-center gap-3">
        <span>Dialog behind a button, with a close and a save</span>
        <button type="button" data-slot="button" onClick={() => setDialogOpen(true)}>
          Open dialog
        </button>
        <Dialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          title="Rename project"
          description="The team sees this name in every list."
        >
          <p>Pick a short name that says what the project is for.</p>
          <div data-slot="dialog-actions">
            <DialogClose>Cancel</DialogClose>
            <DialogClose value="save" data-variant="primary">
              Save
            </DialogClose>
          </div>
        </Dialog>
      </section>

      <section className="flex flex-wrap items-center gap-3">
        <span>Confirm behind a button, danger look</span>
        <button
          type="button"
          data-slot="button"
          onClick={async () => {
            const ok = await confirm({
              title: 'Delete this project?',
              body: 'Its files and history go with it. This cannot be undone.',
              confirmLabel: 'Delete',
              danger: true,
            });
            setAnswer(ok ? 'Deleted' : 'Kept');
            notify('info', ok ? 'Project deleted' : 'Kept the project');
          }}
        >
          Delete project…
        </button>
        <span>Last answer: {answer}</span>
      </section>

      <section className="flex flex-wrap items-center gap-3">
        <span>Popover from an icon trigger</span>
        <Popover label="About this view" trigger={<InfoIcon size={16} />}>
          <p>Last updated today. Every change is saved as you make it.</p>
        </Popover>
      </section>

      <section className="flex flex-wrap items-center gap-3">
        <span>Toasts along the bottom edge</span>
        <button type="button" data-slot="button" onClick={() => notify('info', 'Link copied')}>
          Add info toast
        </button>
        <button type="button" data-slot="button" onClick={() => notify('error', "Couldn't save changes")}>
          Add error toast
        </button>
        <Toasts notices={notices} onDismiss={(id) => setNotices((list) => list.filter((item) => item.id !== id))} />
      </section>
    </div>
  );
}
