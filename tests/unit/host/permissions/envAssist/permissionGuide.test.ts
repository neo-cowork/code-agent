import { describe, expect, it, vi } from 'vitest';
import { createShellPermissionGuide } from '../../../../../src/host/permissions/envAssist/grants/permissionGuide';

describe('createShellPermissionGuide', () => {
  it.each(['accessibility', 'screenCapture'])('asks the shell for Neo itself on %s without naming a path', async (pane) => {
    const post = vi.fn(async () => ({ opened: true }));
    const helperAppDir = vi.fn(async () => '/A/Helper.app');
    expect(await createShellPermissionGuide({ post } as never, helperAppDir).show(pane, 'neo')).toBe(true);
    expect(post).toHaveBeenCalledExactlyOnceWith('/v1/guide/show', { pane });
    expect(helperAppDir).not.toHaveBeenCalled();
  });

  it.each(['automation', 'calendars', 'filesAndFolders', 'inputMonitoring'])('leaves %s to plain Settings', async (pane) => {
    const post = vi.fn();
    expect(await createShellPermissionGuide({ post } as never).show(pane, 'neo')).toBe(false);
    expect(post).not.toHaveBeenCalled();
  });

  it('a shell that cannot close the panel never breaks the grant', async () => {
    const post = vi.fn(async () => { throw new Error('bridge_unreachable'); });
    await expect(createShellPermissionGuide({ post } as never).hide('accessibility')).resolves.toBeUndefined();
  });
});
