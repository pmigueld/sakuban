import React from 'react';
import { MarkdownView, highlightText } from './MarkdownView';
import { cn } from '@/lib/utils';

interface CardViewProps {
  title: string;
  body: string;
  isDocRoot?: boolean;
  readOnly?: boolean;
  searchTerms?: string[];
  onStartEditing: (target: 'title' | 'body') => void;
  onFollowLink?: (cardId: string) => void;
}

export const CardView: React.FC<CardViewProps> = ({
  title,
  body,
  isDocRoot = false,
  readOnly = false,
  searchTerms,
  onStartEditing,
  onFollowLink,
}) => (
  <div
    onDoubleClick={(e) => {
      if (readOnly) return;
      e.stopPropagation();
      onStartEditing(isDocRoot ? 'title' : 'body');
    }}
    className={readOnly ? 'cursor-text select-text' : 'cursor-default'}
  >
    <h3
      data-text-selectable="true"
      onDoubleClick={(e) => {
        if (readOnly) return;
        e.stopPropagation();
        onStartEditing('title');
      }}
      className={cn('mb-1.5 text-[15px] font-semibold leading-snug tracking-tight text-foreground', isDocRoot && 'text-base')}
    >
      {highlightText(title, searchTerms)}
    </h3>
    <MarkdownView
      content={body}
      onLinkClick={onFollowLink}
      readOnly={readOnly}
      highlight={searchTerms}
      emptyText={isDocRoot ? 'Double-click to write the document brief every agent sees.' : 'Double-click to write…'}
    />
  </div>
);
