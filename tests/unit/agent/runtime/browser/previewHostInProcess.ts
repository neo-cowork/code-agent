import { vi } from 'vitest';
import type { PreviewPayload } from '../../../../../src/host/runtime/browserHost/protocol';

// Vitest runs from source without the adjacent browserHost.cjs. The fork has a separate Node probe.
vi.mock('../../../../../src/host/runtime/browserHost/client', async () => {
  const { previewArtifact } = await import('../../../../../src/host/runtime/browserHost/previewArtifact');
  return { runBrowserJob: (_operation: string, payload: PreviewPayload) => previewArtifact(payload) };
});
