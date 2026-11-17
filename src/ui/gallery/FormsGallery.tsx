import { useState, type ReactNode } from 'react';
import { Checkbox } from '../Checkbox';
import { Field } from '../Field';
import { Input } from '../Input';
import { Select } from '../Select';
import { Switch } from '../Switch';
import { Textarea } from '../Textarea';

type Role = 'viewer' | 'editor' | 'owner';

const roles = [
  { value: 'viewer', label: 'Viewer' },
  { value: 'editor', label: 'Editor' },
  { value: 'owner', label: 'Owner' },
] as const;

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs">{label}</p>
      <div className="flex flex-wrap items-center gap-4">{children}</div>
    </div>
  );
}

export function FormsGallery() {
  const [role, setRole] = useState<Role>('viewer');
  const [smallRole, setSmallRole] = useState<Role>('editor');
  const [disabledRole] = useState<Role>('owner');
  const [terms, setTerms] = useState(false);
  const [updates, setUpdates] = useState(true);
  const [digest, setDigest] = useState(false);
  const [alerts, setAlerts] = useState(true);

  return (
    <div className="flex flex-col gap-8 p-6">
      <Row label="Input: empty, filled, small, mono, disabled, invalid">
        <div className="w-56">
          <Input aria-label="Empty input" placeholder="Type a name" />
        </div>
        <div className="w-56">
          <Input aria-label="Filled input" defaultValue="Ada Lovelace" />
        </div>
        <div className="w-56">
          <Input aria-label="Small input" size="sm" defaultValue="Small" />
        </div>
        <div className="w-56">
          <Input aria-label="Mono input" mono defaultValue="sakuban-main" />
        </div>
        <div className="w-56">
          <Input aria-label="Disabled input" disabled defaultValue="Locked" />
        </div>
        <div className="w-56">
          <Field label="Invalid input" error="This name is taken.">
            <Input defaultValue="ada" />
          </Field>
        </div>
      </Row>

      <Row label="Textarea: empty, mono, disabled">
        <div className="w-80">
          <Textarea aria-label="Empty textarea" placeholder="Write a note" rows={3} />
        </div>
        <div className="w-80">
          <Textarea aria-label="Mono textarea" mono defaultValue={'const x = 1;\nconst y = 2;'} rows={3} />
        </div>
        <div className="w-80">
          <Textarea aria-label="Disabled textarea" disabled defaultValue="Read only for now" rows={3} />
        </div>
      </Row>

      <Row label="Field: label, description, error">
        <div className="w-64">
          <Field label="Handle" description="Shown on your public profile.">
            <Input defaultValue="ada" />
          </Field>
        </div>
        <div className="w-64">
          <Field label="Email" error="Enter an email address.">
            <Input type="email" />
          </Field>
        </div>
      </Row>

      <Row label="Select: medium, small, disabled">
        <div className="w-44">
          <Select label="Role" value={role} options={[...roles]} onValueChange={setRole} />
        </div>
        <div className="w-44">
          <Select label="Small role" size="sm" value={smallRole} options={[...roles]} onValueChange={setSmallRole} />
        </div>
        <div className="w-44">
          <Select label="Disabled role" disabled value={disabledRole} options={[...roles]} onValueChange={() => {}} />
        </div>
      </Row>

      <Row label="Checkbox: unchecked, checked, disabled checked, disabled unchecked">
        <Checkbox checked={terms} onCheckedChange={setTerms}>
          Accept terms
        </Checkbox>
        <Checkbox checked={updates} onCheckedChange={setUpdates}>
          Product updates
        </Checkbox>
        <Checkbox checked disabled onCheckedChange={() => {}}>
          Security alerts
        </Checkbox>
        <Checkbox checked={false} disabled onCheckedChange={() => {}}>
          Beta access
        </Checkbox>
      </Row>

      <Row label="Switch: off, on, disabled on, disabled off, invalid">
        <Switch checked={digest} onCheckedChange={setDigest}>
          Weekly digest
        </Switch>
        <Switch checked={alerts} onCheckedChange={setAlerts}>
          Mentions
        </Switch>
        <Switch checked disabled onCheckedChange={() => {}}>
          Encrypt backups
        </Switch>
        <Switch checked={false} disabled onCheckedChange={() => {}}>
          Public profile
        </Switch>
        <Field label="Notifications" error="Choose at least one channel.">
          <Switch checked={false} onCheckedChange={() => {}}>
            Email me
          </Switch>
        </Field>
      </Row>
    </div>
  );
}
