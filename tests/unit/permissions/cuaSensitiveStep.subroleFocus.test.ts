import { beforeEach, describe, expect, it } from 'vitest';
import {
  isCuaSecureElement,
  narrateCuaToolCall,
  readCuaClickTargets,
  readCuaFocusedElement,
  readCuaWindowSecureField,
  recordCuaResult,
  resetCuaNarrationCacheForTest,
} from '../../../src/host/mcp/cuaNarration';
import { classifyCuaSensitiveStep } from '../../../src/host/permissions/cuaSensitiveStep';

const PID = 8842;
const WIN = 91;

describe('cua-driver 0.92.2 native subrole, focused, and Windows UIA signals', () => {
  beforeEach(() => {
    resetCuaNarrationCacheForTest();
  });

  it('detects unlabelled SecurityAgent keychain password field via structured subrole=AXSecureTextField', () => {
    // Eliminates the 0.14.2 SecurityAgent blind spot (sensitive-step-handback.md §8)
    const markdown = [
      `window_id=${WIN} pid=${PID} snapshot_id=s00000010 elements=4`,
      '',
      '- [0] AXWindow [id="_NS:82" actions=["raise"]]',
      '  - AXStaticText = "Password:"',
      '  - [1] AXTextField [id="_NS:105" actions=["confirm"]]',
      '  - [3] AXButton "Allow" [id="_NS:8" actions=["press"]]',
    ].join('\n');

    recordCuaResult(
      'get_window_state',
      { pid: PID, window_id: WIN },
      markdown,
      {
        pid: PID,
        window_id: WIN,
        tree_escaping: 1,
        tree_markdown: markdown,
        elements: [
          { element_index: 0, role: 'AXWindow', automation_id: '_NS:82' },
          {
            element_index: 1,
            role: 'AXTextField',
            subrole: 'AXSecureTextField',
            focused: true,
            automation_id: '_NS:105',
          },
          { element_index: 3, role: 'AXButton', label: 'Allow', automation_id: '_NS:8' },
        ],
      },
    );

    expect(readCuaWindowSecureField({ pid: PID, window_id: WIN })).toEqual({ secure: true });
    expect(readCuaFocusedElement({ pid: PID, window_id: WIN })).toEqual({
      role: 'AXTextField',
      subrole: 'AXSecureTextField',
      focused: true,
    });
    expect(isCuaSecureElement(readCuaClickTargets({ pid: PID, window_id: WIN, element_index: 1 })?.target)).toBe(true);

    // Explicit element_index input, click, bare hotkey paste, and printable press_key all hand back
    expect(
      classifyCuaSensitiveStep('mcp__cua-driver__type_text', {
        pid: PID,
        window_id: WIN,
        element_index: 1,
        text: 'secret-keychain-pass',
      }),
    ).toEqual({ kind: 'password' });

    expect(
      classifyCuaSensitiveStep('mcp__cua-driver__hotkey', {
        pid: PID,
        window_id: WIN,
        keys: ['cmd', 'v'],
      }),
    ).toEqual({ kind: 'password' });

    expect(
      classifyCuaSensitiveStep('mcp__cua-driver__press_key', {
        pid: PID,
        window_id: WIN,
        key: 'a',
      }),
    ).toEqual({ kind: 'password' });

    expect(
      classifyCuaSensitiveStep('mcp__cua-driver__click', {
        pid: PID,
        window_id: WIN,
        element_index: 1,
      }),
    ).toEqual({ kind: 'password' });

    // Non-paste navigation keys still remain on the normal app-grant chain
    expect(
      classifyCuaSensitiveStep('mcp__cua-driver__press_key', {
        pid: PID,
        window_id: WIN,
        key: 'Return',
      }),
    ).toBeNull();
  });

  it('parses markdown subrole=AXSecureTextField and focused attributes on indexed and unindexed rows', () => {
    const markdown = [
      `window_id=${WIN} pid=${PID} elements=2`,
      '',
      '- [0] AXWindow "Unlock Vault"',
      '  - [1] AXTextField [id="_NS:105" subrole="AXSecureTextField" focused=true actions=["confirm"]]',
    ].join('\n');

    recordCuaResult('get_window_state', { pid: PID, window_id: WIN }, markdown);
    expect(readCuaWindowSecureField({ pid: PID, window_id: WIN })).toEqual({ secure: true });
    expect(readCuaFocusedElement({ pid: PID, window_id: WIN })).toEqual({
      role: 'AXTextField',
      subrole: 'AXSecureTextField',
      focused: true,
    });
    expect(
      classifyCuaSensitiveStep('mcp__cua-driver__type_text', {
        pid: PID,
        window_id: WIN,
        element_index: 1,
        text: 'vault-secret',
      }),
    ).toEqual({ kind: 'password' });

    // Unindexed row with subrole=AXSecureTextField also triggers window-level secure signal
    resetCuaNarrationCacheForTest();
    recordCuaResult(
      'get_window_state',
      { pid: PID, window_id: WIN },
      '- [0] AXWindow "Vault"\n  - AXTextField [subrole=AXSecureTextField]',
    );
    expect(readCuaWindowSecureField({ pid: PID, window_id: WIN })).toEqual({ secure: true });
  });

  it('parses 0.92.2 tree_escaping: 1 descriptions and escaped titles cleanly without mistaking value for label', () => {
    const markdown = [
      `window_id=${WIN} pid=${PID} snapshot_id=s00000011 elements=3`,
      '',
      '- [1] AXTextField = "••••••••" (description "密码") [id="pwd" actions=["confirm"]]',
      '- [2] AXButton "Say \\"Pay\\"" (description "Two\\nlines") [id="pay_btn" actions=["press"]]',
      '- [3] AXTextField "Search" [id="password_query_box" help="focused" actions=["confirm"]]',
    ].join('\n');

    recordCuaResult('get_window_state', { pid: PID, window_id: WIN }, markdown);

    expect(narrateCuaToolCall('mcp__cua-driver__click', { pid: PID, window_id: WIN, element_index: 1 }).shortDescription)
      .toBe('点击 「密码」');
    expect(narrateCuaToolCall('mcp__cua-driver__click', { pid: PID, window_id: WIN, element_index: 2 }).shortDescription)
      .toBe('点击 「Say "Pay"」');

    // Quoted id="password_query_box" and help="focused" must NOT spoof password or focused flags
    expect(readCuaWindowSecureField({ pid: PID, window_id: WIN })).toEqual({ secure: false });
    expect(readCuaFocusedElement({ pid: PID, window_id: WIN })).toBeNull();

    // Labelled password field and Pay button still hand back accurately
    expect(
      classifyCuaSensitiveStep('mcp__cua-driver__type_text', {
        pid: PID,
        window_id: WIN,
        element_index: 1,
        text: 'pw',
      }),
    ).toEqual({ kind: 'password', elementLabel: '密码' });
    expect(
      classifyCuaSensitiveStep('mcp__cua-driver__click', {
        pid: PID,
        window_id: WIN,
        element_index: 2,
      }),
    ).toEqual({ kind: 'payment', elementLabel: 'Say "Pay"' });
  });

  it('uses focused signal for accurate attribution (focused 2FA box vs unfocused password box) without weakening window password fence', () => {
    const markdown = [
      `window_id=${WIN} pid=${PID} elements=3`,
      '',
      '- [1] AXTextField "Username" [focused=false]',
      '- [2] AXTextField "Password" [subrole=AXSecureTextField focused=false]',
      '- [3] AXTextField "验证码" [focused=true]',
    ].join('\n');

    recordCuaResult('get_window_state', { pid: PID, window_id: WIN }, markdown);

    // Implicit-target paste accurately attributes to the focused 验证码 field
    expect(
      classifyCuaSensitiveStep('mcp__cua-driver__hotkey', {
        pid: PID,
        window_id: WIN,
        keys: ['cmd', 'v'],
      }),
    ).toEqual({ kind: 'verification_code', elementLabel: '验证码' });

    // Even if a non-sensitive field is marked focused=true in a snapshot containing a secure field,
    // window-level secure field protection is NEVER weakened (guards against focus-change race)
    resetCuaNarrationCacheForTest();
    recordCuaResult(
      'get_window_state',
      { pid: PID, window_id: WIN },
      [
        '- [1] AXTextField "Username" [focused=true]',
        '- [2] AXTextField "Password" [subrole=AXSecureTextField focused=false]',
      ].join('\n'),
    );
    expect(
      classifyCuaSensitiveStep('mcp__cua-driver__hotkey', {
        pid: PID,
        window_id: WIN,
        keys: ['cmd', 'v'],
      }),
    ).toEqual({ kind: 'password', elementLabel: 'Password' });
  });

  it('detects Windows UIA password controls via [password] markdown flag and structured is_password=true', () => {
    const markdown = [
      `window_id=${WIN} pid=${PID} elements=2`,
      '',
      '- [1] Edit "Username" [id="user" actions=["set_value"]]',
      '- [2] Edit [id="pwd" password focused=true actions=["set_value"]]',
    ].join('\n');

    recordCuaResult('get_window_state', { pid: PID, window_id: WIN }, markdown);
    expect(readCuaWindowSecureField({ pid: PID, window_id: WIN })).toEqual({ secure: true });
    expect(
      classifyCuaSensitiveStep('mcp__cua-driver__type_text', {
        pid: PID,
        window_id: WIN,
        element_index: 2,
        text: 'win-secret',
      }),
    ).toEqual({ kind: 'password' });

    // Structured-only (tree_format: "elements" with no markdown rows) also works
    resetCuaNarrationCacheForTest();
    recordCuaResult(
      'get_window_state',
      { pid: PID, window_id: WIN },
      '',
      {
        pid: PID,
        window_id: WIN,
        elements: [
          { element_index: 1, role: 'Edit', label: 'Account' },
          { element_index: 2, role: 'Edit', is_password: true, focused: true },
        ],
      },
    );
    expect(readCuaWindowSecureField({ pid: PID, window_id: WIN })).toEqual({ secure: true });
    expect(
      classifyCuaSensitiveStep('mcp__cua-driver__hotkey', {
        pid: PID,
        window_id: WIN,
        keys: ['ctrl', 'v'],
      }),
    ).toEqual({ kind: 'password' });
  });
});
