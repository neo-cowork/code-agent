import { expect, it } from 'vitest';
import { sidebarEn, sidebarZh } from '../../../src/renderer/i18n/sidebar';
import { cronSessionTitlePrefixes } from '../../../src/shared/cronSessionTitle';

it('uses the shared heartbeat prefix in both sidebar languages', () => {
  expect(sidebarZh.sidebar.heartbeatSessionPrefix).toBe(cronSessionTitlePrefixes.zh.heartbeat);
  expect(sidebarEn.sidebar.heartbeatSessionPrefix).toBe(cronSessionTitlePrefixes.en.heartbeat);
});

function checkSpaceCopy(value: unknown): void {
  if (typeof value === 'string') {
    expect(value.replace(/项目文件夹|\bproject folders?\b/gi, '')).not.toMatch(/项目|project/i);
  } else if (value && typeof value === 'object') {
    Object.values(value).forEach(checkSpaceCopy);
  }
}

it.each([['zh', sidebarZh], ['en', sidebarEn]] as const)(
  'calls the sidebar entity a space in %s',
  (_, messages) => checkSpaceCopy(messages.sidebarProject),
);
