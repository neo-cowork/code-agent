import { describe, expect, it, vi } from 'vitest';
import { killPortHolder } from '../../../src/web/portCleanup';
import { cleanupPortBeforeStandaloneStart } from '../../../src/web/standalonePortCleanup';

const EXPECTED_ENTRY = '/repo/dist/web/webServer.cjs';

type Exec = (file: string, args: string[]) => string;

function listenerArgs(port: number): string[] {
  return ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'];
}

function execEvents(events: string[], handlers: {
  pids?: string;
  commands?: Record<string, string>;
  cwd?: Record<string, string>;
  throwForPids?: Set<string>;
}): Exec {
  return (file, args) => {
    events.push(`exec:${file}:${args.join(' ')}`);
    if (file === 'lsof' && args.includes('-sTCP:LISTEN')) {
      return handlers.pids ?? '';
    }
    if (file === 'lsof' && args.includes('-d') && args.includes('cwd')) {
      const pid = args[args.indexOf('-p') + 1];
      const cwd = handlers.cwd?.[pid];
      if (!cwd) throw new Error('cwd unavailable');
      return `p${pid}\nfcwd\nn${cwd}\n`;
    }
    if (file === 'ps') {
      const pid = args[args.indexOf('-p') + 1];
      if (handlers.throwForPids?.has(pid)) throw new Error('process exited');
      return handlers.commands?.[pid] ?? '';
    }
    return '';
  };
}

describe('killPortHolder', () => {
  it('kills only the verified Neo listener in a mixed set and logs every skip', async () => {
    const events: string[] = [];
    const exec = vi.fn(execEvents(events, {
      pids: '101\n202\n303\n404\n999\n202\nnot-a-pid\n',
      commands: {
        101: `node ${EXPECTED_ENTRY}`,
        202: `node server.js ${EXPECTED_ENTRY}`,
        303: 'postgres -D /var/lib/postgresql/data',
        404: `node ${EXPECTED_ENTRY}.bak`,
      },
    }));
    const log = vi.fn((message: string) => events.push(`log:${message}`));

    await killPortHolder(28_080, {
      currentPid: '999',
      expectedEntry: EXPECTED_ENTRY,
      exec,
      log,
      wait: async () => {},
    });

    expect(exec).toHaveBeenNthCalledWith(1, 'lsof', listenerArgs(28_080));
    expect(exec).not.toHaveBeenCalledWith('ps', expect.arrayContaining(['999']));
    expect(exec).toHaveBeenCalledWith('kill', ['-9', '101']);
    expect(exec).not.toHaveBeenCalledWith('kill', expect.arrayContaining(['202']));
    expect(exec).not.toHaveBeenCalledWith('kill', expect.arrayContaining(['303']));
    expect(exec).not.toHaveBeenCalledWith('kill', expect.arrayContaining(['404']));

    for (const pid of ['202', '303', '404']) {
      const skip = events.find((event) => event.includes(`PID ${pid}`) && event.startsWith('log:'));
      expect(skip, `missing skip log for ${pid}`).toBeTruthy();
      expect(skip).toContain('command:');
      expect(skip).toContain('reason:');
    }
    expect(events.find((event) => event.includes('PID 202'))).toContain('not the expected Neo server entry');
    expect(events.find((event) => event.includes('PID 303'))).toContain('not a Node process');
    expect(events.find((event) => event.includes('PID 404'))).toContain('not the expected Neo server entry');
    expect(events.filter((event) => event.startsWith('exec:kill:'))).toEqual(['exec:kill:-9 101']);
  });

  it('accepts an exact absolute entry in a path with spaces', async () => {
    const events: string[] = [];
    const expected = '/tmp/neo app/dist/web/webServer.cjs';
    const exec = vi.fn(execEvents(events, {
      pids: '101\n',
      commands: { 101: `node ${expected}` },
    }));

    await killPortHolder(28_080, {
      expectedEntry: expected,
      exec,
      log: () => {},
      wait: async () => {},
    });

    expect(exec).toHaveBeenCalledWith('kill', ['-9', '101']);
  });

  it('accepts a corroborated relative launch whose path contains a space', async () => {
    const events: string[] = [];
    const exec = vi.fn(execEvents(events, {
      pids: '101\n',
      commands: {
        101: 'node neo app/dist/web/webServer.cjs',
      },
      cwd: {
        101: '/repo',
      },
    }));

    await killPortHolder(28_080, {
      expectedEntry: '/repo/neo app/dist/web/webServer.cjs',
      exec,
      log: () => {},
      wait: async () => {},
    });

    expect(exec).toHaveBeenCalledWith('kill', ['-9', '101']);
  });

  it('does not mistake an argument to a stdin script for the Neo entry', async () => {
    const events: string[] = [];
    const exec = vi.fn(execEvents(events, {
      pids: '101\n202\n',
      commands: {
        101: `node - ${EXPECTED_ENTRY}`,
        202: `node ${EXPECTED_ENTRY}`,
      },
    }));
    const log = vi.fn((message: string) => events.push(`log:${message}`));

    await killPortHolder(28_080, {
      expectedEntry: EXPECTED_ENTRY,
      exec,
      log,
      wait: async () => {},
    });

    expect(events.filter((event) => event.startsWith('exec:kill:'))).toEqual(['exec:kill:-9 202']);
    expect(exec).not.toHaveBeenCalledWith('kill', expect.arrayContaining(['101']));
    expect(events.some((event) => event.includes('PID 101') && event.includes('reason:'))).toBe(true);
    expect(events.find((event) => event.includes('PID 101'))).toContain('no Node script entry argument');
  });

  it('does not scan through an unrecognized Node option and treat its value as the entry', async () => {
    const events: string[] = [];
    const exec = vi.fn(execEvents(events, {
      pids: '101\n202\n',
      commands: {
        101: `node --cpu-prof --cpu-prof-dir ${EXPECTED_ENTRY} server.js`,
        202: `node ${EXPECTED_ENTRY}`,
      },
    }));
    const log = vi.fn((message: string) => events.push(`log:${message}`));

    await killPortHolder(28_080, {
      expectedEntry: EXPECTED_ENTRY,
      exec,
      log,
      wait: async () => {},
    });

    expect(events.filter((event) => event.startsWith('exec:kill:'))).toEqual(['exec:kill:-9 202']);
    expect(exec).not.toHaveBeenCalledWith('kill', expect.arrayContaining(['101']));
    expect(events.find((event) => event.includes('PID 101'))).toContain('no Node script entry argument');
  });

  it('accepts a relative launch only when the listener cwd corroborates the expected entry', async () => {
    const events: string[] = [];
    const exec = vi.fn(execEvents(events, {
      pids: '101\n202\n',
      commands: {
        101: 'node dist/web/webServer.cjs',
        202: 'node dist/web/webServer.cjs',
      },
      cwd: {
        101: '/repo',
        202: '/other-repo',
      },
    }));
    const log = vi.fn();

    await killPortHolder(28_080, {
      expectedEntry: EXPECTED_ENTRY,
      exec,
      log,
      wait: async () => {},
    });

    expect(exec).toHaveBeenCalledWith('kill', ['-9', '101']);
    expect(events.filter((event) => event.startsWith('exec:kill:'))).toEqual(['exec:kill:-9 101']);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('PID 202'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('not the expected Neo server entry'));
  });

  it.each([
    ['throwing ps', new Set(['101']), undefined],
    ['empty ps', undefined, ''],
  ])('%s reports the command unavailable diagnostic and never signals', async (_name, throwForPids, emptyCommand) => {
    const events: string[] = [];
    const exec = vi.fn(execEvents(events, {
      pids: '101\n',
      commands: { 101: emptyCommand ?? `node ${EXPECTED_ENTRY}` },
      throwForPids,
    }));
    const log = vi.fn((message: string) => events.push(`log:${message}`));

    await killPortHolder(28_080, {
      expectedEntry: EXPECTED_ENTRY,
      exec,
      log,
      wait: async () => {},
    });

    expect(events.filter((event) => event.startsWith('exec:kill:'))).toEqual([]);
    expect(events.some((event) => event.includes('<command unavailable>'))).toBe(true);
    expect(events.some((event) => event.includes('identity unavailable'))).toBe(true);
  });

  it('does not let a failed probe for one holder authorize signaling another pid', async () => {
    const events: string[] = [];
    const exec = vi.fn(execEvents(events, {
      pids: '101\n202\n',
      commands: {
        202: `node ${EXPECTED_ENTRY}`,
      },
      throwForPids: new Set(['101']),
    }));

    await killPortHolder(28_080, {
      expectedEntry: EXPECTED_ENTRY,
      exec,
      log: (message) => events.push(`log:${message}`),
      wait: async () => {},
    });

    expect(events.filter((event) => event.startsWith('exec:kill:'))).toEqual(['exec:kill:-9 202']);
    expect(events.some((event) => event.includes('PID 101') && event.includes('identity unavailable'))).toBe(true);
  });
});

describe('cleanupPortBeforeStandaloneStart', () => {
  it('skips the port probe entirely when the desktop shell boot token is present', async () => {
    const exec = vi.fn(() => {
      throw new Error('cleanup must not probe the port');
    });

    const attempted = await cleanupPortBeforeStandaloneStart(28_080, EXPECTED_ENTRY, {
      CODE_AGENT_TAURI_BOOT_TOKEN: 'boot-token',
    } as NodeJS.ProcessEnv, { exec });

    expect(attempted).toBe(false);
    expect(exec).not.toHaveBeenCalled();
  });

  it('runs the listener probe for standalone startup without the boot token', async () => {
    const exec = vi.fn(() => '');

    const attempted = await cleanupPortBeforeStandaloneStart(28_080, EXPECTED_ENTRY, {} as NodeJS.ProcessEnv, {
      exec,
      wait: async () => {},
    });

    expect(attempted).toBe(true);
    expect(exec).toHaveBeenCalledWith('lsof', listenerArgs(28_080));
  });
});
