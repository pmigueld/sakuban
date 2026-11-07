import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, RotateCcw, Upload } from 'lucide-react';
import { DocumentState } from '../../types';
import { parseSpecMarkdown, treeToMarkdown } from '../../lib/markdownEngine';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';

export interface MarkdownImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentDoc: DocumentState;
  onApplyMarkdown: (newDoc: DocumentState) => void;
}

/** Edit the spec as raw Markdown, or paste/import another Markdown file. */
export const MarkdownImportModal: React.FC<MarkdownImportModalProps> = ({ isOpen, onClose, currentDoc, onApplyMarkdown }) => {
  const [content, setContent] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) setContent(treeToMarkdown(currentDoc));
  }, [isOpen, currentDoc]);

  const parsed = useMemo(() => (isOpen ? parseSpecMarkdown(content) : null), [isOpen, content]);
  const cardCount = parsed ? Object.keys(parsed.doc.cards).length : 0;

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    file.text().then(setContent);
    e.target.value = '';
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[90vh] flex-col sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Raw Markdown</DialogTitle>
          <DialogDescription>
            Headings become cards; <code className="text-xs">{'<!-- card:… -->'}</code> comments keep ids, status and
            collaboration data. Applying replaces the open document.
          </DialogDescription>
        </DialogHeader>
        <Textarea
          value={content}
          onChange={(e) => setContent(e.target.value)}
          spellCheck={false}
          className="thin-scrollbar min-h-[50vh] flex-1 resize-none font-mono text-xs leading-relaxed"
        />
        {parsed && parsed.warnings.length > 0 && (
          <div className="flex gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-800 dark:text-amber-200">
            <AlertTriangle className="size-4 shrink-0" />
            <ul className="space-y-0.5">
              {parsed.warnings.slice(0, 4).map((w, i) => (
                <li key={i}>{w.line ? `Line ${w.line}: ${w.message}` : w.message}</li>
              ))}
            </ul>
          </div>
        )}
        <DialogFooter className="items-center sm:justify-between">
          <span className="text-xs text-muted-foreground">{cardCount} cards</span>
          <div className="flex gap-2">
            <input ref={fileRef} type="file" accept=".md,.markdown,text/markdown,text/plain" hidden onChange={handleFile} />
            <Button variant="outline" onClick={() => fileRef.current?.click()}>
              <Upload />
              Load file…
            </Button>
            <Button variant="outline" onClick={() => setContent(treeToMarkdown(currentDoc))}>
              <RotateCcw />
              Revert
            </Button>
            <Button
              disabled={cardCount === 0}
              onClick={() => {
                if (!parsed) return;
                onApplyMarkdown(parsed.doc);
                onClose();
              }}
            >
              Apply
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
