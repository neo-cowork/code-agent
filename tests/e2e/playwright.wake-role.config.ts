import { defineConfig } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import base from './playwright.e2e.config';

const data = mkdtempSync(join(tmpdir(), 'wake-role-'));
const role = join(data, 'roles', '溯真');
mkdirSync(role, { recursive: true });
writeFileSync(join(data, 'config.json'), JSON.stringify({ roleAssets: { proactivity: { defaultLevel: 'daily' } } }));
const report = join(data, '三周询价.md');
writeFileSync(report, '连续三周的研究报告都要求另外跟进供应商报价、核对交货承诺。');
writeFileSync(join(role, 'history.md'), [14, 7, 0].map((days) =>
  `- ${new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)} | [三周询价](${report}) | 调研完成，另需跟进供应商报价与交期\n`,
).join(''));

const server = base.webServer;
if (!server || Array.isArray(server)) throw new Error('Expected one E2E web server');
export default defineConfig({
  ...base,
  testMatch: ['**/roles-tab-wake-proposal.spec.ts', '**/roles-tab-*.spec.ts', '**/role-wake-confirmation.flow.ts'],
  grep: /@role-wake\b/,
  use: { ...base.use, launchOptions: { executablePath: process.env.CHROMIUM_PATH }, video: 'off' },
  webServer: {
    ...server,
    timeout: 300000,
    env: {
      ...server.env, LONGCAT_API_KEY: 'local-fixture', CODE_AGENT_DATA_DIR: data, CODE_AGENT_E2E_LOCAL_AGENT_MODEL: '1', CODE_AGENT_E2E_WAKE_ROLE: '1',
    },
  },
});
