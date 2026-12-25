import React, { useEffect, useState } from 'react';
import { useI18n } from '../../../../hooks/useI18n';

async function classifyFailure(src: string, signal: AbortSignal) {
  try {
    const url = new URL(src, window.location.href);
    if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) return 'unavailable';
    const response = await fetch(url.href, { signal, mode: 'same-origin', redirect: 'error' });
    // Status is enough. Do not buffer a second copy of the failed image.
    void response.body?.cancel().catch(() => undefined);
    return response.ok ? 'corrupt' : 'unavailable';
  } catch {
    return 'unavailable';
  }
}

// Mounted only for the failed attempt. Retry unmounts it and cancels any stale probe.
export function ImageFailureMessage({ src, isHeic }: { src: string; isHeic: boolean }) {
  const { t } = useI18n();
  const [cause, setCause] = useState<'corrupt' | 'unavailable' | undefined>(
    src.startsWith('data:') ? 'corrupt' : undefined,
  );
  useEffect(() => {
    if (src.startsWith('data:')) return;
    const controller = new AbortController();
    void classifyFailure(src, controller.signal).then(result => {
      if (!controller.signal.aborted) setCause(result);
    });
    return () => controller.abort();
  }, [src]);

  const copy = t.attachmentPreview;
  if (isHeic && !cause) return <span role="status">{t.common.loading}</span>;
  if (isHeic && cause === 'corrupt') return <>
    <span className="text-xs text-zinc-400">{copy.imageUnsupported}</span>
    <span className="text-2xs text-zinc-400">{copy.imageUnsupportedHint}</span>
  </>;
  return <>
    <span className="text-xs text-zinc-400">{cause === 'corrupt' ? copy.imageCorrupt : copy.imageUnavailable}</span>
    {cause && <span className="text-2xs text-zinc-600">
      {cause === 'corrupt' ? copy.imageCorruptHint : copy.imageUnavailableHint}
    </span>}
  </>;
}
