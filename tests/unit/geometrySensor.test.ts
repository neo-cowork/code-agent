// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_CRITICAL_CONTROLS } from '../../tests/e2e/fixtures/axeTest';
import {
  classifyRegion,
  DEFAULT_WINDOW_VIEWPORT,
  MIN_WINDOW_VIEWPORT,
} from '../../tests/e2e/fixtures/geometrySensor';
import { caselistSensorOptions, sidebarSensorOptions } from '../../tests/e2e/fixtures/geometryScenarios';

afterEach(() => {
  document.body.innerHTML = '';
});

function controlById(id: string) {
  const control = DEFAULT_CRITICAL_CONTROLS.find((item) => item.id === id);
  expect(control, `Missing critical control ${id}`).toBeDefined();
  return control!;
}

describe('geometry sensor region attribution', () => {
  it('prefers explicit landmarks and falls back to stable test-id regions', () => {
    expect(classifyRegion('sidebar-session-scroll', null)).toBe('sidebar');
    expect(classifyRegion('chat-input', null)).toBe('composer');
    expect(classifyRegion('conversation-turn', null)).toBe('conversation');
    expect(classifyRegion('anything', 'sidebar')).toBe('sidebar');
    expect(classifyRegion('other', null)).toBe('other');
  });
});

describe('geometry sensor scenario options', () => {
  it('pins the sticky-header probe to the eval case list table', () => {
    expect(caselistSensorOptions.stickyHeaders).toEqual([
      { header: '[data-testid="eval-case-list-tab"] thead.sticky', rowSelector: '[data-testid^="eval-case-row-"]' },
    ]);
  });

  it('pins the gutter probe to a content-box right-edge comparison, not z-index cover', () => {
    expect(sidebarSensorOptions.rightEdgeAlignments?.[0]).toMatchObject({
      subject: '[data-testid="sidebar-session-scroll"]',
      siblings: ['[data-testid="sidebar-capability-zone"]'],
      maxOverhangPx: 1,
    });
    expect(sidebarSensorOptions.scrollContainers?.[0]?.selector).toBe('[data-testid="sidebar-session-scroll"]');
  });
});

describe('default critical control geometry guard', () => {
  it('registers all four required critical control classes and independent branches in axeTest defaults', () => {
    const ids = DEFAULT_CRITICAL_CONTROLS.map((control) => control.id);
    expect(ids).toEqual([
      'schedule-confirm-toggle',
      'schedule-confirm-cancel',
      'schedule-confirm-submit',
      'permission-card-actions',
      'permission-demo-send-actions',
      'sensitive-step-handback-actions',
      'chat-composer-input',
      'member-composer-send',
      'chat-composer-submit-or-stop',
      'dictation-recording-actions',
    ]);
    expect(controlById('permission-card-actions').minCount).toBe(2);
    for (const control of DEFAULT_CRITICAL_CONTROLS) {
      expect(control.selector.trim().length).toBeGreaterThan(0);
    }
  });

  it('matches composer core actions across send, stop, interrupting, live-voice, and dictation states', () => {
    const submitOrStop = controlById('chat-composer-submit-or-stop');
    const dictation = controlById('dictation-recording-actions');
    const inputCtrl = controlById('chat-composer-input');

    const coreVariants = [
      '<button type="submit" aria-label="发送"></button>',
      '<button type="button" data-testid="composer-stop-button"></button>',
      '<button type="button" data-testid="composer-stop-stopping"></button>',
      '<button type="button" disabled aria-label="正在接入"></button>',
      '<div data-testid="continue-run-control"><button type="button" data-testid="continue-run-button"></button></div>',
      '<button type="button" data-testid="live-voice-button"></button>',
      '<button type="button" data-testid="live-voice-button-unconfigured"></button>',
    ];

    for (const markup of coreVariants) {
      document.body.innerHTML = `
        <div class="composer-elevated">
          <div data-testid="chat-composer-textarea"></div>
          <div data-testid="composer-core-actions" class="contents">${markup}</div>
        </div>
      `;
      expect(document.querySelectorAll(inputCtrl.selector)).toHaveLength(1);
      expect(
        document.querySelectorAll(submitOrStop.selector).length,
        `Expected composer core control to match: ${markup}`,
      ).toBeGreaterThanOrEqual(1);
    }

    // Dictation active state unmounts composer-core-actions and mounts dictation-recording-bar (2 buttons)
    document.body.innerHTML = `
      <div class="composer-elevated">
        <div data-testid="chat-composer-textarea"></div>
        <div data-testid="dictation-recording-bar">
          <button type="button" aria-label="停止录音"></button>
          <button type="button" aria-label="发送录音"></button>
        </div>
      </div>
    `;
    expect(document.querySelectorAll(inputCtrl.selector)).toHaveLength(1);
    expect(document.querySelectorAll(submitOrStop.whenContainerPresent!)).toHaveLength(0);
    expect(document.querySelectorAll(dictation.selector)).toHaveLength(2);

    // Member sub-view hides main ChatInput (display:none) and renders MemberInputBar (.composer-elevated)
    const memberSend = controlById('member-composer-send');
    document.body.innerHTML = `
      <div style="display: none">
        <div class="composer-elevated">
          <div data-testid="chat-composer-textarea"></div>
        </div>
      </div>
      <div class="composer-elevated">
        <textarea data-testid="member-input"></textarea>
        <button type="button" data-testid="member-input-send"></button>
      </div>
    `;
    const renderedInputs = Array.from(document.querySelectorAll(inputCtrl.selector)).filter((el) => {
      let cur: Element | null = el;
      while (cur) {
        if (getComputedStyle(cur).display === 'none') return false;
        cur = cur.parentElement;
      }
      return true;
    });
    expect(renderedInputs).toHaveLength(1);
    expect(renderedInputs[0]?.getAttribute('data-testid')).toBe('member-input');
    expect(document.querySelectorAll(memberSend.selector)).toHaveLength(1);
  });

  it('matches standard permission-card, demo-send, and sensitive-step-handback-card approval branches', () => {
    const stdPerm = controlById('permission-card-actions');
    const demoSend = controlById('permission-demo-send-actions');
    const handback = controlById('sensitive-step-handback-actions');

    document.body.innerHTML = `
      <div data-testid="permission-card">
        <div data-testid="permission-card-details-scroll"></div>
        <div><button>不允许</button><button>允许</button></div>
      </div>
    `;
    expect(document.querySelectorAll(stdPerm.selector)).toHaveLength(2);

    document.body.innerHTML = `
      <section data-testid="demo-send">
        <div><button>允许发送</button><button>拒绝</button></div>
      </section>
    `;
    expect(document.querySelectorAll(demoSend.selector)).toHaveLength(2);

    document.body.innerHTML = `
      <div data-testid="sensitive-step-handback-card">
        <div data-testid="sensitive-step-handback-card-pinned-options">
          <div><button>我亲自来</button><button>跳过这步</button></div>
        </div>
      </div>
    `;
    expect(document.querySelectorAll(handback.selector)).toHaveLength(2);

    // Settled handback card unmounts pinned-options so it does not false-positive
    document.body.innerHTML = '<div data-testid="sensitive-step-handback-card"><div>已完成</div></div>';
    expect(document.querySelectorAll(handback.whenContainerPresent!)).toHaveLength(0);
  });

  it('matches ScheduleConfirmCard toggle and separate required cancel/submit buttons', () => {
    const toggle = controlById('schedule-confirm-toggle');
    const cancel = controlById('schedule-confirm-cancel');
    const submit = controlById('schedule-confirm-submit');

    document.body.innerHTML = `
      <div data-schedule-confirm>
        <div data-schedule-confirm-body>
          <button type="button" role="switch" aria-checked="false"></button>
        </div>
        <div>
          <button type="button" data-schedule-confirm-cancel>取消</button>
          <button type="button" data-schedule-confirm-submit>确认创建</button>
        </div>
      </div>
    `;
    expect(document.querySelectorAll(toggle.selector)).toHaveLength(1);
    expect(document.querySelectorAll(cancel.selector)).toHaveLength(1);
    expect(document.querySelectorAll(submit.selector)).toHaveLength(1);
    expect(cancel.requiredWhenContainerPresent).toBe(true);
    expect(submit.requiredWhenContainerPresent).toBe(true);
  });

  it('matches src-tauri/tauri.conf.json default and minimum window bounds (1200x800 / 960x640)', () => {
    const conf = JSON.parse(readFileSync(resolve('src-tauri/tauri.conf.json'), 'utf8')) as {
      app: { windows: Array<{ label: string; width: number; height: number; minWidth: number; minHeight: number }> };
    };
    const main = conf.app.windows.find((w) => w.label === 'main');
    expect(main).toBeDefined();
    expect(DEFAULT_WINDOW_VIEWPORT).toEqual({ width: main?.width, height: main?.height });
    expect(MIN_WINDOW_VIEWPORT).toEqual({ width: main?.minWidth, height: main?.minHeight });
    expect(MIN_WINDOW_VIEWPORT).toEqual({ width: 960, height: 640 });
  });
});
