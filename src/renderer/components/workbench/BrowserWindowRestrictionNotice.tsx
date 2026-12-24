import React from 'react';
import { Lock } from 'lucide-react';

/**
 * Why this window is view-only, as its own row under the address bar. Inside the bar the text
 * squeezed the address and pushed the menu out of the rail at its default width.
 */
export function BrowserWindowRestrictionNotice({ kind, title, hint }: {
  /** foreign: another conversation started the window. parallel: this conversation has more than one open. */
  kind: 'foreign' | 'parallel';
  title: string;
  hint: string;
}) {
  return (
    <div
      data-testid={`browser-agent-window-${kind}`}
      role="status"
      className="flex shrink-0 items-start gap-1.5 border-b border-badge-warning/20 bg-amber-500/[0.06] px-2.5 py-1.5 text-[11px] leading-relaxed text-badge-warning"
    >
      <Lock aria-hidden className="mt-0.5 h-3 w-3 shrink-0" />
      <p className="min-w-0 flex-1">
        <span className="font-medium">{title}</span>
        <span className="block text-zinc-400">{hint}</span>
      </p>
    </div>
  );
}
