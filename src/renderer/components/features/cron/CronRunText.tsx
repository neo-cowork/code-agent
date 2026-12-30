import React from 'react';

// Run reports are model replies shown outside the chat. Only paired emphasis and code marks and heading
// marks are presentation; underscores, globs and lone marks stay, they occur in file names.
const MARKED_TEXT = /(`[^`\n]+`|\*\*(?=\S)[^*\n]*[^*\s]\*\*|^#{1,6} +[^\n]+$)/m;

export const CronRunText: React.FC<{ text: string }> = ({ text }) => (
  <>
    {text.split(MARKED_TEXT).map((part, index) => {
      if (index % 2 === 0) return part;
      if (part.startsWith('`')) {
        return <code key={index} className="rounded bg-zinc-800 px-1 text-xs">{part.slice(1, -1)}</code>;
      }
      const inner = part.startsWith('#') ? part.replace(/^#+ +/, '') : part.slice(2, -2);
      return <strong key={index} className="font-medium"><CronRunText text={inner} /></strong>;
    })}
  </>
);
