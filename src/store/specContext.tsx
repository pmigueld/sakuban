import { createContext, useContext, type ReactNode } from 'react';
import type { SpecWorkspace } from '../core';
import { useApp } from './store';

export const SpecContext = createContext<SpecWorkspace | null>(null);

export function SpecProvider({ spec, children }: { spec: SpecWorkspace; children: ReactNode }) {
  return <SpecContext.Provider value={spec}>{children}</SpecContext.Provider>;
}

export function useProvidedSpec(): SpecWorkspace | null {
  return useContext(SpecContext);
}

export function useStoredSpec(): SpecWorkspace {
  return useApp((state) => state.spec);
}
