import React, { useState } from 'react';
import type { Translations } from '../../../../../i18n';
import { interpolatePlural } from '../../../../../i18n/interpolate';
import { MessageContent } from '../MessageContent';

export function CappedResultBody({
  text,
  lineCap,
  className,
  copy,
  markdown,
}: {
  text: string;
  lineCap: number;
  className: string;
  copy: Translations['rendererHumanPipe']['toolDetails'];
  markdown?: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  const allLines = text.split('\n');
  const overflow = allLines.length - lineCap;
  const display = overflow > 0 && !showAll ? allLines.slice(0, lineCap).join('\n') : text;

  return (
    <>
      {markdown ? (
        <div className={className}>
          <div className="font-sans text-zinc-200 whitespace-normal">
            <MessageContent content={display} isStreaming={false} />
          </div>
        </div>
      ) : (
        <pre className={className}>{display}</pre>
      )}
      {overflow > 0 && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          className="mt-1 block text-[11px] text-zinc-500 transition-colors hover:text-zinc-300"
        >
          {showAll
            ? copy.collapse
            : interpolatePlural(copy.expandRemaining, overflow)}
        </button>
      )}
    </>
  );
}
