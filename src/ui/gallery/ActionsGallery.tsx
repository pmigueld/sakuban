import { useState, type ReactNode } from 'react';
import { ToolbarButton } from '@ui-sdk/react/toolbar';
import { Bold, Italic, Underline } from 'lucide-react';
import { Button, IconButton } from '../Button';
import { Segmented } from '../Segmented';
import { Separator } from '../Separator';
import { Toolbar } from '../Toolbar';
import { ToggleChip } from '../Toggle';
import { Tooltip } from '../Tooltip';

function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="ui-label">{title}</h3>
      <div className="flex flex-wrap items-center gap-3 p-1">{children}</div>
    </section>
  );
}

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-1">
      {children}
      <span className="ui-label">{label}</span>
    </div>
  );
}

function ChipDemo() {
  const [live, setLive] = useState(true);
  return (
    <ToggleChip pressed={live} onPressedChange={setLive}>
      Live
    </ToggleChip>
  );
}

function SegmentedDemo({ size }: { size?: 'md' | 'sm' }) {
  const [view, setView] = useState<'list' | 'grid' | 'board'>('list');
  return (
    <Segmented
      label={`View (${size ?? 'md'})`}
      size={size}
      value={view}
      onValueChange={setView}
      options={[
        { value: 'list', label: 'List' },
        { value: 'grid', label: 'Grid' },
        { value: 'board', label: 'Board', title: 'Show as a board' },
      ]}
    />
  );
}

export function ActionsGallery() {
  return (
    <div className="flex flex-col gap-6 p-6">
      <Row title="Button variants">
        <Cell label="default">
          <Button>Default</Button>
        </Cell>
        <Cell label="primary">
          <Button variant="primary">Primary</Button>
        </Cell>
        <Cell label="quiet">
          <Button variant="quiet">Quiet</Button>
        </Cell>
        <Cell label="danger">
          <Button variant="danger">Danger</Button>
        </Cell>
        <Cell label="chip">
          <Button variant="chip">Chip</Button>
        </Cell>
      </Row>

      <Row title="Button sizes and states">
        <Cell label="md">
          <Button>Medium</Button>
        </Cell>
        <Cell label="sm">
          <Button size="sm">Small</Button>
        </Cell>
        <Cell label="primary sm">
          <Button variant="primary" size="sm">
            Small
          </Button>
        </Cell>
        <Cell label="disabled">
          <Button disabled>Disabled</Button>
        </Cell>
        <Cell label="disabled primary">
          <Button variant="primary" disabled>
            Disabled
          </Button>
        </Cell>
        <Cell label="quiet pressed">
          <Button variant="quiet" aria-pressed>
            Pressed
          </Button>
        </Cell>
        <Cell label="quiet disabled">
          <Button variant="quiet" disabled>
            Disabled
          </Button>
        </Cell>
      </Row>

      <Row title="Icon buttons">
        <Cell label="md">
          <IconButton label="Bold">
            <Bold size={15} aria-hidden="true" />
          </IconButton>
        </Cell>
        <Cell label="sm">
          <IconButton label="Italic" size="sm">
            <Italic size={13} aria-hidden="true" />
          </IconButton>
        </Cell>
        <Cell label="pressed">
          <IconButton label="Underline" pressed>
            <Underline size={15} aria-hidden="true" />
          </IconButton>
        </Cell>
        <Cell label="not pressed">
          <IconButton label="Bold, off" pressed={false}>
            <Bold size={15} aria-hidden="true" />
          </IconButton>
        </Cell>
        <Cell label="disabled">
          <IconButton label="Bold, disabled" disabled>
            <Bold size={15} aria-hidden="true" />
          </IconButton>
        </Cell>
        <Cell label="custom tooltip">
          <IconButton label="Close" tooltip="Close this panel">
            <Italic size={15} aria-hidden="true" />
          </IconButton>
        </Cell>
      </Row>

      <Row title="Toggle chips">
        <Cell label="off">
          <ToggleChip>Off</ToggleChip>
        </Cell>
        <Cell label="on">
          <ToggleChip defaultPressed>On</ToggleChip>
        </Cell>
        <Cell label="disabled">
          <ToggleChip disabled>Disabled</ToggleChip>
        </Cell>
        <Cell label="interactive">
          <ChipDemo />
        </Cell>
      </Row>

      <Row title="Segmented">
        <Cell label="md">
          <SegmentedDemo />
        </Cell>
        <Cell label="sm">
          <SegmentedDemo size="sm" />
        </Cell>
      </Row>

      <Row title="Tooltips">
        {(['top', 'bottom', 'left', 'right'] as const).map((side) => (
          <Cell key={side} label={side}>
            <Tooltip side={side} content={`Shown ${side}`}>
              <Button>{side}</Button>
            </Tooltip>
          </Cell>
        ))}
      </Row>

      <Row title="Toolbar">
        <Cell label="row">
          <Toolbar label="Formatting">
            <ToolbarButton render={<IconButton label="Undo">U</IconButton>} />
            <ToolbarButton render={<IconButton label="Redo">R</IconButton>} />
            <Separator orientation="vertical" />
            <ToolbarButton render={<Button variant="quiet">Insert link</Button>} />
          </Toolbar>
        </Cell>
      </Row>

      <Row title="Separators">
        <div className="flex w-full flex-col gap-2">
          <Separator />
          <div className="flex h-8 items-center gap-2">
            <span className="ui-label">Left</span>
            <Separator orientation="vertical" />
            <span className="ui-label">Right</span>
          </div>
        </div>
      </Row>

      <Row title="Plain classes">
        <Cell label="ui-chip">
          <span className="ui-chip">Draft</span>
        </Cell>
        <Cell label="ui-kbd">
          <kbd className="ui-kbd">⌘K</kbd>
        </Cell>
        <Cell label="ui-label">
          <span className="ui-label">Status</span>
        </Cell>
      </Row>

      <Row title="Status dots">
        {['draft', 'ready', 'in-progress', 'done', 'blocked'].map((status) => (
          <Cell key={status} label={status}>
            <span className="ui-dot" data-status={status} />
          </Cell>
        ))}
        {['queued', 'running', 'succeeded', 'failed', 'cancelled'].map((run) => (
          <Cell key={run} label={run}>
            <span className="ui-dot" data-run={run} />
          </Cell>
        ))}
      </Row>
    </div>
  );
}
