import { defineConfig } from '@playwright/test';

// 「新邮件」触发没授权 → 系统设置 → 重试的截图夹具：对着已起好的隔离实例跑，不自带 webServer。
// 用法与环境变量见 tests/e2e/mailTriggerDeniedRetryShots.ts 文件头。
export default defineConfig({
  testDir: '.',
  testMatch: 'mailTriggerDeniedRetryShots.ts',
  reporter: 'list',
  workers: 1,
  timeout: 180_000,
  use: {
    baseURL: process.env.NEO_MAIL_TRIGGER_SHOTS_URL,
    channel: process.env.E2E_BROWSER_CHANNEL,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    trace: 'retain-on-failure',
  },
});
