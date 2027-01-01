import { defineConfig } from '@playwright/test';
import { sharedE2eConfig as base } from './playwright.e2e.config';

// 定时任务确认卡的版式回归：捆绑 Chromium、固定草案，不需要模型或云端服务。
export default defineConfig(base, {
  testMatch: ['**/scheduleConfirmSourceChatShots.ts'],
  outputDir: '../../test-results/schedule-confirm-shots-run',
  retries: 0,
  workers: 1,
  reporter: [['list']],
  use: { headless: true, channel: undefined, video: 'off' },
});
