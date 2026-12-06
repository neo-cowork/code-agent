import React from 'react';
import { IPC_CHANNELS } from '@shared/ipc';
import { useI18n } from '../../../../hooks/useI18n';
import ipcService from '../../../../services/ipcService';
import { Button } from '../../../primitives';

interface ChannelHttpApiKeyProps {
  accountId: string;
  onResult: (message: { type: 'success' | 'error'; text: string }) => void;
}

export function ChannelHttpApiKey({ accountId, onResult }: ChannelHttpApiKeyProps) {
  const { t } = useI18n();
  const { actions, toast, apiKeySet } = t.settings.channels;

  const copyKey = async (event: React.MouseEvent) => {
    event.stopPropagation();
    try {
      const clipboard = navigator.clipboard;
      const key = Promise.resolve(ipcService.invoke(IPC_CHANNELS.CHANNEL_GET_HTTP_API_KEY, accountId)).then((value) => {
        if (!value) throw new Error('Channel API key is unavailable');
        return value;
      });
      if (typeof ClipboardItem === 'function' && typeof clipboard?.write === 'function') {
        // WebKit requires starting the clipboard write during the click, before IPC resolves.
        const content = key.then((value) => new Blob([value], { type: 'text/plain' }));
        const item = new ClipboardItem({ 'text/plain': content });
        await Promise.all([clipboard.write([item]), content]);
      } else {
        const value = await key;
        await clipboard.writeText(value);
      }
      onResult({ type: 'success', text: toast.apiKeyCopied });
    } catch {
      onResult({ type: 'error', text: toast.apiKeyCopyFailed });
    }
  };

  return (
    <div className="mt-1 flex items-center gap-2">
      <span className="truncate text-zinc-500">{apiKeySet}</span>
      <Button size="sm" variant="ghost" onClick={copyKey} title={actions.copyApiKey}>
        {actions.copy}
      </Button>
    </div>
  );
}
