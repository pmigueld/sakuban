export type Mode = 'system' | 'light' | 'dark';

export type Accent = 'blue' | 'emerald' | 'violet' | 'amber';

export interface Option<T extends string> {
  id: T;
  name: string;
}
