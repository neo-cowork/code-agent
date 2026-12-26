import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionStartAgentsInjectHook } from '../../../src/host/hooks/builtins/agentsHooks';
import { discoverAgentFilesCached } from '../../../src/host/context/agentsDiscovery';

vi.mock('../../../src/host/context/agentsDiscovery', () => ({
  discoverAgentFilesCached: vi.fn(),
}));

vi.mock('../../../src/host/services/infra/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

describe('sessionStartAgentsInjectHook', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('skips injection when working directory resolves to filesystem root', async () => {
    const result = await sessionStartAgentsInjectHook({
      event: 'SessionStart',
      sessionId: 'session-root',
      workingDirectory: '/',
      timestamp: Date.now(),
    });

    expect(result.message).toBeUndefined();
    expect(discoverAgentFilesCached).not.toHaveBeenCalled();
  });

  it('discovers instructions from the session working directory', async () => {
    vi.mocked(discoverAgentFilesCached).mockResolvedValue({
      files: [
        {
          relativePath: 'AGENTS.md',
          absolutePath: '/tmp/comate-zulu-demo/AGENTS.md',
          directory: '.',
          content: '# Rules',
          modifiedAt: 0,
          sections: [],
        },
      ],
      combinedInstructions: '# Rules',
      totalFiles: 1,
      discoveryTimeMs: 1,
    });

    await sessionStartAgentsInjectHook({
      event: 'SessionStart',
      sessionId: 'session-project',
      workingDirectory: '/tmp/comate-zulu-demo',
      timestamp: Date.now(),
    });

    expect(discoverAgentFilesCached).toHaveBeenCalledWith('/tmp/comate-zulu-demo', {
      maxDepth: 3,
      includeParents: true,
      maxFiles: 12,
    });
  });

  it('passes additional roots from WorkspaceScope and retains their files when includeParents is false', async () => {
    vi.mocked(discoverAgentFilesCached).mockResolvedValue({
      files: [
        {
          relativePath: 'AGENTS.md',
          absolutePath: '/repo/main/AGENTS.md',
          directory: '.',
          content: '# Main',
          modifiedAt: 0,
          sections: [],
        },
        {
          relativePath: 'docs/CLAUDE.md',
          absolutePath: '/repo/docs/CLAUDE.md',
          directory: 'docs',
          content: '# Docs',
          modifiedAt: 0,
          sections: [],
        },
      ],
      combinedInstructions: '# Main\n# Docs',
      totalFiles: 2,
      discoveryTimeMs: 1,
    });

    const result = await sessionStartAgentsInjectHook(
      {
        event: 'SessionStart',
        sessionId: 'session-multi',
        workingDirectory: '/repo/main',
        workspaceScope: {
          projectId: 'proj_multi',
          primaryRoot: '/repo/main',
          version: 'v1',
          roots: [
            { sourceId: 's1', path: '/repo/main', role: 'primary', access: 'read_write' },
            { sourceId: 's2', path: '/repo/docs', role: 'additional', access: 'read_only' },
          ],
        },
        timestamp: Date.now(),
      },
      3,
      false,
    );

    expect(discoverAgentFilesCached).toHaveBeenCalledWith('/repo/main', {
      maxDepth: 3,
      includeParents: false,
      maxFiles: 12,
      additionalRoots: ['/repo/docs'],
    });
    expect(result.message).toContain('# AGENTS.md');
    expect(result.message).toContain('# docs/CLAUDE.md');
  });
});
