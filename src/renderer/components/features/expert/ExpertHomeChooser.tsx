import { formatDateTime } from '../../../utils/formatDateTime';
import React from 'react';
import { createRoot } from 'react-dom/client';
import type { ExpertChatLink } from '@shared/contract/expertThread';
import { useI18n } from '../../../hooks/useI18n';
import { Button } from '../../primitives/Button';

function Chooser({ candidates, finish }: {
  candidates: ExpertChatLink[];
  finish: (id?: string) => void;
}) {
  const { t: { expertHome: copy }, language } = useI18n();
  const dialog = React.useRef<HTMLDialogElement>(null);
  React.useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} aria-label={copy.choose} onCancel={() => finish()}
      className="m-auto max-h-[75vh] w-96 rounded-xl bg-zinc-900 p-4 text-zinc-100 backdrop:bg-black/50">
      <h2 className="mb-3 font-medium">{copy.choose}</h2>
      {candidates.map(chat => (
        <Button key={chat.sessionId} variant="ghost" fullWidth className="h-auto justify-start text-left"
          onClick={() => finish(chat.sessionId)}>
          <span className="min-w-0">
            <span className="block truncate">{chat.title}</span>
            <span className="block truncate text-xs text-zinc-400">
              {chat.workspace ?? copy.quick} · {formatDateTime(chat.updatedAt, language)}
            </span>
          </span>
        </Button>
      ))}
      <Button variant="secondary" size="sm" className="mt-3" onClick={() => finish()}>{copy.cancel}</Button>
    </dialog>
  );
}

export function chooseExpertHome(candidates: ExpertChatLink[]): Promise<string | undefined> {
  return new Promise(resolve => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    root.render(<Chooser candidates={candidates} finish={id => {
      root.unmount();
      container.remove();
      resolve(id);
    }} />);
  });
}
