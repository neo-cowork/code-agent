import { expect, it } from 'vitest';
import { sidebarEn, sidebarZh } from '../../../src/renderer/i18n/sidebar';
import { cronSessionTitlePrefixes } from '../../../src/shared/cronSessionTitle';

it('uses the shared heartbeat prefix in both sidebar languages', () => {
  expect(sidebarZh.sidebar.heartbeatSessionPrefix).toBe(cronSessionTitlePrefixes.zh.heartbeat);
  expect(sidebarEn.sidebar.heartbeatSessionPrefix).toBe(cronSessionTitlePrefixes.en.heartbeat);
});
