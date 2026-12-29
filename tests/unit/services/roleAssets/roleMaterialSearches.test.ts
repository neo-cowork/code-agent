// A role reads a private number from its PDF and then uses it: as a search text, a command argument, a file name, a link.
// Every such call goes through the real tool executor. The shared audit and log files must keep the calls, not the number.
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The log file is opened by the first line any imported module logs, so its directory exists before the imports.
const { repo, dataDir } = await vi.hoisted(async () => {
  const { mkdtempSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'role-searches-')));
  process.env.CODE_AGENT_LOG_DIR = join(root, 'app-data', 'logs');
  return { repo: root, dataDir: join(root, 'app-data') };
});

vi.mock('../../../../src/host/platform', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../../src/host/platform')>();
  return { ...original, app: { ...original.app, getPath: () => process.env.CODE_AGENT_DATA_DIR ?? '' } };
});

import { TurnTraceRecorder } from '../../../../src/host/agent/runtime/turnTrace';
import { logCollector } from '../../../../src/host/mcp/logCollector';
import { resetAuditLogger } from '../../../../src/host/security/auditLogger';
import { resetPolicyEnforcer } from '../../../../src/host/security/policyEnforcer';
import { withRoleText } from '../../../../src/host/security/roleTextScope';
import { addRoleMaterial, deleteRoleMaterial } from '../../../../src/host/services/roleAssets/roleMaterials';
import { runAsRecordedCall } from '../../../../src/host/runtime/ledgerToolExecution';
import { recordCachedToolReplay } from '../../../../src/host/tools/cachedToolReplay';
import { __setRgBinaryPathForTest } from '../../../../src/host/tools/modules/shell/grep';
import { ToolExecutor } from '../../../../src/host/tools/toolExecutor';
import type { ToolExecutionResult } from '../../../../src/host/tools/types';

type Options = ConstructorParameters<typeof ToolExecutor>[0];

const OWNER = '海港 物流';
const OTHER = '岸桥';
const PRIVATE_DOCK = 'Cedar-731';
// What the other role may know: how dock numbers look in general.
const ANY_DOCK = '[A-Z][a-z]+-[0-9]{3}';

let materialId: string;
/** The number as the owner read it from its own material, never written into a request. */
let dock: string;

async function call(role: string | undefined, tool: string, args: Record<string, unknown>, options: Partial<Options> = {}) {
  const executor = new ToolExecutor({ workingDirectory: repo, requestPermission: async () => true, ...options });
  executor.setAuditEnabled(true);
  return executor.execute(tool, args, { agentRole: role, sessionId: `session-${role ?? 'main'}` });
}

interface Entry {
  eventType: string; toolName: string; sessionId: string; success: boolean; error?: string; output?: string;
  input: Record<string, unknown>; metadata?: Record<string, unknown>; securityFlags?: string[]; riskLevel?: string;
}

const day = () => new Date().toISOString().split('T')[0];
const auditPath = () => path.join(dataDir, 'audit', `${day()}.jsonl`);

/** Entries a call added. The audit file is written behind the call, so wait for the last one. */
async function recorded(run: () => Promise<unknown>, last: Partial<Entry>): Promise<Entry[]> {
  const read = async () => (await fs.readFile(auditPath(), 'utf8').catch(() => '')).split('\n').filter(Boolean);
  const before = (await read()).length;
  await run();
  let entries: Entry[] = [];
  await vi.waitFor(async () => {
    entries = (await read()).slice(before).map((line) => JSON.parse(line) as Entry);
    expect(entries.at(-1)).toMatchObject(last);
  });
  return entries;
}

beforeAll(async () => {
  vi.stubEnv('CODE_AGENT_HOME', path.join(repo, 'home'));
  vi.stubEnv('CODE_AGENT_DATA_DIR', dataDir);
  await fs.mkdir(path.join(dataDir, 'audit'), { recursive: true });
  await fs.writeFile(path.join(repo, 'manifest.csv'), 'dock,berth\nBirch-204,9\nAlder-118,12\n');
  execFileSync('git', ['init', '-q'], { cwd: repo });
  resetAuditLogger();

  const doc = new PDFDocument();
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<void>((resolve) => { doc.on('end', resolve); });
  doc.text(`Assigned loading dock: ${PRIVATE_DOCK}`);
  doc.end();
  await done;
  materialId = (await addRoleMaterial(OWNER, { kind: 'file', title: 'Arrival.pdf', base64: Buffer.concat(chunks).toString('base64') })).id;

  const material = await call(OWNER, 'MemoryRead', { scope: 'materials', filename: materialId });
  dock = /Assigned loading dock: (\S+)/.exec(material.output ?? '')?.[1] ?? '';
  expect(dock).toBe(PRIVATE_DOCK);
});

afterAll(async () => {
  resetAuditLogger();
  vi.unstubAllEnvs();
  delete process.env.CODE_AGENT_LOG_DIR;
  await fs.rm(repo, { recursive: true, force: true });
});

describe('a role uses a private number from its material', () => {
  const omitted = (text: string, kept = '') => `[role conversation text omitted: ${text.length} characters${kept}]`;

  it('records a shell search and its permission check with the program, not the words', async () => {
    const command = `grep -n '${dock}' manifest.csv`;
    let result: ToolExecutionResult | undefined;
    const entries = await recorded(async () => { result = await call(OWNER, 'Bash', { command, description: `Find ${dock}` }); }, { eventType: 'tool_usage' });
    // The number is not in the manifest, so the search ran and found nothing.
    expect(result).toMatchObject({ success: false });

    const checks = entries.filter((entry) => entry.eventType === 'permission_check');
    expect(checks.length).toBeGreaterThan(0);
    for (const check of checks) {
      expect(check).toMatchObject({
        input: { level: 'execute', command: omitted(command, '; programs: grep') },
        success: true, output: expect.any(String), metadata: { action: expect.any(String), mode: expect.any(String) },
      });
    }
    expect(entries.at(-1)).toMatchObject({
      toolName: 'Bash', sessionId: `session-${OWNER}`, success: false,
      input: { command: omitted(command, '; programs: grep'), description: omitted(`Find ${dock}`) },
      error: expect.any(String),
    });
    expect(JSON.stringify(entries)).not.toContain(dock);
  });

  it('records search tools and links with their existing targets, not the words', async () => {
    const url = `https://example.org/docks/${dock}`;
    const missing = path.join(repo, 'docks', `${dock}.md`);
    const calls: Array<[string, Record<string, unknown>, Record<string, unknown>, Partial<Options>?]> = [
      ['Grep', { pattern: dock, path: repo }, { pattern: omitted(dock), path: repo }],
      ['Glob', { pattern: `**/*${dock}*`, path: repo }, { pattern: omitted(`**/*${dock}*`), path: repo }],
      ['Read', { file_path: missing }, { file_path: omitted(missing) }],
      ['WebFetch', { url, prompt: `What is ${dock}?` }, { url: omitted(url) }, {
        dispatchTool: async () => ({ success: false, error: `404 ${url}`, metadata: { code: 'HTTP_404' } }),
      }],
    ];
    for (const [tool, args, input, options] of calls) {
      const entries = await recorded(() => call(OWNER, tool, args, options), { eventType: 'tool_usage', toolName: tool });
      expect(entries.at(-1)?.input).toMatchObject(input);
      expect(JSON.stringify(entries)).not.toContain(dock);
      if (tool === 'WebFetch') expect(entries.at(-1)).toMatchObject({ error: 'HTTP_404', metadata: { code: 'HTTP_404' } });
    }
  });

  // No tool is admitted to the result cache today. When one is, its replay uses this writer.
  it('keeps a replayed result out of the audit as well', async () => {
    const entries = await recorded(async () => withRoleText({ byRole: true, cwd: repo }, () => recordCachedToolReplay({
      cached: { toolCallId: 'call-1', success: true, output: `docks/${dock}.md` },
      params: { pattern: `**/${dock}*`, path: repo }, toolName: 'Glob', sessionId: 'session-replay', auditEnabled: true,
    })), { sessionId: 'session-replay' });
    expect(entries.at(-1)).toMatchObject({
      input: { pattern: omitted(`**/${dock}*`), path: repo }, output: omitted(`docks/${dock}.md`), success: true,
    });
  });

  it('still records what was refused, blocked or failed, and why', async () => {
    const dispatchTool = vi.fn(async (): Promise<ToolExecutionResult> => { throw new Error(`no such dock ${dock}`); });
    const denied = await recorded(
      () => call(OWNER, 'Bash', { command: `git push origin '${dock}'` }, {
        dispatchTool, requestPermission: async () => ({ approved: false, denialSource: 'user' }),
      }),
      { eventType: 'permission_check', success: false },
    );
    expect(denied.at(-1)).toMatchObject({ toolName: 'Bash', error: expect.stringContaining('Permission denied by user') });

    const unclosed = await recorded(
      () => call(OWNER, 'Bash', { command: `grep "$(cat manifest.csv)" '${dock}` }, { dispatchTool }),
      { eventType: 'permission_check', success: false },
    );
    expect(unclosed.at(-1)?.error).toBeTruthy();

    const blocked = await recorded(
      () => call(OWNER, 'Bash', { command: `dd if='${dock}' of=/dev/disk9` }, { dispatchTool }),
      { eventType: 'security_incident' },
    );
    expect(blocked.at(-1)).toMatchObject({
      riskLevel: 'critical', output: 'Blocked command: Direct disk write with dd',
      input: { command: expect.stringContaining('omitted') },
    });
    expect(Object.values(blocked.at(-1)?.input.securityFlags ?? {})).toEqual(['dd_to_device']);
    expect(dispatchTool).not.toHaveBeenCalled();

    // An ordinary chat's call that made a role read and then broke is private for the same reason.
    const readThenThrow = async () => {
      const read = await call(OWNER, 'MemoryRead', { scope: 'materials', filename: materialId });
      throw new Error(`cannot use ${read.output}`);
    };
    const thrown = await recorded(
      () => call(undefined, 'Read', { file_path: path.join(repo, 'manifest.csv') }, { dispatchTool: readThenThrow }),
      { sessionId: 'session-main', success: false },
    );
    expect(thrown.at(-1)).toMatchObject({
      toolName: 'Read', input: { file_path: path.join(repo, 'manifest.csv') }, error: expect.stringMatching(/^\[role conversation text omitted/),
    });
    expect(JSON.stringify([denied, unclosed, blocked, thrown])).not.toContain(dock);
  });

  it('treats an approved call that runs after a restart like the conversation it belongs to', async () => {
    const run = (messages: Parameters<typeof runAsRecordedCall>[0], sessionId: string) => runAsRecordedCall(messages, async () => {
      const executor = new ToolExecutor({ workingDirectory: repo, requestPermission: async () => true });
      executor.setAuditEnabled(true);
      return executor.execute('Bash', { command: `echo '${dock}'` }, { sessionId });
    });
    const read = { id: 'a', role: 'assistant' as const, content: '', timestamp: 1, toolCalls: [
      { id: 'c', name: 'MemoryRead', arguments: { scope: 'materials', filename: materialId } },
    ] };
    const entries = await recorded(() => run([read], 'session-resumed'), { sessionId: 'session-resumed', eventType: 'tool_usage' });
    expect(JSON.stringify(entries)).not.toContain(dock);
    expect(entries.at(-1)?.input.command).toContain('omitted');
  });

  it('keeps the number out of both log files and leaves an ordinary chat’s lines whole', async () => {
    const { createLogger } = await import('../../../../src/host/services/infra/logger');
    const logger = createLogger('RoleSearches');
    const link = `https://example.org/dispatch/${dock}`;
    const line = (words: string, url: string) => {
      const failed = Object.assign(new Error(`Command failed: rg ${words}\n${words}: No such file`), { code: 'ENOENT' });
      logger.warn('High-risk command detected', { command: words, flags: ['network'] });
      // Host code puts a call's words into sentences, errors, nested fields and fields nobody listed.
      logger.warn(`Failed to fetch ${url}: ${words}`, failed);
      logger.error('Tool threw error', failed, { toolName: 'Grep', count: 3 });
      logger.info(`Skip file ${path.join(repo, `${words}.md`)}`, words, [words], { details: { summary: words, status: 'not_found', model: 'flash-1.5' } });
      logCollector.tool('INFO', 'Tool call: Bash', { toolId: 'call-1', phase: 'execute', args: { command: words } });
      logCollector.tool('ERROR', `Tool result: failed - ${words}`, { toolCallId: 'call-1', path: path.join(repo, 'manifest.csv') });
    };
    withRoleText({ byRole: true }, () => line(dock, link));
    line('Birch-204', 'https://example.org/ordinary');
    const [call1, result1, call2, result2] = logCollector.getLogs('tool', 4);
    const file = path.join(dataDir, 'logs', `code-agent-${day()}.log`);
    const all = await vi.waitFor(async () => {
      const written = (await fs.readFile(file, 'utf8')).split('\n').filter((entry) => entry.includes('"RoleSearches"'));
      expect(written).toHaveLength(8);
      return written;
    });

    expect(call1).toMatchObject({ message: 'Tool call: Bash', metadata: { toolId: 'call-1', phase: 'execute', args: expect.stringContaining('omitted') } });
    expect(result1).toMatchObject({ message: expect.stringMatching(/^Tool result.*omitted/), metadata: { toolCallId: 'call-1', path: path.join(repo, 'manifest.csv') } });
    expect(call2.metadata).toMatchObject({ args: { command: 'Birch-204' } });
    expect(result2.message).toBe('Tool result: failed - Birch-204');

    const role = all.slice(0, 4);
    expect(role[0]).toMatch(/High-risk command detected.*omitted.*network/);
    expect(role[1]).toMatch(/Failed to fetch \[role conversation text omitted.*"code":"ENOENT","stack":" +at /);
    expect(role[2]).toMatch(/Tool threw error.*"stack":" +at .*"toolName":"Grep","count":3/);
    expect(role[3]).toMatch(/Skip file \[role.*"status":"not_found","model":"flash-1.5"/);
    expect(all.slice(4).join('\n')).toMatch(/Failed to fetch https:\/\/example.org\/ordinary: Birch-204.*Command failed: rg Birch-204/);
    // Everything the calls above logged is in these files too.
    expect(await fs.readFile(file, 'utf8')).not.toContain(dock);
    expect(JSON.stringify(logCollector.getLogs('tool'))).not.toContain(dock);
  });

  it('keeps a link a role opened out of the log when its page loads or fails later', async () => {
    const { BrowserService } = await import('../../../../src/host/services/infra/browserService');
    const open = async (url: string, byRole: boolean) => {
      const service = new BrowserService();
      const page = Object.assign(new EventEmitter(), {
        goto: async () => null, setViewportSize: async () => undefined, title: async () => `Dispatch ${url}`, url: () => url,
      });
      Object.assign(service, { ensureBrowser: async () => undefined, context: { newPage: async () => page } });
      await withRoleText({ byRole }, () => service.newTab(url));
      const before = logCollector.getLogs('browser').length;
      page.emit('load');
      page.emit('response', { status: () => 404, url: () => url, request: () => ({ isNavigationRequest: () => false }) });
      page.emit('requestfailed', { url: () => url, failure: () => ({ errorText: 'net::ERR_FAILED' }) });
      page.emit('console', { type: () => 'error', text: () => `Cannot open ${url}` });
      await vi.waitFor(() => expect(logCollector.getLogs('browser').length).toBeGreaterThanOrEqual(before + 4));
      return JSON.stringify(logCollector.getLogs('browser').slice(before));
    };
    const role = await open(`https://example.org/dispatch/${dock}`, true);
    expect(role).toContain('Page Response');
    expect(role).not.toContain(dock);
    const ordinary = await open('https://example.org/dispatch/Birch-204', false);
    expect(ordinary.match(/dispatch\/Birch-204/g)?.length).toBeGreaterThanOrEqual(4);
  });

  it('keeps the number out of a project’s own policy log and of the policy’s explanation', async () => {
    const policyFile = path.join(dataDir, 'policy.toml');
    await fs.writeFile(policyFile, '[filesystem]\ndenied_paths = ["**/sealed/**"]\n[audit]\nlog_all_tool_calls = true\nlog_path = "policy.log"\n');
    resetPolicyEnforcer();
    const sealed = path.join(repo, 'sealed', `${dock}.md`);
    const entries = await recorded(() => call(OWNER, 'Read', { file_path: sealed }), { eventType: 'security_incident' });
    expect(entries.at(-1)).toMatchObject({
      output: `Blocked by policy: Path "${omitted(sealed)}" is denied by policy (pattern: **/sealed/**)`,
      input: { section: expect.any(String) },
    });
    await call(OWNER, 'Grep', { pattern: dock, path: repo });
    await call(undefined, 'Grep', { pattern: 'Alder', path: repo });
    const policyLog = path.join(repo, 'policy.log');
    await vi.waitFor(async () => expect(await fs.readFile(policyLog, 'utf8')).toContain('"pattern":"Alder"'));
    const text = await fs.readFile(policyLog, 'utf8');
    expect(text).toContain(`"pattern":"${omitted(dock)}"`);
    expect(text).toContain('"result":"blocked"');
    expect(text).not.toContain(dock);
    await fs.rm(policyFile);
    resetPolicyEnforcer();
  });

  it('keeps the number out of the run trace, with outcomes and existing files in place', async () => {
    const existing = path.join(repo, 'manifest.csv');
    const proof = (kind: 'file' | 'test' | 'tool', ref: string) => ({
      id: 'call-1', kind, ref, source: 'verification_output', freshness: { capturedAtMs: 1, state: 'read' as const },
      redactionStatus: 'clean' as const,
    });
    const run = (sessionId: string, command: string) => {
      const trace = new TurnTraceRecorder(sessionId);
      trace.record('tool_dispatch', {
        toolCallId: 'call-1', toolName: 'Bash', success: false, durationMs: 5, outcome: 'failed', fromCache: false,
        error: `grep: ${dock}.csv: No such file`,
      });
      trace.record('turn_outcome', {
        terminal: 'completed', verdict: 'verified', source: 'generic', evidenceProblems: [`DELIVERABLE_NOT_ON_DISK: ${dock}.md`],
        evidenceRefs: [proof('file', existing), proof('test', command), proof('tool', 'tool_execution:call-1')],
      });
      trace.record('compensation_registered', {
        compensationId: 'c', executionId: 'e', toolName: 'mail_send', action: 'recall', target: `subject=${dock}`, order: 1, sufficiency: 'unreviewed',
      });
      // The last lines may be written after the run has ended.
      return trace;
    };
    withRoleText({ byRole: true, cwd: repo }, () => run('trace-owner', `grep ${dock} manifest.csv`)).flush();
    run('trace-main', 'grep Birch-204 manifest.csv').flush();

    const text = await fs.readFile(path.join(dataDir, 'traces', 'trace-owner.jsonl'), 'utf8');
    expect(text).not.toContain(dock);
    const [dispatch, outcome] = text.trim().split('\n').map((line) => JSON.parse(line) as { data: Record<string, unknown> });
    expect(dispatch.data).toMatchObject({ toolCallId: 'call-1', toolName: 'Bash', outcome: 'failed', error: expect.stringContaining('omitted') });
    expect((outcome.data.evidenceRefs as Array<{ ref: string }>).map(({ ref }) => ref)).toEqual([
      existing, omitted(`grep ${dock} manifest.csv`), 'tool_execution:call-1',
    ]);
    const ordinary = await fs.readFile(path.join(dataDir, 'traces', 'trace-main.jsonl'), 'utf8');
    expect(ordinary).toContain('grep Birch-204 manifest.csv');
    expect(ordinary).toContain(`grep: ${dock}.csv: No such file`);
    await fs.rm(path.join(dataDir, 'traces', 'trace-main.jsonl'));
  });

  // The other role first finds the folder in a search and then searches again with that folder as the start.
  it.each([
    ['the project', () => repo], ['the roles folder', () => path.join(dataDir, 'roles')], ['a link to the roles folder', () => path.join(repo, 'linked')],
  ])('leaves material files out of a search that starts at %s', async (_, start) => {
    const memories = path.join(dataDir, 'roles', OWNER, 'memories');
    const linked = path.join(repo, 'linked');
    const { id } = await addRoleMaterial(OWNER, { kind: 'text', title: 'Packing plan', content: 'Load 413 cartons.\nLot 7-10-22.' });
    // IDs are random. Any group of one can be digits only, which looks like a line number in a search result.
    const ids = [id, 'da66f845-2664-43e0-b8f2-b525e1fd38ca', '8ed4c531-1f92-4737-8f50-217f02eaa790', '12345678-1234-4234-8234-123456789012'];
    const file = (one: string) => path.join(memories, `material-${one}.md`);
    const ordinary = path.join(dataDir, 'roles', OTHER, 'notes-2024-12-plan.md');
    await fs.mkdir(path.dirname(ordinary), { recursive: true });
    await fs.writeFile(ordinary, 'We loaded 99 cartons.\n');
    await fs.symlink(path.join(dataDir, 'roles'), linked);
    try {
      for (const one of ids.slice(1)) await fs.copyFile(file(id), file(one));
      for (const extra of [{}, { context: 5 }, { head_limit: 3 }]) {
        const found = await call(OTHER, 'Grep', { pattern: 'cartons', path: start(), ...extra });
        expect(found.output).toContain('We loaded 99 cartons.');
        expect(JSON.stringify(found)).not.toMatch(/\b413\b|7-10-22|material-/);
      }
    } finally {
      for (const one of ids) await fs.rm(file(one), { force: true });
      await deleteRoleMaterial(OWNER, id).catch(() => undefined);
      await fs.rm(path.dirname(ordinary), { recursive: true });
      await fs.rm(linked);
    }
  });

  // Without ripgrep the system grep runs. It names a binary file in a sentence, and the ID in that name is no line number.
  // The sentence differs between systems, so the test brings its own grep.
  it.each(['Binary file %s matches', 'grep: %s: binary file matches'])('leaves the files of a material out of a search with a system grep that says "%s"', async (sentence) => {
    const attachment = path.join(dataDir, 'roles', OWNER, 'materials', 'da66f845-2664-43e0-b8f2-b525e1fd38ca', 'file.pdf');
    const ordinary = path.join(repo, 'plan-2024-12-berths.pdf');
    const bytes = Buffer.concat([Buffer.from('413 cartons'), Buffer.from([0, 1, 2, 10])]);
    await fs.mkdir(path.dirname(attachment), { recursive: true });
    for (const file of [attachment, ordinary]) await fs.writeFile(file, bytes);
    const programs = path.join(repo, 'programs');
    await fs.mkdir(programs);
    await fs.writeFile(path.join(programs, 'grep'), `#!/bin/sh\nprintf '${sentence}\\n' '${attachment}' '${ordinary}'\n`, { mode: 0o755 });
    const search = process.env.PATH;
    vi.stubEnv('PATH', [programs, search].join(path.delimiter));
    __setRgBinaryPathForTest(null);
    try {
      const found = await call(OTHER, 'Grep', { pattern: 'cartons', path: repo });
      expect(found.output).toContain('plan-2024-12-berths.pdf');
      expect(JSON.stringify(found)).not.toMatch(/2664|file\.pdf/);
    } finally {
      __setRgBinaryPathForTest(undefined);
      vi.stubEnv('PATH', search);
      await fs.rm(path.dirname(attachment), { recursive: true });
      await fs.rm(ordinary);
      await fs.rm(programs, { recursive: true });
    }
  });

  it.each([undefined, 'explore'])('leaves the command and search of an ordinary chat or helper in the audit (%s)', async (helper) => {
    const shell = await recorded(() => call(helper, 'Bash', { command: 'grep -n Birch-204 manifest.csv' }), { eventType: 'tool_usage' });
    expect(shell.at(-1)).toMatchObject({ input: { command: 'grep -n Birch-204 manifest.csv' }, output: expect.stringContaining('Birch-204,9') });
    const search = await recorded(() => call(helper, 'Grep', { pattern: 'Alder', path: repo }), { eventType: 'tool_usage' });
    expect(search.at(-1)).toMatchObject({ input: { pattern: 'Alder', path: repo }, output: expect.stringContaining('Alder-118') });
  });

  it.each(['before', 'after'])('gives the other role nothing to find %s the material is deleted', async (moment) => {
    if (moment === 'after') {
      await deleteRoleMaterial(OWNER, materialId);
      resetAuditLogger(); // A restart opens the same file again.
    }
    // The shared file is within reach of an ordinary search; that is why its contents matter.
    const reach = await call(OTHER, 'Bash', { command: 'grep -rl permission_check app-data/audit' });
    expect(reach.output ?? reach.error).toContain(`${day()}.jsonl`);

    const search = await call(OTHER, 'Grep', { pattern: ANY_DOCK, path: repo });
    const audit = await call(OTHER, 'Read', { file_path: auditPath() });
    const shell = await call(OTHER, 'Bash', { command: `grep -rnoE '${ANY_DOCK}' manifest.csv app-data/audit app-data/logs app-data/traces policy.log` });
    expect(search.output).toContain('Birch-204');
    expect(audit.output).toContain('permission_check');
    expect(shell.output).toContain('Alder-118');
    expect(JSON.stringify([search, audit, shell])).not.toContain(PRIVATE_DOCK);
  });
});
