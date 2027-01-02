import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { desktopDemoRoutes as routes } from '../../../src/host/ipc/workspaceDesktopDemo.ipc';
import { synthesizeDemo } from '../../../src/host/services/surfaceExecution/demoDraft';
import { confirmSkillDraft } from '../../../src/host/services/skills/skillDraftQueue';
import type { DesktopSnapshot } from '../../../src/shared/contract/desktopDemo';
import type { DemoDraft } from '../../../src/shared/contract/demoDraft';
import EB1 from './desktopDemo/EB1.json';

vi.mock('../../../src/host/permissions/envAssist/shellBridge/client', async original => {
  const lib = await original<typeof import('../../../src/host/permissions/envAssist/shellBridge/client')>();
  return { ...lib, resolveShellBridgeClientFromEnv: () => lib.resolveShellBridgeClientFromEnv({
    CODE_AGENT_ENV_ASSIST_BRIDGE_URL: 'http://127.0.0.1:4567',
    CODE_AGENT_ENV_ASSIST_BRIDGE_TOKEN: 'fixture',
  }, 'darwin') };
});

const focused = 'AXFocusedUIElementChanged';
const changed = 'AXValueChanged';
const grid = { event: focused, node: { AXRole: 'AXLayoutArea', AXDescription: 'Book,销售明细,used' } };
const next = { event: focused, node: { ...grid.node, AXDescription: 'Book,汇总,used' } };
const initial = { ...grid, selection: 'E2' };
const editor = { event: focused, node: { AXRole: 'AXTextArea', AXIdentifier: 'XLIncellEditor', AXValue: '85' } };
const typing = [initial, editor];
const move = { event: changed, node: { AXRole: 'AXTextField', AXValue: 'E3' } };
const back = { ...move, node: { ...move.node, AXValue: 'E2' } };
const button = { event: focused, foreign: true, node: { AXRole: 'AXButton', AXIdentifier: '汇总' } };
const check = { event: 'check', wait: 0.6 };
const late = [...typing, grid, { ...check, liveBox: 'E3' }];
const missed = { ...check, focus: next.node };
const panel = { event: 'AXSheetCreated', node: { AXRole: 'AXSheet', AXIdentifier: 'save-panel' } };
const save = [panel, { ...next, copy: 'copy.xlsx' }];
const closing = { ...panel, detached: true };
const unknown = { event: 'AXFocusedWindowChanged', front: { AXRole: 'AXWindow' } };
const stop = { op: 'stop', recordingId: 'fixture' };
const cell = { kind: 'cell' as const, address: 'E2', sheet: '销售明细', value: '85' };
const sheet = { kind: 'sheet' as const, sheet: '汇总' };
const copy = { kind: 'copy' as const, fileName: 'copy.xlsx' };
const clean = { steps: [cell], gaps: [] };

it('preserves Excel targets and flags a missed switch in the host draft', () => {
  const source = { appId: 'com.microsoft.Excel', fileName: 'report.xlsx' } as const;
  const complete = synthesizeDemo({ source, steps: [cell, sheet, copy], gaps: [] }, 'en');
  expect(complete.hasGaps).toBeFalsy();
  expect(complete.steps).toMatchObject([
    { kind: 'cell', desktopTarget: { sheet: '销售明细', address: 'E2' }, value: { candidate: '85' } },
    { kind: 'sheet', desktopTarget: { sheet: '汇总' } },
    { kind: 'copy', desktopTarget: { fileName: 'copy.xlsx' } },
  ]);
  const incomplete = synthesizeDemo({ source, steps: [cell, copy], gaps: ['unknown-sheet'] }, 'en');
  expect(incomplete.hasGaps).toBe(true);
  expect(incomplete.steps.map(step => step.kind)).toEqual(['cell', 'copy']);
});

if (process.platform === 'darwin') describe('Excel AX timing', () => {
  let root: string;
  const replay = (events: unknown[]) => {
    const result = JSON.parse(execFileSync(join(root, 'replay'), {
      input: JSON.stringify(events), encoding: 'utf8',
    })) as DesktopSnapshot & { lines: string[]; reply: DesktopSnapshot; unfinished: boolean };
    if (process.env.NEO_AX_FIXTURE_TRACE) console.log(JSON.stringify({ events, result }));
    return result;
  };
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'excel-timing-'));
    vi.stubEnv('CODE_AGENT_CU_LOCK_PATH', join(root, 'desktop.lock'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', root);
    execFileSync('clang', ['-fobjc-arc', '-framework', 'Cocoa', '-framework', 'ApplicationServices',
      'tests/unit/ipc/desktopDemo/replay.m', '-o', join(root, 'replay')]);
  }, 30_000);
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it('holds Name Box first through duplicate and return to the original address', () => {
    expect(replay([...typing, move, move])).toMatchObject({ steps: [], unfinished: true });
    for (const moves of [[move], [move, move], [move, back]]) {
      expect(replay([...typing, ...moves, grid, stop]).reply).toMatchObject(clean);
    }
    expect(replay([...typing, move, { ...check, focus: grid.node }, stop]).reply).toMatchObject(clean);
    expect(replay([...typing, { ...move, focus: grid.node }, stop]).reply).toMatchObject(clean);
  });
  it('accepts a late notification after an expired check', () => {
    expect(replay(late)).toMatchObject({ steps: [], unfinished: true, gaps: [] });
    expect(replay([...late, check, move, stop]).reply).toMatchObject(clean);
    expect(replay([...typing, grid, { ...check, boxFailure: 'AXValue' }]).gaps).toEqual(['late-commit']);
  });
  it.each([
    ['mouse', [...typing, move, grid, button, next]],
    ['keyboard', [...late, move, next]],
  ] as const)('%s records cell sheet copy until Done and creates three draft steps', async (_, events) => {
    const sequence = [...events, ...save, closing, unknown, { ...check, restore: true, wait: 2.1 }];
    expect(replay(sequence)).toMatchObject({ state: 'recording', gaps: [], steps: [cell, sheet, copy] });
    const { draft, input } = await synthesize(sequence.slice(1), [], [cell, sheet, copy]);
    expect(draft.steps).toHaveLength(3);
    await routes.desktopDiscard({}, input);
  });
  it('bounds closing panel and unidentified front grace after copy', () => {
    for (const event of [closing, unknown, { event: 'check', appFailure: 'AXFocusedWindow' }]) {
      expect(replay([initial, ...save, event])).toMatchObject({ state: 'recording', steps: [copy], gaps: [] });
      const after = replay([initial, ...save, { ...event, wait: 2.1 }]);
      if (event === closing) expect(after).toMatchObject({ state: 'recording', steps: [copy], gaps: [] });
      else expect(after.reason).toBe('left-window');
    }
  });
  it.each([
    ['left-app', { ...check, otherApp: true }],
    ['left-window', { ...unknown, front: { AXRole: 'AXWindow', AXDocument: 'file:///a/other.xlsx' } }],
  ] as const)('stops %s during recording and immediately after copy', (reason, event) => {
    for (const prefix of [[initial], [initial, ...save]]) {
      expect(replay([...prefix, event])).toMatchObject({ state: 'stopped', reason });
    }
  });
  it('diagnoses start front control and late exits using fixed codes only', () => {
    const lines = [
      ...replay([{ ...initial, begin: true, otherWindow: true }]).lines,
      ...replay([{ ...initial, begin: true, front: { AXRole: '销售明细 E2 E3 85 report.xlsx copy.xlsx' } }]).lines,
      ...replay([...typing, grid, { ...unknown, event: 'report.xlsx' }]).lines,
      ...replay([initial, { ...panel, node: { AXRole: 'AXDialog' } }]).lines,
      ...replay([initial, { ...button, depth: 33 }]).lines,
      ...replay([...typing, grid, { ...check, boxFailure: 'AXValue' }]).lines,
    ];
    expect(lines).toEqual([
      'excel-demo start event=initial role=AXWindow reason=other-window wait=never grid=0',
      'excel-demo start event=initial role=other reason=other-window wait=never grid=0',
      'excel-demo front event=other role=AXWindow reason=other-window wait=open grid=1',
      'excel-demo dropped event=other role=other reason=unfinished-entry wait=never grid=0',
      'excel-demo control event=AXSheetCreated role=AXDialog reason=unverified-panel wait=never grid=0',
      'excel-demo control event=AXFocusedUIElementChanged role=AXButton reason=chain-too-deep wait=never grid=0',
      'excel-demo dropped event=check role=other reason=late-commit wait=expired grid=1',
    ]);
    expect(lines.join(' ')).not.toMatch(/销售明细|汇总|E2|E3|85|report|copy|xlsx|file:|\/a\//);
  });
  it('ignores detached controls and never accepts their data', () => {
    for (const event of [button, { ...button, detached: true }, { ...button, depth: 33 }]) {
      expect(replay([initial, event, next, stop]).reply).toMatchObject({ reason: 'done', steps: [sheet], gaps: [] });
    }
    for (const event of [editor, move, next]) {
      const result = replay([...typing, { ...event, foreign: true }, stop]);
      expect(result).toMatchObject({ reason: 'done', steps: [] });
      expect(result.gaps).toContain(event === next ? 'unknown-sheet' : 'value-in-doubt');
    }
  });
  it('keeps an unproven edit as a gap across every boundary', () => {
    for (const boundary of [[], [next], save, [editor]]) {
      expect(replay([...typing, move, ...boundary, stop]).gaps).toContain('unfinished-entry');
      expect(replay([...late, ...boundary, stop]).gaps).toContain('late-commit');
    }
  });
  it('recognizes Esc with or without a Name Box event', () => {
    for (const events of [[back], [check]]) {
      expect(replay([...typing, grid, ...events, stop]).reply).toMatchObject({ steps: [], gaps: [] });
    }
  });
  it('resolves a check only on grid notification and ignores used range changes', () => {
    expect(replay([initial, missed]).steps).toEqual([]);
    expect(replay([initial, missed, stop]).gaps).toEqual(['unknown-sheet']);
    expect(replay([initial, missed, next, stop]).reply).toMatchObject({ steps: [sheet], gaps: [] });
    const focus = { ...grid.node, AXDescription: 'Book, 销售明细, changed' };
    expect(replay([initial, { ...check, focus }, stop]).reply).toMatchObject({ steps: [], gaps: [] });
  });

  it('R2 continues after a detached closing panel on either side of the settle check', () => {
    for (const elapsed of [[...Array(9).fill(tick), { ...closing, wait: 0.25 }], [...Array(11).fill(tick), { ...closing, wait: 0.1 }]]) {
      expect(replay([initial, panel, { ...grid, copy: 'copy.xlsx' }, ...elapsed, tick, tick, tick, stop]).reply)
        .toMatchObject({ reason: 'done', steps: [copy], gaps: [] });
    }
  });
  it('R2 never treats the original address after grid read failure as a move', () => {
    for (const busy of [{ ...grid, node: { ...grid.node, failure: 'AXDescription' } }, { ...grid, detached: true }]) {
      expect(replay([...typing, busy, back, grid, stop]).reply).toMatchObject({ reason: 'done', steps: [] });
    }
  });

  const tick = { event: 'check', wait: 0.2 };
  const saved = [initial, panel, { ...grid, copy: 'copy.xlsx' }];
  it('ignores a verified same-sheet grid behind a temporarily unknown front after copy', () => {
    for (const event of [{ ...grid, front: unknown.front }, { ...grid, appFailure: 'AXFocusedWindow' }]) {
      expect(replay([...saved, event, { ...tick, restore: true }, stop]).reply)
        .toMatchObject({ reason: 'done', steps: [copy], gaps: [] });
    }
    for (const event of [next, { ...grid, foreign: true }, { ...grid, node: { ...grid.node, failure: 'AXDescription' } }]) {
      expect(replay([...saved, { ...event, front: unknown.front }, { ...tick, restore: true }, stop]).gaps)
        .toEqual(['unknown-sheet']);
    }
  });
  it('retries a transient front read at expiry after the workbook returned', () => {
    const recovered = [...saved, unknown, { ...tick, restore: true, wait: 1.9 }];
    for (const failure of [{ appFailure: 'AXFocusedWindow' }, { frontPanel: { ...panel.node, failure: 'AXParent' } }]) {
      const busy = { ...tick, ...failure };
      expect(replay([...recovered, busy, { ...tick, restore: true }, next, stop]).reply)
        .toMatchObject({ reason: 'done', steps: [copy, sheet], gaps: [] });
      expect(replay([...recovered, busy, { ...busy, wait: 5.1 }]).reason).toBe('interrupted');
    }
    expect(replay([...recovered, { ...unknown, wait: 0.2 }]).reason).toBe('left-window');
    expect(replay([...saved, unknown, { ...tick, wait: 2.1 }]).reason).toBe('left-window');
  });
  it('retains the verified return across consecutive AX failures spanning the deadline', () => {
    const prefix = [...saved, { ...tick, wait: 1.7 }];
    for (const failure of [{ appFailure: 'AXFocusedWindow' }, { frontPanel: { ...panel.node, failure: 'AXParent' } }]) {
      const busy = { ...tick, ...failure };
      expect(replay([...prefix, busy, busy, { ...tick, restore: true }, next, stop]).reply)
        .toMatchObject({ reason: 'done', steps: [copy, sheet], gaps: [] });
    }
    const lost = { ...unknown, wait: 0.2 };
    expect(replay([...prefix, lost, { ...tick, appFailure: 'AXFocusedWindow' }]).reason).toBe('left-window');
  });
  it('G1 preserves held edits across read failures and subsequent typing', () => {
    const editor90 = { ...editor, node: { ...editor.node, AXValue: '90' } };
    const move4 = { ...move, node: { ...move.node, AXValue: 'E4' } };
    for (const failure of [
      { ...tick, appFailure: 'AXFocusedWindow' },
      { ...tick, focus: { ...grid.node, failure: 'AXSubrole' } },
      { ...editor, node: { ...editor.node, failure: 'AXIdentifier' } },
      { ...move, node: { ...move.node, failure: 'AXValue' } },
      { ...editor, foreign: true },
    ]) {
      for (const recovery of [[], [grid]]) {
        const result = replay([...typing, move, failure, ...recovery, editor90, grid, move4, stop]);
        expect(result.gaps).toContain('value-in-doubt');
        expect(result.steps).not.toContainEqual(cell);
      }
    }
    expect(replay([...typing, { ...tick, appFailure: 'AXFocusedWindow' }, editor, grid, move, stop]).reply)
      .toMatchObject(clean);
  });
  it('G2 cancels Esc on sustained live grid focus without a grid notification', () => {
    const checks = Array(10).fill({ ...tick, focus: grid.node, liveBox: 'E2' });
    for (const after of [[{ ...move, focus: grid.node }], [move, grid]]) {
      expect(replay([...typing, ...checks, ...after, stop]).reply).toMatchObject({ steps: [], gaps: [] });
    }
  });
  it('G3 keeps the verified save panel across the first copy deadline', () => {
    for (const wait of [1, 2.5]) {
      const second = { ...panel, frontPanel: panel.node, wait };
      expect(replay([initial, panel, { ...grid, copy: 'copy.xlsx' }, second, { ...tick, wait: 3 },
        { ...grid, restore: true, copy: 'copy2.xlsx' }, stop]).reply).toMatchObject({
        reason: 'done', steps: [copy, { kind: 'copy', fileName: 'copy2.xlsx' }], gaps: [],
      });
    }
  });
  it('G4 rejects stale editor text on unreadable front during copy grace', () => {
    const first = { ...editor, node: { ...editor.node, AXValue: '8' } };
    const result = replay([initial, panel, { ...grid, copy: 'copy.xlsx' }, initial, first,
      { ...editor, appFailure: 'AXFocusedWindow' }, grid, move, stop]);
    expect(result.reply).toMatchObject({ steps: [copy], gaps: ['value-in-doubt'] });
  });
  it('G5 tolerates transient panel parent read errors', () => {
    const busy = { ...panel, node: { ...panel.node, failure: 'AXParent' } };
    expect(replay([initial, busy, panel, ...save, stop]).reply).toMatchObject({ reason: 'done', steps: [copy] });
  });
  it('G6 never forgets an expired live move when the next notification returns to E2', () => {
    const result = replay([...late, back, stop]);
    expect(result.reply).toMatchObject({ steps: [], gaps: ['late-commit'] });
  });

  // The fixture workbook keeps 80 in E2 after esc and takes the typed text otherwise.
  // The notifications are the same either way, so only the cell can tell them apart.
  const click = { ...move, node: { ...move.node, AXValue: 'G7' }, wait: 0.2 };
  const arrow = { ...move, wait: 0.1 };
  const live = { ...move, focus: grid.node };
  it.each([
    ['a mouse move in the wait', [grid, click]],
    ['a keyboard move in the wait', [grid, arrow]],
    ['a move after the wait', [grid, { ...move, wait: 0.6 }]],
    ['the Name Box first, grid focus live', [live]],
    ['the Name Box first, then the grid', [move, grid]],
    ['a duplicate Name Box, then the grid', [move, move, grid]],
    ['a move seen only by the check', [grid, { ...check, liveBox: 'E3' }, move]],
  ] as const)('separates Esc from Return before %s', (_, [first, ...rest]) => {
    expect(replay([...typing, { ...first, esc: true }, ...rest, stop]).reply).toMatchObject({ reason: 'done', steps: [], gaps: [] });
    expect(replay([...typing, first, ...rest, stop]).reply).toMatchObject({ reason: 'done', ...clean });
  });
  it('drops only the edit when the real capture ends with Esc', () => {
    const closed = EB1.findIndex(row => row.node.AXValue === '85') + 1;
    const kinds = (rows: readonly unknown[]) => replay([...rows, stop]).reply;
    expect(kinds(EB1).steps.map(step => step.kind)).toEqual(['cell', 'sheet', 'sheet', 'copy']);
    const cancelled = kinds(EB1.map((row, index) => index === closed ? { ...row, esc: true } : row));
    expect(cancelled.steps.map(step => step.kind)).toEqual(['sheet', 'sheet', 'copy']);
    expect(cancelled.gaps).toEqual([]);
  });
  it('records only the second edit when Esc is followed by fast typing elsewhere', () => {
    const typed = (value: string) => ({ ...editor, node: { ...editor.node, AXValue: value } });
    const move4 = { ...move, node: { ...move.node, AXValue: 'E4' } };
    for (const value of ['90', '85']) {
      const second = [typed(value), grid, move4, stop];
      const steps = [{ ...cell, address: 'E3', value }];
      for (const [first, ...rest] of [[grid, move], [live], [move, grid], [move, { ...tick, focus: grid.node }]]) {
        expect(replay([...typing, { ...first, esc: true }, ...rest, ...second]).reply).toMatchObject({ steps, gaps: [] });
        expect(replay([...typing, first, ...rest, ...second]).reply).toMatchObject({ steps: [cell, ...steps], gaps: [] });
      }
    }
    expect(replay([...typing, { ...grid, esc: true }, typed('90'), grid, move, stop]).reply)
      .toMatchObject({ steps: [{ ...cell, value: '90' }], gaps: [] });
    // The reopened cell may already show its new text. That is not the cancelled edit landing.
    expect(replay([...typing, { ...grid, esc: true }, { ...typed('9'), cells: { E2: '9' } }, typed('90'), grid, move, stop]).reply)
      .toMatchObject({ steps: [], gaps: ['value-in-doubt'] });
    // The grid never had focus between the two, so E3 has no trusted earlier value.
    expect(replay([...typing, { ...move, esc: true }, typed('90'), grid, move4, stop]).reply)
      .toMatchObject({ steps: [], gaps: ['value-in-doubt'] });
  });
  it('switches sheets after Esc without an edit or a gap', () => {
    for (const rest of [[click, button, next], [arrow, next], [{ ...tick, liveBox: 'E3' }, next], [next]]) {
      expect(replay([...typing, { ...grid, esc: true }, ...rest, stop]).reply).toMatchObject({ steps: [sheet], gaps: [] });
    }
  });
  it.each(['AXCellForColumnAndRow', 'AXSelected', 'AXValue'])('notes a gap if the cell cannot prove the edit (%s)', cellFailure => {
    for (const esc of [true, false]) {
      for (const [first, ...rest] of [[grid, arrow], [live], [move, grid], [grid, check], [grid, back]]) {
        const result = replay([{ ...initial, cellFailure }, editor, { ...first, esc }, ...rest, stop]);
        expect(result.reply).toMatchObject({ reason: 'done', steps: [], gaps: ['value-in-doubt'] });
        expect(result.lines.join(' ')).toContain('excel-demo cell');
      }
    }
  });
  it('notes a gap if only the reading after the edit fails', () => {
    for (const esc of [true, false]) {
      const result = replay([...typing, { ...grid, esc, cellFailure: 'AXValue' }, move, stop]);
      expect(result.reply).toMatchObject({ steps: [], gaps: ['value-in-doubt'] });
      expect(result.lines.join(' ')).not.toMatch(/E2|E3|80|85/);
    }
  });
  it('fills an empty cell but never takes two blank readings for Esc', () => {
    const empty = { ...initial, cells: { E2: '' } };
    expect(replay([empty, editor, grid, move, stop]).reply).toMatchObject(clean);
    expect(replay([empty, editor, { ...grid, esc: true }, move, stop]).reply)
      .toMatchObject({ steps: [], gaps: ['value-in-doubt'] });
  });
  it('records a changed cell even if Return leaves the selection in place', () => {
    const kept = { ...grid, cells: { E2: '85' } };
    for (const [after, steps] of [[[check], [cell]], [[back], [cell]], [[next], [cell, sheet]], [[], [cell]]] as const) {
      expect(replay([...typing, kept, ...after, stop]).reply).toMatchObject({ steps, gaps: [] });
    }
  });
  // With esc the fixture never lands the text, so cells alone says what E2 shows afterwards.
  it('records the typed text only if the cell then shows it', () => {
    const shown = (value: string, E2: string, [first, ...rest]: readonly object[]) => replay([
      initial, { ...editor, node: { ...editor.node, AXValue: value } }, { ...first, esc: true, cells: { E2 } }, ...rest, stop,
    ]);
    const orders = [[grid, move], [live], [move, grid], [grid, { ...check, liveBox: 'E3' }, move]];
    for (const order of orders) {
      const refreshed = shown('85', '81', order);
      expect(refreshed.reply).toMatchObject({ steps: [], gaps: ['value-in-doubt'] });
      expect(refreshed.lines.join(' ')).toContain('reason=changed');
      expect(refreshed.lines.join(' ')).not.toMatch(/E2|E3|80|81|85/);
      expect(shown('85', '80', order).reply).toMatchObject({ steps: [], gaps: [] });
      expect(shown('85', '85', order).reply).toMatchObject(clean);
      expect(shown('8$5', '85', order).reply).toMatchObject({ steps: [], gaps: ['value-in-doubt'] });
    }
    for (const [value, E2] of [['85', '85.00'], ['85', '¥ 85.00'], ['1234.5', '$1,234.50'], ['-3', '-3.0'],
      ['.5', '0.50'], ['abc', 'abc'], ['8$5', '8$5'], ['$1,2', '$1,2']]) {
      expect(shown(value, E2, orders[0]).reply).toMatchObject({ steps: [{ ...cell, value }], gaps: [] });
    }
    for (const [value, E2] of [['85', '85%'], ['85', '850'], ['85', ''], ['85', '#REF!'], ['abc', 'ABC'], ['=40+45', '85'], ['80.46', '80.5'], ['80.4', '80'],
      ['85', '8$5'], ['85', '8 5'], ['8 5', '85'], ['12', '1,2'], ['1,2', '12'], ['1234', '12,34'], ['85', '85$'], ['$85', '€85'],
      ['85', '--85'], ['85\n', '85'], ['12345678901234567', '12345678901234568']]) {
      expect(shown(value, E2, orders[0]).reply).toMatchObject({ steps: [], gaps: ['value-in-doubt'] });
    }
    for (const value of ['81', '80.6', '80.0', 'abc', '=1']) {
      expect(shown(value, '80', orders[0]).reply).toMatchObject({ steps: [], gaps: [] });
    }
  });
  it('compares against the value the cell held when typing began', () => {
    const pasted = { ...check, cells: { E2: '90' } };
    for (const refresh of [pasted, { ...grid, cells: { E2: '90' } }]) {
      expect(replay([initial, refresh, editor, { ...grid, esc: true }, move, stop]).reply).toMatchObject({ steps: [], gaps: [] });
      expect(replay([{ ...initial, cellFailure: 'AXValue' }, { ...refresh, cellFailure: '' }, editor, grid, move, stop]).reply)
        .toMatchObject(clean);
    }
    // Changed since the last look, or already showing the unfinished input.
    for (const E2 of ['90', '85']) {
      expect(replay([initial, { ...editor, cells: { E2 } }, { ...grid, esc: true, cells: { E2: '80' } }, move, stop]).reply)
        .toMatchObject({ steps: [], gaps: ['value-in-doubt'] });
    }
  });
  it('re-reads the edited cell when focus moves to another cell editor before Name Box notifies', () => {
    const editorOnNext = { ...check, liveBox: 'E3', focus: editor.node };
    expect(replay([...typing, grid, editorOnNext, move, stop]).reply).toMatchObject(clean);
    expect(replay([...typing, grid, editorOnNext, stop]).reply).toMatchObject({ steps: [], gaps: ['late-commit'] });
    expect(replay([...typing, grid, { ...editorOnNext, esc: true }, move, stop]).reply).toMatchObject({ steps: [], gaps: [] });
    expect(replay([...typing, grid, { ...editorOnNext, esc: true }, stop]).reply).toMatchObject({ steps: [], gaps: [] });
    expect(replay([...typing, grid, { ...editor, liveBox: 'E3' }, stop]).reply)
      .toMatchObject({ steps: [], gaps: ['unfinished-entry', 'unknown-address'] });
    expect(replay([...typing, grid, { ...editor, liveBox: 'E3', esc: true }, stop]).reply)
      .toMatchObject({ steps: [], gaps: ['unknown-address'] });
    expect(replay([...typing, { ...move, esc: true }, back, { ...editor, cells: { E2: '85' } }, grid, move, stop]).reply)
      .toMatchObject({ steps: [], gaps: ['value-in-doubt'] });
  });
  it('uses exact decimal rounding tolerances so half-ULP boundaries stay value-in-doubt', () => {
    const rounded = (before: string, value: string, after = before) => replay([
      { ...initial, cells: { E2: before } },
      { ...editor, node: { ...editor.node, AXValue: value } },
      { ...grid, esc: true, cells: { E2: after } },
      move,
      stop,
    ]);
    for (const [before, value] of [
      ['1.2', '1.15'], ['1.2', '1.25'], ['-1.2', '-1.15'], ['-1.2', '-1.25'],
      ['0.3', '0.25'], ['0.3', '0.35'], ['10.1', '10.15'], ['1.15', '1.155'],
      ['$1.2', '1.15'], ['999999999999.2', '999999999999.15'],
    ]) {
      expect(rounded(before, value).reply).toMatchObject({ steps: [], gaps: ['value-in-doubt'] });
    }
    for (const [before, value] of [
      ['1.2', '1.14'], ['1.2', '1.26'], ['1.2', '1.1499999999999'], ['1.2', '1.2500000000001'],
      ['1.2', '1.20'], ['0.50', '.5'],
    ]) {
      expect(rounded(before, value).reply).toMatchObject({ steps: [], gaps: [] });
    }
  });

  const requests: string[] = [];
  async function synthesize(events: readonly unknown[], gaps: string[], steps: unknown[]) {
    const windowId = randomUUID();
    const session = { conversationId: randomUUID() };
    let reply: unknown;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      requests.push(path);
      const args = JSON.parse(String(init.body));
      switch (path) {
        case '/v1/passive/accessibility': return Response.json({ trusted: true });
        case '/v1/demo/list': reply = { windows: [{ title: 'Book', fileName: 'report.xlsx', windowId }] }; break;
        case '/v1/demo/start':
          reply = { state: 'recording', reason: '', steps: [], gaps: [], recordingId: args.recordingId };
          break;
        case '/v1/demo/stop':
          reply = replay([{ ...initial, recordingId: args.recordingId }, ...events, { ...stop, recordingId: args.recordingId }]).reply;
          break;
        case '/v1/demo/result': return Response.json(reply);
        default: throw new Error(path);
      }
      return Response.json({ ticket: randomUUID() });
    });
    await routes.desktopList({}, session);
    const { recordingId } = await routes.desktopStart({}, { ...session, windowId }) as DesktopSnapshot;
    const key = { ...session, recordingId };
    expect(await routes.desktopFinish({}, key)).toMatchObject({ reason: 'done', steps, gaps });
    const input = { ...key, language: 'en' };
    const { draft } = await routes.desktopSynthesize({}, input) as { draft: DemoDraft };
    return { draft, input, session };
  }

  it.each([
    ['missed switch', [missed], 'unknown-sheet'],
    ['unknown destination', [{ ...next, tabs: [] }], 'unknown-sheet'],
    ['unproven edit', [editor, move], 'unfinished-entry'],
    ['cell without a reading', [editor, { ...grid, esc: true, cellFailure: 'AXCellForColumnAndRow' }, arrow], 'value-in-doubt'],
    ['cell refreshed after Esc', [editor, { ...grid, esc: true, cells: { E2: '81' } }, arrow], 'value-in-doubt'],
    ['refreshed cell resembling the input', [{ ...editor, node: { ...editor.node, AXValue: '8$5' } },
      { ...grid, esc: true, cells: { E2: '85' } }, arrow], 'value-in-doubt'],
    ['unreadable value', [{ ...editor, node: { ...editor.node, failure: 'AXValue' } }], 'value-in-doubt'],
  ] as const)('blocks trial and enabling after %s', async (_, events, reason) => {
    const { draft, input, session } = await synthesize([...events, ...save], [reason], [copy]);
    expect(draft.hasGaps).toBe(true);
    const { draftId } = await routes.desktopSave({}, { ...input, draft }) as { draftId: string };
    const before = requests.length;
    const trial = await routes.desktopReplayTrial({}, { ...session, draftId, values: [[]], workbook: 'report.xlsx' });
    expect(trial).toMatchObject({ passed: false, error: 'DEMO_NOT_READY' });
    expect(requests.slice(before)).not.toContain('/v1/demo/open');
    const confirm = await confirmSkillDraft(draftId);
    expect(confirm).toEqual({ success: false, error: 'DEMO_RECORDING_GAPS' });
    if (process.env.NEO_AX_FIXTURE_TRACE) console.log(JSON.stringify({ reason, trial, requests: requests.slice(before), confirm }));
  });
});
