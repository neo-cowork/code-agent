import { describe, expect, it } from 'vitest';
import { parseBrowserDomSnapshot } from '../../../../src/host/services/infra/browser/domSnapshotParser';
import { guardJevBrowserSnapshot } from '../../../../src/host/services/infra/browser/jevBrowserSnapshotGuard';
import {
  buildTargetLabels,
  prepareJevBrowserSnapshot,
  type JevCapturedSnapshot,
} from '../../../../src/host/services/infra/browser/jevBrowserSnapshotPrep';
import type { BrowserDomSnapshot } from '../../../../src/host/services/infra/browser/types';

function element(
  id: string,
  text: string,
  rect: { x: number; y: number; width: number; height: number },
  extra?: { role?: string; tag?: string; placeholder?: string },
): BrowserDomSnapshot['interactiveElements'][number] {
  return {
    tag: extra?.tag || 'button',
    role: extra?.role || 'button',
    text,
    ariaLabel: text,
    placeholder: extra?.placeholder || null,
    selectorHint: `#${id}`,
    targetRef: {
      refId: id,
      source: 'dom',
      selector: `#${id}`,
      role: extra?.role || 'button',
      name: text,
      textHint: text,
      frameId: 'FRAME',
      documentRevision: 'rev',
      tabId: 'tab',
      snapshotId: 'snap',
      capturedAtMs: 1,
      ttlMs: 60_000,
      confidence: 0.9,
      rect,
    },
    rect,
  };
}

function captured(
  elements: BrowserDomSnapshot['interactiveElements'],
  extras: JevCapturedSnapshot['extras'],
  scrollY = 0,
): JevCapturedSnapshot {
  return {
    snapshot: {
      snapshotId: 'snap',
      tabId: 'tab',
      capturedAtMs: 1,
      url: 'http://127.0.0.1/dense',
      title: 'Dense',
      headings: [{ level: 1, text: 'Shop' }],
      interactiveElements: elements,
    },
    extras,
    viewport: { width: 800, height: 600 },
    scrollY,
  };
}

describe('jevBrowserSnapshotPrep', () => {
  it('selectCandidateWindow 顶 254，超出截断', () => {
    const elements = Array.from({ length: 300 }, (_, index) => element(
      `tref_${index}`,
      `Nav ${index}`,
      { x: 0, y: index * 20, width: 40, height: 16 },
      { role: 'link', tag: 'a' },
    ));
    const extras = elements.map(() => ({ inputType: null, autocomplete: null, accept: null }));
    const prepared = prepareJevBrowserSnapshot(captured(elements, extras), 'open nav');
    expect(prepared.selected).toHaveLength(254);
    expect(prepared.window.truncated).toBe(true);
  });

  it('密码和文件字段丢弃，只留 sensitive_fields_present', () => {
    const page = captured(
      [
        element('tref_ok', 'Submit', { x: 0, y: 10, width: 80, height: 20 }),
        element('tref_pw', 'Password', { x: 0, y: 40, width: 80, height: 20 }, { tag: 'input', role: 'textbox' }),
        element('tref_file', 'Upload', { x: 0, y: 70, width: 80, height: 20 }, { tag: 'input', role: 'button' }),
      ],
      [
        { inputType: null, autocomplete: null, accept: null },
        { inputType: 'password', autocomplete: 'current-password', accept: null },
        { inputType: 'file', autocomplete: null, accept: '.txt' },
      ],
    );
    const prepared = prepareJevBrowserSnapshot(page, 'read the title');
    expect(prepared.sensitiveFieldsPresent).toBe(true);
    expect(prepared.selected.map((candidate) => candidate.refId)).toEqual(['tref_ok']);
    expect(JSON.stringify(prepared.selected)).not.toMatch(/password/i);
  });

  it('密页：折页下 Checkout 因词交叠进窗口，采集可超过 80', () => {
    const elements = [
      ...Array.from({ length: 90 }, (_, index) => element(
        `tref_nav_${index}`,
        'Nav',
        { x: 0, y: index * 8, width: 40, height: 8 },
        { role: 'link', tag: 'a' },
      )),
      element('tref_checkout', 'Checkout now', { x: 0, y: 4000, width: 120, height: 32 }),
    ];
    const extras = elements.map(() => ({ inputType: null, autocomplete: null, accept: null }));
    const page = captured(elements, extras, 0);
    const prepared = prepareJevBrowserSnapshot(page, 'click Checkout now until Paid');
    expect(prepared.collected.length).toBeGreaterThan(80);
    expect(prepared.selected.some((candidate) => candidate.refId === 'tref_checkout')).toBe(true);
    const checkout = prepared.selected.find((candidate) => candidate.refId === 'tref_checkout');
    expect(checkout?.score).toBeGreaterThan(40);
  });

  it('window.collected/truncated/dropped_below 用过滤后口径', () => {
    const elements = [
      element('tref_pw', 'Password', { x: 0, y: 10, width: 80, height: 20 }, { tag: 'input', role: 'textbox' }),
      element('tref_file', 'Upload', { x: 0, y: 40, width: 80, height: 20 }, { tag: 'input', role: 'button' }),
      ...Array.from({ length: 300 }, (_, index) => element(
        `tref_${index}`,
        `Nav ${index}`,
        { x: 0, y: index < 20 ? index * 20 : 4000 + index, width: 40, height: 16 },
        { role: 'link', tag: 'a' },
      )),
    ];
    const extras = [
      { inputType: 'password' as const, autocomplete: 'current-password', accept: null },
      { inputType: 'file' as const, autocomplete: null, accept: '.txt' },
      ...elements.slice(2).map(() => ({ inputType: null, autocomplete: null, accept: null })),
    ];
    const page = captured(elements, extras);
    const prepared = prepareJevBrowserSnapshot(page, 'open nav');
    expect(prepared.window.collected).toBe(prepared.collected.length);
    expect(prepared.window.collected).not.toBe(page.snapshot.interactiveElements.length);
    expect(prepared.window.truncated).toBe(prepared.collected.length > prepared.selected.length);
    const collectedBelow = prepared.collected.filter((candidate) => candidate.zone === 'below').length;
    const selectedBelow = prepared.selected.filter((candidate) => candidate.zone === 'below').length;
    expect(prepared.window.dropped_below).toBe(Math.max(0, collectedBelow - selectedBelow));
  });

  it('parseBrowserDomSnapshot 默认仍 80，可抬到 1024', () => {
    const strings = ['https://x.test/', 'T', 'FRAME', '#document', 'HTML', 'BODY', 'BUTTON', '#text', 'Go'];
    const indexOf = (value: string) => strings.indexOf(value);
    const nodeName = [indexOf('#document'), indexOf('HTML'), indexOf('BODY')];
    const parentIndex = [-1, 0, 1];
    const nodeValue = ['', '', ''].map(() => 0);
    const backendNodeId = [1, 2, 3];
    const attributes: number[][] = [[], [], []];
    const layoutIndex: number[] = [];
    const bounds: number[][] = [];
    for (let n = 0; n < 90; n += 1) {
      const nodeIndex = 3 + n * 2;
      nodeName.push(indexOf('BUTTON'), indexOf('#text'));
      parentIndex.push(2, nodeIndex);
      nodeValue.push(0, indexOf('Go'));
      backendNodeId.push(10 + n, 100 + n);
      attributes.push([], []);
      layoutIndex.push(nodeIndex);
      bounds.push([0, n * 10, 40, 8]);
    }
    const payload = {
      strings,
      documents: [{
        documentURL: indexOf('https://x.test/'),
        title: indexOf('T'),
        frameId: indexOf('FRAME'),
        nodes: { parentIndex, nodeName, nodeValue, backendNodeId, attributes },
        layout: { nodeIndex: layoutIndex, bounds },
      }],
    };
    const capped = parseBrowserDomSnapshot({
      payload,
      snapshotId: 's',
      tabId: 't',
      pageUrl: 'https://x.test/',
      capturedAtMs: 1,
      targetRefTtlMs: 60_000,
    });
    expect(capped.interactiveElements).toHaveLength(80);
    const wide = parseBrowserDomSnapshot({
      payload,
      snapshotId: 's',
      tabId: 't',
      pageUrl: 'https://x.test/',
      capturedAtMs: 1,
      targetRefTtlMs: 60_000,
      maxInteractiveElements: 1024,
    });
    expect(wide.interactiveElements.length).toBeGreaterThan(80);
  });

  it('parseBrowserDomSnapshot resolves <label for>, wrapping <label>, and hasValue without leaking raw values', () => {
    const strings = [
      'https://form.test/register/1', 'Register', 'FRAME',
      '#document', 'HTML', 'BODY', 'LABEL', 'INPUT', 'SELECT', 'OPTION', '#text',
      'for', 'id', 'name', 'type', 'placeholder', 'aria-label', 'value',
      'attendee-name', 'attendeeName', 'text', 'Attendee name', 'Enter name', 'Alex Chen',
      'email-addr', 'Email address', 'email', 'alex.chen@example.test',
      'pref', 'Workshop preference', 'Design Systems', 'design', 'Choose...',
      'aria-override', 'Aria Override', 'Label Ignored',
      'submit-btn', 'submit', 'Next',
      'pref-empty', 'Empty select',
    ];
    const idx = (s: string) => {
      const found = strings.indexOf(s);
      if (found < 0) throw new Error(`missing string: ${s}`);
      return found;
    };
    // Build a document with:
    // 3: <label for="attendee-name">Attendee name</label> (text=4)
    // 5: <input id="attendee-name" name="attendeeName" placeholder="Enter name"> (populated via CDP inputValue="Alex Chen")
    // 6: <label>Email address <input id="email-addr" value="alex.chen@example.test"></label> (text=7, input=8)
    // 9: <label>Workshop preference <select id="pref"><option value="">Choose...</option><option value="design">Design Systems</option></select></label>
    //    (text=10, select=11, opt1=12, opt1Text=13, opt2=14, opt2Text=15)
    // 16: <label for="aria-override">Label Ignored</label> (text=17)
    // 18: <input id="aria-override" aria-label="Aria Override">
    // 19: <input id="submit-btn" type="submit" value="Next">
    // 20: <select id="pref-empty"><option value="">Choose...</option></select> (opt=21, optText=22)
    const nodeName = [
      '#document', 'HTML', 'BODY',
      'LABEL', '#text', 'INPUT',
      'LABEL', '#text', 'INPUT',
      'LABEL', '#text', 'SELECT', 'OPTION', '#text', 'OPTION', '#text',
      'LABEL', '#text', 'INPUT',
      'INPUT',
      'SELECT', 'OPTION', '#text',
    ].map(idx);
    const parentIndex = [
      -1, 0, 1,
      2, 3, 2,
      2, 6, 6,
      2, 9, 9, 11, 12, 11, 14,
      2, 16, 2,
      2,
      2, 20, 21,
    ];
    const nodeValue = new Array(nodeName.length).fill(0);
    nodeValue[4] = idx('Attendee name');
    nodeValue[7] = idx('Email address');
    nodeValue[10] = idx('Workshop preference');
    nodeValue[13] = idx('Choose...');
    nodeValue[15] = idx('Design Systems');
    nodeValue[17] = idx('Label Ignored');
    nodeValue[22] = idx('Choose...');
    const backendNodeId = nodeName.map((_, i) => i + 1);
    const attributes: number[][] = nodeName.map(() => []);
    attributes[3] = [idx('for'), idx('attendee-name')];
    attributes[5] = [idx('id'), idx('attendee-name'), idx('name'), idx('attendeeName'), idx('placeholder'), idx('Enter name')];
    attributes[8] = [idx('id'), idx('email-addr'), idx('type'), idx('email'), idx('value'), idx('alex.chen@example.test')];
    attributes[11] = [idx('id'), idx('pref')];
    attributes[12] = [idx('value'), -1];
    attributes[14] = [idx('value'), idx('design')];
    attributes[16] = [idx('for'), idx('aria-override')];
    attributes[18] = [idx('id'), idx('aria-override'), idx('aria-label'), idx('Aria Override')];
    attributes[19] = [idx('id'), idx('submit-btn'), idx('type'), idx('submit'), idx('value'), idx('Next')];
    attributes[20] = [idx('id'), idx('pref-empty')];
    attributes[21] = [idx('value'), -1];

    const parsed = parseBrowserDomSnapshot({
      payload: {
        strings,
        documents: [{
          documentURL: idx('https://form.test/register/1'),
          title: idx('Register'),
          frameId: idx('FRAME'),
          nodes: {
            parentIndex,
            nodeName,
            nodeValue,
            backendNodeId,
            attributes,
            inputValue: { index: [5], value: [idx('Alex Chen')] },
            optionSelected: { index: [14, 21] },
          },
          layout: {
            nodeIndex: [5, 8, 11, 18, 19, 20],
            bounds: [
              [10, 10, 200, 30],
              [10, 50, 200, 30],
              [10, 90, 200, 30],
              [10, 130, 200, 30],
              [10, 170, 100, 30],
              [10, 210, 200, 30],
            ],
          },
        }],
      },
      snapshotId: 'snap1',
      tabId: 'tab1',
      pageUrl: 'https://form.test/register/1',
      capturedAtMs: 1,
      targetRefTtlMs: 60_000,
    });

    // Accessible naming order: aria-label > button value / <label for> / wrapping <label> > placeholder > selector
    expect(parsed.interactiveElements.map((el) => el.targetRef.name)).toEqual([
      'Attendee name',
      'Email address',
      'Workshop preference',
      'Aria Override',
      'Next',
      'Choose...',
    ]);
    // hasValue: CDP inputValue=true, non-empty text-input attributes.value=true,
    // selected non-empty option=true, empty input=false, submit input=false, empty option selected=false
    expect(parsed.elementExtras.map((extra) => extra.hasValue)).toEqual([
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
    // Raw typed values never leak into parsed snapshot or extras
    const serialized = JSON.stringify(parsed);
    expect(serialized).not.toContain('Alex Chen');
    expect(serialized).not.toContain('alex.chen@example.test');
  });

  it('threads hasValue + live formValues into candidateLabel (populated) and guarded targets.has_value without leaking raw values', () => {
    const attendee = {
      ...element('tref_name', '', { x: 0, y: 10, width: 200, height: 30 }, { tag: 'input', role: '' }),
      role: null,
      ariaLabel: null,
      selectorHint: '#attendee-name',
      targetRef: {
        ...element('tref_name', 'Attendee name', { x: 0, y: 10, width: 200, height: 30 }).targetRef,
        role: null,
        name: 'Attendee name',
      },
    };
    const email = {
      ...element('tref_email', '', { x: 0, y: 50, width: 200, height: 30 }, { tag: 'input', role: '' }),
      role: null,
      ariaLabel: null,
      selectorHint: '#email-addr',
      targetRef: {
        ...element('tref_email', 'Email address', { x: 0, y: 50, width: 200, height: 30 }).targetRef,
        role: null,
        name: 'Email address',
      },
    };
    const nextBtn = element('tref_next', 'Next', { x: 0, y: 90, width: 80, height: 30 });
    const page = captured(
      [attendee, email, nextBtn],
      [
        { inputType: 'text', autocomplete: null, accept: null, hasValue: false, inputName: 'attendeeName', elementId: 'attendee-name' },
        { inputType: 'email', autocomplete: null, accept: null, hasValue: false, elementId: 'email-addr' },
        { inputType: null, autocomplete: null, accept: null, hasValue: false },
      ],
    );
    const prepared = prepareJevBrowserSnapshot(page, 'register Alex Chen', {
      formValues: { attendeeName: 'Alex Chen', 'email-addr': '' },
    });
    const labels = buildTargetLabels(prepared.selected);
    expect(labels.tref_name).toBe('INPUT (populated) Attendee name (in view)');
    expect(labels.tref_email).toBe('INPUT Email address (in view)');
    expect(labels.tref_next).toBe('BUTTON Next (in view)');

    const guarded = guardJevBrowserSnapshot({
      task: 'Complete registration form',
      prepared,
      assertions: [],
      recentSteps: [],
    });
    const targets = guarded.state.targets as Record<string, { has_value: boolean }>;
    expect(targets.tref_name.has_value).toBe(true);
    expect(targets.tref_email.has_value).toBe(false);
    expect(targets.tref_next.has_value).toBe(false);
    expect(guarded.labels.tref_name).toBe('INPUT (populated) Attendee name (in view)');
    expect(JSON.stringify(guarded.state)).not.toContain('Alex Chen');
    expect(JSON.stringify(guarded.labels)).not.toContain('Alex Chen');
  });

  it('does not cross-match flat formValues across duplicate names or id/name collisions', () => {
    const mkInput = (id: string, name: string, selector: string, y: number) => ({
      ...element(id, '', { x: 0, y, width: 200, height: 30 }, { tag: 'input', role: '' }),
      role: null,
      ariaLabel: null,
      selectorHint: selector,
      targetRef: {
        ...element(id, name, { x: 0, y, width: 200, height: 30 }).targetRef,
        role: null,
        name,
      },
    });
    const page = captured(
      [
        mkInput('tref_dup1', 'Primary email', '#email1', 10),
        mkInput('tref_dup2', 'Backup email', '#email2', 50),
        mkInput('tref_cross', 'Field A', '#email', 90),
      ],
      [
        { inputType: 'email', autocomplete: null, accept: null, hasValue: false, inputName: 'email', elementId: 'email1' },
        { inputType: 'email', autocomplete: null, accept: null, hasValue: true, inputName: 'email', elementId: 'email2' },
        { inputType: 'text', autocomplete: null, accept: null, hasValue: false, inputName: 'field_a', elementId: 'email' },
      ],
    );
    const prepared = prepareJevBrowserSnapshot(page, 'fill email', {
      formValues: { email: 'backup@example.test', field_a: '' },
    });
    const byId = Object.fromEntries(prepared.selected.map((c) => [c.refId, c.hasValue]));
    expect(byId.tref_dup1).toBe(false);
    expect(byId.tref_dup2).toBe(true);
    expect(byId.tref_cross).toBe(false);
  });

  it('handles CDP textarea textValue, untouched default-first select, and hidden-input ambiguousFormKey', () => {
    const strings = [
      'https://form.test/step', 'Step', 'FRAME',
      '#document', 'HTML', 'BODY', 'TEXTAREA', 'SELECT', 'OPTION', 'INPUT', '#text',
      'type', 'name', 'value', 'hidden', 'text',
      'Alpha', 'Beta', 'a', 'b', 'dup_field', 'secret note', '0',
    ];
    const idx = (s: string) => {
      const i = strings.indexOf(s);
      if (i < 0) throw new Error(`missing: ${s}`);
      return i;
    };
    // 3: anonymous <textarea> populated via CDP nodes.textValue
    // 4: <select><option value="a">Alpha</option><option value="b">Beta</option></select> (default option 0 selected)
    //    opt0=5 (text=6), opt1=7 (text=8)
    // 9: visible empty <input type="text" name="dup_field">
    // 10: invisible <input type="hidden" name="dup_field" value="0"> (no layout bounds)
    const nodeName = [
      '#document', 'HTML', 'BODY',
      'TEXTAREA',
      'SELECT', 'OPTION', '#text', 'OPTION', '#text',
      'INPUT',
      'INPUT',
    ].map(idx);
    const parentIndex = [-1, 0, 1, 2, 2, 4, 5, 4, 7, 2, 2];
    const nodeValue = new Array(nodeName.length).fill(0);
    nodeValue[6] = idx('Alpha');
    nodeValue[8] = idx('Beta');
    const backendNodeId = nodeName.map((_, i) => i + 1);
    const attributes: number[][] = nodeName.map(() => []);
    attributes[5] = [idx('value'), idx('a')];
    attributes[7] = [idx('value'), idx('b')];
    attributes[9] = [idx('type'), idx('text'), idx('name'), idx('dup_field')];
    attributes[10] = [idx('type'), idx('hidden'), idx('name'), idx('dup_field'), idx('value'), idx('0')];

    const parsed = parseBrowserDomSnapshot({
      payload: {
        strings,
        documents: [{
          documentURL: idx('https://form.test/step'),
          title: idx('Step'),
          frameId: idx('FRAME'),
          nodes: {
            parentIndex,
            nodeName,
            nodeValue,
            backendNodeId,
            attributes,
            textValue: { index: [3], value: [idx('secret note')] },
            optionSelected: { index: [5] },
          },
          layout: {
            nodeIndex: [3, 4, 9],
            bounds: [[10, 10, 200, 60], [10, 80, 200, 30], [10, 120, 200, 30]],
          },
        }],
      },
      snapshotId: 'snap2',
      tabId: 'tab1',
      pageUrl: 'https://form.test/step',
      capturedAtMs: 1,
      targetRefTtlMs: 60_000,
    });

    expect(parsed.elementExtras[0]?.hasValue).toBe(true);
    expect(parsed.elementExtras[1]?.hasValue).toBe(false);
    expect(parsed.elementExtras[2]?.hasValue).toBe(false);
    expect(parsed.elementExtras[2]?.ambiguousFormKey).toBe(true);
    expect(JSON.stringify(parsed)).not.toContain('secret note');

    const prepared = prepareJevBrowserSnapshot(
      {
        snapshot: {
          snapshotId: 'snap2',
          tabId: 'tab1',
          capturedAtMs: 1,
          url: 'https://form.test/step',
          title: 'Step',
          headings: [],
          interactiveElements: parsed.interactiveElements,
        },
        extras: parsed.elementExtras,
        viewport: { width: 800, height: 600 },
        scrollY: 0,
      },
      'fill form',
      { formValues: { dup_field: '0' } },
    );
    const dupCandidate = prepared.selected.find((c) => c.extras.inputName === 'dup_field');
    expect(dupCandidate?.hasValue).toBe(false);
  });

  it('does not let getFormValues mark an untouched select populated', () => {
    const pref = {
      ...element('tref_pref', 'Workshop preference', { x: 0, y: 10, width: 200, height: 30 }, { tag: 'select', role: '' }),
      role: null,
      ariaLabel: null,
      text: '请选择 Design Systems',
      targetRef: {
        ...element('tref_pref', 'Workshop preference', { x: 0, y: 10, width: 200, height: 30 }).targetRef,
        role: null,
        name: 'Workshop preference',
      },
    };
    const chosen = {
      ...element('tref_chosen', 'Track', { x: 0, y: 50, width: 200, height: 30 }, { tag: 'select', role: '' }),
      role: null,
      ariaLabel: null,
      text: 'Alpha Beta',
      targetRef: {
        ...element('tref_chosen', 'Track', { x: 0, y: 50, width: 200, height: 30 }).targetRef,
        role: null,
        name: 'Track',
      },
    };
    const nameInput = {
      ...element('tref_name', 'Attendee name', { x: 0, y: 90, width: 200, height: 30 }, { tag: 'input', role: '' }),
      role: null,
      ariaLabel: null,
      text: '',
      targetRef: {
        ...element('tref_name', 'Attendee name', { x: 0, y: 90, width: 200, height: 30 }).targetRef,
        role: null,
        name: 'Attendee name',
      },
    };
    const page = captured(
      [pref, chosen, nameInput],
      [
        { inputType: null, autocomplete: null, accept: null, hasValue: false, inputName: 'workshop_preference' },
        { inputType: null, autocomplete: null, accept: null, hasValue: true, inputName: 'track' },
        { inputType: 'text', autocomplete: null, accept: null, hasValue: false, inputName: 'attendee_name' },
      ],
    );
    const prepared = prepareJevBrowserSnapshot(page, 'pick a workshop', {
      formValues: {
        workshop_preference: '请选择',
        track: 'Beta',
        attendee_name: 'Alex Chen',
      },
    });
    const byId = Object.fromEntries(prepared.selected.map((candidate) => [candidate.refId, candidate.hasValue]));
    expect(byId.tref_pref).toBe(false);
    expect(byId.tref_chosen).toBe(true);
    expect(byId.tref_name).toBe(true);
    const labels = buildTargetLabels(prepared.selected);
    expect(labels.tref_pref).toBe('SELECT Workshop preference (in view)');
    expect(labels.tref_chosen).toBe('SELECT (populated) Track (in view)');
    expect(labels.tref_name).toBe('INPUT (populated) Attendee name (in view)');

    const explicitValue = prepareJevBrowserSnapshot(page, 'pick a workshop', {
      formValues: { workshop_preference: 'Design Systems' },
    });
    const explicit = explicitValue.selected.find((candidate) => candidate.refId === 'tref_pref');
    expect(explicit?.hasValue).toBe(false);
    expect(buildTargetLabels(explicitValue.selected).tref_pref).not.toContain('(populated)');
  });
});
