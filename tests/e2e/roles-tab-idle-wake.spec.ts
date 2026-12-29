import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ROLE_ASSETS } from '../../src/shared/constants/memory';
import { test, expect } from './fixtures/axeTest';
import { openExpertPanel } from './rolesTabHelpers';

test.setTimeout(60_000);

test('weekly idle wakes appear on the roster and wake panel only for the idle role', async ({ page, baseURL }) => {
  const roleId = '溯真';
  const dataDir = process.env.CODE_AGENT_E2E_DATA_DIR
    || path.join(os.tmpdir(), `code-agent-e2e-data-${new URL(baseURL!).port}`);
  const ledger = path.join(dataDir, ROLE_ASSETS.ROLES_DIR, roleId, ROLE_ASSETS.WAKE_LEDGER_FILENAME);
  await fs.writeFile(ledger, JSON.stringify({
    id: 'e2e-idle-wake', at: Date.now(), trigger: 'cadence', wakeSource: 'schedule',
    workspaceKey: null, decision: 'silent', reason: 'no_action_needed', basisIds: [],
  }) + '\n', { flag: 'wx' });
  try {
    await openExpertPanel(page);
    await page.getByTestId('sidebar-capability-roster').click();
    const roster = page.getByTestId('roster-page');
    const insight = roster.getByTestId('role-idle-wake-insight');
    await expect(insight).toHaveCount(1);
    await expect(insight).toContainText('过去 7 天有 1 次空转唤醒（主要来源：定时唤醒）');
    await expect(insight.getByRole('button', { name: '交给它处理' })).toBeVisible();

    const hub = await openExpertPanel(page);
    await hub.getByTestId(`expert-detail-${roleId}`).click();
    const detail = page.getByTestId(`role-detail-page-${roleId}`);
    await detail.getByTestId('role-detail-tab-records').click();
    await expect(detail.getByTestId('role-idle-wake-insight').getByRole('button', { name: '交给它处理' })).toBeVisible();
  } finally {
    await fs.rm(ledger, { force: true });
  }
});
