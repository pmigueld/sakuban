import { Meter as MeterRoot, MeterIndicator, MeterTrack } from '@ui-sdk/react/meter';

export function Meter({ label, value, max, className }: { label: string; value: number; max: number; className?: string }) {
  return (
    <MeterRoot aria-label={label} value={value} max={max} className={className}>
      <MeterTrack>
        <MeterIndicator />
      </MeterTrack>
    </MeterRoot>
  );
}
