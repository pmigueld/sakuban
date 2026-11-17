import { Meter as MeterRoot, MeterIndicator, MeterTrack } from '@ui-sdk/react/meter';

export interface MeterProps {
  label: string;
  value: number;
  max: number;
  className?: string;
}

export function Meter({ label, value, max, className }: MeterProps) {
  return (
    <MeterRoot aria-label={label} value={value} max={max} className={className}>
      <MeterTrack>
        <MeterIndicator />
      </MeterTrack>
    </MeterRoot>
  );
}
