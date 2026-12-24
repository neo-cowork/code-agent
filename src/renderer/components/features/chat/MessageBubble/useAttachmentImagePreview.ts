import { useEffect, useState } from 'react';
import type { MessageAttachment } from '@shared/contract';
import { IPC_DOMAINS } from '@shared/ipc';
import ipcService from '../../../../services/ipcService';
import { isAbsoluteLocalPath } from '../../../../utils/localFilePath';
import { createLogger } from '../../../../utils/logger';
import { previewDispatch } from '../../../../utils/previewable';
import { resolveFileUrl } from '../../../../utils/resolveFileUrl';

const logger = createLogger('AttachmentPreview');

type HeicResult = { state: 'ready'; imagePath: string } | { state: 'error'; code: 'heic-failed' };
type Preview =
  | { state: 'converting'; original: string; attachment: MessageAttachment }
  | { state: 'ready'; original: string; previewSrc: string }
  | { state: 'failed'; original: string };

export function useAttachmentImagePreview(attachment: MessageAttachment) {
  const [preview, setPreview] = useState<Preview>();
  const isHeic = /^image\/hei[cf](?:-sequence)?(?:;|$)/i.test(attachment.mimeType)
    || previewDispatch(attachment.name).isHeic || previewDispatch(attachment.path).isHeic;

  useEffect(() => setPreview(undefined), [attachment]);

  useEffect(() => {
    if (preview?.state !== 'converting' || preview.attachment !== attachment) return;
    const { original } = preview;
    const filePath = attachment.path;
    if (!filePath || !isAbsoluteLocalPath(filePath)) {
      logger.warn('HEIC preview missing local path');
      setPreview({ state: 'failed', original });
      return;
    }
    let cancelled = false;
    async function convert() {
      try {
        const result = await ipcService.invokeDomain<HeicResult>(IPC_DOMAINS.WORKSPACE, 'previewHeic', { filePath });
        if (cancelled) return;
        if (result.state === 'ready' && result.imagePath) {
          setPreview({ state: 'ready', original, previewSrc: resolveFileUrl(result.imagePath) });
          return;
        }
        logger.warn('HEIC conversion failed', { code: result.state === 'error' ? result.code : 'missing-image' });
      } catch {
        if (cancelled) return;
        logger.warn('HEIC preview call threw');
      }
      setPreview({ state: 'failed', original });
    }
    void convert();
    return () => { cancelled = true; };
  }, [preview, attachment]);

  return {
    isHeic,
    converting: preview?.state === 'converting',
    previewSrc: preview?.state === 'ready' ? preview.previewSrc : undefined,
    failedSrc: preview?.state === 'failed' ? preview.original : undefined,
    resetPreview: () => setPreview(undefined),
    onImageError: (src: string) => {
      // Probe the original on failure, even if it was the cached JPEG that failed.
      if (preview?.state === 'ready') setPreview({ state: 'failed', original: preview.original });
      else if (isHeic) setPreview({ state: 'converting', original: src, attachment });
      else setPreview({ state: 'failed', original: src });
    },
  };
}
