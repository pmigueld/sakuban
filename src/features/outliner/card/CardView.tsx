import React from 'react';
import { MarkdownView } from './MarkdownView';

interface CardViewProps {
  title: string;
  body: string;
  onStartEditing: (target: 'title' | 'body') => void;
  onFollowLink?: (cardId: string) => void;
}

export const CardView: React.FC<CardViewProps> = ({
  title,
  body,
  onStartEditing,
  onFollowLink,
}) => {
  return (
    <div
      onDoubleClick={(e) => {
        e.stopPropagation();
        onStartEditing('body');
      }}
      className="cursor-pointer"
    >
      {/* Card Heading */}
      <h3
        onDoubleClick={(e) => {
          e.stopPropagation();
          onStartEditing('title');
        }}
        className="text-sm md:text-[15px] font-bold text-stone-900 dark:text-zinc-100 mb-1.5 leading-snug tracking-tight hover:opacity-90 transition-opacity"
      >
        {title}
      </h3>

      {/* Card Markdown Body */}
      <MarkdownView content={body} onLinkClick={onFollowLink} />
    </div>
  );
};
