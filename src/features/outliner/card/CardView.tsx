import React from 'react';
import { MarkdownView } from './MarkdownView';

interface CardViewProps {
  title: string;
  body: string;
  isDocRoot?: boolean;
  readOnly?: boolean;
  onStartEditing: (target: 'title' | 'body') => void;
  onFollowLink?: (cardId: string) => void;
}

export const CardView: React.FC<CardViewProps> = ({
  title,
  body,
  isDocRoot = false,
  readOnly = false,
  onStartEditing,
  onFollowLink,
}) => {
  return (
    <div
      onDoubleClick={(e) => {
        if (readOnly) return;
        e.stopPropagation();
        onStartEditing(isDocRoot ? 'title' : 'body');
      }}
      className={readOnly ? 'cursor-text select-text' : 'cursor-pointer'}
    >
      {/* Card Heading */}
      <h3
        data-text-selectable="true"
        onDoubleClick={(e) => {
          if (readOnly) return;
          e.stopPropagation();
          onStartEditing('title');
        }}
        className={`text-sm md:text-[15px] font-bold text-stone-900 dark:text-zinc-100 mb-1.5 leading-snug tracking-tight transition-opacity ${
          readOnly ? 'cursor-text select-text' : 'hover:opacity-90'
        }`}
      >
        {title}
      </h3>

      {/* Card Markdown Body */}
      <MarkdownView content={body} onLinkClick={onFollowLink} readOnly={readOnly} />
    </div>
  );
};
