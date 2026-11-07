import React, { useMemo, useState } from 'react';
import { useMachine } from '@xstate/react';
import { AlertCircle, ArrowRight, Check, KeyRound, Loader2, Sparkles } from 'lucide-react';
import { AgentDecompositionResult, CardNode } from '../../types';
import { compileCardContextSlice } from '../../lib/contextCompiler';
import { decomposeMachine } from './decomposeMachine';
import { getAnthropicApiKey, setAnthropicApiKey } from './providers';
import { DecomposeSubCardList } from './DecomposeSubCardList';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

export interface DecomposeModalProps {
  isOpen: boolean;
  onClose: () => void;
  targetCard: CardNode;
  allCards: Record<string, CardNode>;
  preamble?: string;
  onApplySubCards: (subCards: AgentDecompositionResult[], providerName: string) => void;
}

export const DecomposeModal: React.FC<DecomposeModalProps> = ({ isOpen, onClose, targetCard, allCards, preamble, onApplySubCards }) => {
  const [state, send] = useMachine(decomposeMachine, { input: { targetCard, allCards, preamble } });
  const { selectedProviderId, customPrompt, generatedCards, error, providers } = state.context;
  const isGenerating = state.matches('generating');
  const selectedProvider = providers.find((p) => p.id === selectedProviderId);
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [hasApiKey, setHasApiKey] = useState(() => !!getAnthropicApiKey());
  const needsKey = !!selectedProvider?.requiresApiKey && !hasApiKey;

  const slice = useMemo(
    () => compileCardContextSlice(targetCard.id, allCards, { preamble }),
    [targetCard.id, allCards, preamble]
  );

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" />
            Decompose card
          </DialogTitle>
          <DialogDescription>
            Split “{targetCard.title}” into sub-cards that agents can work on in parallel. You review every proposal before
            it is added.
          </DialogDescription>
        </DialogHeader>

        <div className="thin-scrollbar -mx-1 min-h-0 flex-1 space-y-5 overflow-y-auto px-1">
          {error && (
            <div className="flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-2.5 text-xs text-destructive">
              <AlertCircle className="size-4 shrink-0" />
              {error}
            </div>
          )}

          <div className="space-y-2">
            <Label>Provider</Label>
            <div className="grid gap-2 sm:grid-cols-2">
              {providers.map((prov) => (
                <button
                  key={prov.id}
                  type="button"
                  onClick={() => send({ type: 'SET_PROVIDER', providerId: prov.id })}
                  className={cn(
                    'relative rounded-lg border p-3 text-left transition-colors hover:bg-accent cursor-pointer',
                    selectedProviderId === prov.id && 'border-primary ring-2 ring-primary/20'
                  )}
                >
                  <div className="text-sm font-medium">{prov.name}</div>
                  <p className="mt-0.5 text-xs text-muted-foreground">{prov.description}</p>
                  {selectedProviderId === prov.id && <Check className="absolute top-2.5 right-2.5 size-4 text-primary" />}
                </button>
              ))}
            </div>
          </div>

          {selectedProvider?.requiresApiKey && (
            <div className="space-y-2 rounded-lg border p-3">
              <Label className="gap-1.5">
                <KeyRound className="size-3.5" />
                Anthropic API key
              </Label>
              {hasApiKey ? (
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Saved on this device only (never written to the spec file).</span>
                  <Button
                    variant="link"
                    size="xs"
                    onClick={() => {
                      setAnthropicApiKey(null);
                      setHasApiKey(false);
                    }}
                  >
                    Remove key
                  </Button>
                </div>
              ) : (
                <form
                  className="flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!apiKeyDraft.trim()) return;
                    setAnthropicApiKey(apiKeyDraft);
                    setApiKeyDraft('');
                    setHasApiKey(true);
                  }}
                >
                  <Input
                    type="password"
                    autoComplete="off"
                    value={apiKeyDraft}
                    onChange={(e) => setApiKeyDraft(e.target.value)}
                    placeholder="sk-ant-…"
                    className="font-mono"
                  />
                  <Button type="submit" variant="secondary">
                    Save key
                  </Button>
                </form>
              )}
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="decompose-guidance">Guidance (optional)</Label>
            <Input
              id="decompose-guidance"
              value={customPrompt}
              onChange={(e) => send({ type: 'SET_PROMPT', prompt: e.target.value })}
              placeholder="e.g. Focus on offline sync, failure modes or tests"
            />
          </div>

          <p className="text-xs text-muted-foreground">
            The provider receives this card’s context slice (~{slice?.tokenEstimate ?? 0} tokens): the document brief,
            ancestors, linked cards, dependencies, inherited constraints and sibling titles.
          </p>

          {generatedCards.length > 0 ? (
            <DecomposeSubCardList
              cards={generatedCards}
              onUpdateCard={(index, field, value) => send({ type: 'UPDATE_SUBCARD', index, field, value })}
              onRemoveCard={(index) => send({ type: 'REMOVE_SUBCARD', index })}
              onAddManualCard={() => send({ type: 'ADD_MANUAL_SUBCARD' })}
            />
          ) : (
            <div className="flex justify-center py-2">
              <Button onClick={() => send({ type: isGenerating ? 'CANCEL' : 'START_DECOMPOSE' })} disabled={needsKey}>
                {isGenerating ? <Loader2 className="animate-spin" /> : <Sparkles />}
                {isGenerating ? 'Proposing… (click to cancel)' : needsKey ? 'Add an API key to continue' : 'Propose sub-cards'}
              </Button>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          {generatedCards.length > 0 && (
            <Button variant="secondary" onClick={() => send({ type: 'START_DECOMPOSE' })} disabled={isGenerating || needsKey}>
              {isGenerating ? 'Proposing…' : 'Propose again'}
            </Button>
          )}
          <Button
            disabled={generatedCards.length === 0 || isGenerating}
            onClick={() => {
              onApplySubCards(generatedCards, selectedProvider?.name ?? 'decomposition');
              onClose();
            }}
          >
            Add {generatedCards.length} sub-cards
            <ArrowRight />
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
