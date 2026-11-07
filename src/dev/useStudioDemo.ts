import { useEffect, useReducer, useState } from 'react';
import { CardNode } from '../types';
import type { StudioApi } from '../features/studio/useStudio';
import { createStudioDemo } from './studioDemo';

/** Dev-only: the scripted studio backend for `?mock-tauri&studio-demo` (null otherwise). */
export function useStudioDemo(card: CardNode | undefined): StudioApi | null {
  const [api] = useState(() =>
    import.meta.env.DEV && new URLSearchParams(location.search).has('studio-demo') ? createStudioDemo() : null
  );
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  useEffect(() => (api as any)?.subscribe(rerender), [api]);
  useEffect(() => {
    if (api && card) (api as any).seed(card);
  }, [api, card]);
  return api;
}
