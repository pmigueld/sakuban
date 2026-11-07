import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { AgentDecompositionResult, CARD_ROLES } from '../../types';
import type { SubCardField } from './decomposeMachine';
import { ROLE_META } from '../outliner/card/cardStyles';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';

interface DecomposeSubCardListProps {
  cards: AgentDecompositionResult[];
  onUpdateCard: (index: number, field: SubCardField, value: string) => void;
  onRemoveCard: (index: number) => void;
  onAddManualCard: () => void;
}

export const DecomposeSubCardList: React.FC<DecomposeSubCardListProps> = ({ cards, onUpdateCard, onRemoveCard, onAddManualCard }) => (
  <div className="space-y-2.5">
    <div className="flex items-center justify-between">
      <span className="text-sm font-medium">Proposed sub-cards ({cards.length})</span>
      <Button variant="outline" size="xs" onClick={onAddManualCard}>
        <Plus />
        Add
      </Button>
    </div>
    {cards.map((c, idx) => (
      <div key={idx} className="space-y-2 rounded-lg border bg-muted/30 p-3">
        <div className="flex items-center gap-2">
          <Select value={c.role} onValueChange={(v) => onUpdateCard(idx, 'role', v)}>
            <SelectTrigger size="sm" className="w-32" aria-label="Role">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CARD_ROLES.map((r) => (
                <SelectItem key={r} value={r}>
                  {ROLE_META[r].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            value={c.title}
            onChange={(e) => onUpdateCard(idx, 'title', e.target.value)}
            placeholder="Title"
            className="h-8 font-medium"
          />
          <Button variant="ghost" size="icon-sm" onClick={() => onRemoveCard(idx)} aria-label="Remove sub-card">
            <Trash2 />
          </Button>
        </div>
        <Textarea
          value={c.body}
          onChange={(e) => onUpdateCard(idx, 'body', e.target.value)}
          rows={2}
          placeholder="Specification (Markdown)"
          className="min-h-0 text-xs"
        />
        <Textarea
          value={c.acceptance ?? ''}
          onChange={(e) => onUpdateCard(idx, 'acceptance', e.target.value)}
          rows={2}
          placeholder="Acceptance criteria (- [ ] …)"
          className="min-h-0 font-mono text-xs"
        />
        {c.dependsOnTitles && c.dependsOnTitles.length > 0 && (
          <p className="text-xs text-muted-foreground">Waits on: {c.dependsOnTitles.join(', ')}</p>
        )}
      </div>
    ))}
  </div>
);
