import { createContext, useContext } from 'react';

/** Canvas actions that deeply nested cards need, without threading props through every column. */
export interface CanvasActions {
  /** Split the card being edited at this offset in its body. */
  splitCard?: (offset: number) => void;
  /** Agent studio sessions by card id (desktop). */
  agentSessions?: Record<string, { status: string; branch: string }>;
  openAgent?: (cardId: string) => void;
}

export const CanvasActionsContext = createContext<CanvasActions>({});

export const useCanvasActions = () => useContext(CanvasActionsContext);
