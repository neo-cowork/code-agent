// ============================================================================
// E2E: runtime-error-guard — 验证 axeTest.ts 自动挂载的 runtimeErrorSensor 硬门
//
// 验证目标：
//   1. 正常主界面启动与建会话全程 0 pageerror / 0 console.error / 0 /api/** 5xx，
//      且支持写出兼容 review-images-with-codex.mjs --sensor-json 的 JSON 摘要。
//   2. 反向阻断验证（防传感器空转）：在真实页面上注入未捕获 pageerror（同步异常 +
//      未捕获 Promise 拒绝）、console.error 与 /api/** HTTP 500 时，无豁免传感器必须
//      准确捕获并抛 [runtime-error] 阻断；allowExpectedRuntimeErrors 作用域仅在回调内
//      放行并在退出后自动恢复严格 0 报错门。
// ============================================================================

import fs from 'node:fs';
import { allowExpectedRuntimeErrors, expect, test, type Page } from './fixtures/axeTest';
import {
  installRuntimeErrorSensor,
  writeRuntimeErrorSensorReport,
} from './fixtures/runtimeErrorSensor';
import { dismissFirstRunDialogs } from './firstRunDialogs';

test.setTimeout(90_000);

async function openCleanApp(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1200, height: 800 });
  const ssePromise = page.waitForResponse(
    (resp) => resp.url().includes('/api/events'),
    { timeout: 20_000 },
  );
  await page.goto('/');
  await expect(page.locator('.h-screen')).toBeVisible({ timeout: 15_000 });
  await ssePromise;
  await dismissFirstRunDialogs(page);
  for (const name of ['信任并加载', '跳过，稍后在设置里配置', '返回应用']) {
    const btn = page.getByRole('button', { name }).first();
    await btn.waitFor({ state: 'visible', timeout: 2_000 }).catch(() => {});
    if (await btn.isVisible().catch(() => false)) {
      await btn.click();
      await expect(btn).toBeHidden({ timeout: 10_000 });
    }
  }
  const newTask = page.getByTestId('sidebar-new-task');
  await expect(newTask).toBeVisible({ timeout: 15_000 });
  await newTask.click();
  await expect(page.getByTestId('chat-composer-textarea')).toBeVisible({ timeout: 10_000 });
}

test('正常主界面与新建会话零运行期错误，且可写出 --sensor-json 兼容摘要', async ({
  page,
  runtimeErrorSensor,
}, testInfo) => {
  await openCleanApp(page);

  const report = runtimeErrorSensor.assertClean();
  expect(report.totals).toEqual({
    consoleErrors: 0,
    pageErrors: 0,
    failedApiResponses: 0,
    unexpectedTotal: 0,
    suppressedTotal: 0,
  });

  const writtenPath = writeRuntimeErrorSensorReport(
    testInfo.outputPath('runtime-sensor-summary.json'),
    report,
  );
  const parsed = JSON.parse(fs.readFileSync(writtenPath, 'utf8')) as {
    schemaVersion: number;
    consoleErrors: unknown[];
    pageErrors: unknown[];
    failedApiResponses: unknown[];
    totals: { unexpectedTotal: number };
  };
  expect(parsed.schemaVersion).toBe(1);
  expect(parsed.consoleErrors).toEqual([]);
  expect(parsed.pageErrors).toEqual([]);
  expect(parsed.failedApiResponses).toEqual([]);
  expect(parsed.totals.unexpectedTotal).toBe(0);
});

test('负面反例：注入 pageerror / console.error / /api/** 500 必须触发硬门阻断，作用域豁免退出后失效', async ({
  page,
  browser,
  runtimeErrorSensor,
}) => {
  await openCleanApp(page);
  expect(runtimeErrorSensor.collect().totals.unexpectedTotal).toBe(0);

  await page.route('**/api/dev/runtime-error-probe', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'synthetic-api-500' }),
    }),
  );

  // 独立无豁免探针走与 axeTest.ts 完全相同的传感器代码路径，验证真实阻断能力
  const strictProbe = installRuntimeErrorSensor(page, {
    spec: 'tests/e2e/runtime-error-guard.spec.ts',
    testTitle: 'negative-strict-probe',
  });

  try {
    await allowExpectedRuntimeErrors(
      page,
      {
        reason: 'negative control verifying runtimeErrorSensor blocks pageerror, console.error, and /api/** 500',
        pageErrors: [/synthetic-pageerror-boom/, /synthetic-ipc-unhandled-rejection/],
        consoleErrors: [/synthetic-console-error-boom/],
        failedApiResponses: [/\/api\/dev\/runtime-error-probe/],
      },
      async () => {
        await page.evaluate(async () => {
          console.error('synthetic-console-error-boom');
          setTimeout(() => {
            throw new Error('synthetic-pageerror-boom');
          }, 0);
          setTimeout(() => {
            void Promise.reject(new Error('synthetic-ipc-unhandled-rejection'));
          }, 0);
          await fetch('/api/dev/runtime-error-probe');
          await new Promise((resolve) => setTimeout(resolve, 50));
        });
      },
    );
  } finally {
    strictProbe.detach();
  }

  const probeReport = strictProbe.collect();
  expect(
    probeReport.unexpected.pageErrors.some((e) => e.message.includes('synthetic-pageerror-boom')),
    `Expected sync pageerror in strictProbe: ${JSON.stringify(probeReport.unexpected)}`,
  ).toBe(true);
  expect(
    probeReport.unexpected.pageErrors.some((e) => e.message.includes('synthetic-ipc-unhandled-rejection')),
    `Expected unhandled rejection in strictProbe: ${JSON.stringify(probeReport.unexpected)}`,
  ).toBe(true);
  expect(
    probeReport.unexpected.consoleErrors.some((e) => e.text.includes('synthetic-console-error-boom')),
    `Expected console.error in strictProbe: ${JSON.stringify(probeReport.unexpected)}`,
  ).toBe(true);
  expect(
    probeReport.unexpected.failedApiResponses.some((r) => r.pathname === '/api/dev/runtime-error-probe' && r.status === 500),
    `Expected /api/** 500 in strictProbe: ${JSON.stringify(probeReport.unexpected)}`,
  ).toBe(true);
  expect(() => strictProbe.assertClean()).toThrow(/\[runtime-error\]/);

  // 宿主自动传感器在作用域内已全部记账并放行（unexpectedTotal === 0）
  const scopedReport = runtimeErrorSensor.assertClean();
  expect(scopedReport.totals.suppressedTotal).toBeGreaterThanOrEqual(4);
  expect(scopedReport.totals.unexpectedTotal).toBe(0);

  // 多标签页覆盖：同 BrowserContext 新开的 tab 自动接入宿主 runtimeErrorSensor 与豁免注册表
  const extraTab = await page.context().newPage();
  try {
    const beforeSuppressed = runtimeErrorSensor.collect().totals.suppressedTotal;
    await allowExpectedRuntimeErrors(
      extraTab,
      {
        reason: 'multi-tab context auto-attach verification',
        consoleErrors: [/multi-tab-auto-attached-error/],
      },
      async () => {
        await extraTab.evaluate(() => {
          console.error('multi-tab-auto-attached-error');
        });
      },
    );
    const afterTabReport = runtimeErrorSensor.assertClean();
    expect(afterTabReport.totals.suppressedTotal).toBe(beforeSuppressed + 1);
  } finally {
    await extraTab.close();
  }

  // N1：在独立 BrowserContext 页面上直接验证 allowExpectedRuntimeErrors(page, scope, async () => ...) 回调形态
  // 在正常结束与中途抛错后均自动失效（无需手工 dispose），退出回调后再次触发同款错误必须直接报红
  const isolatedContext = await browser.newContext();
  const isolatedPage = await isolatedContext.newPage();
  const isolatedSensor = installRuntimeErrorSensor(isolatedPage, {
    spec: 'tests/e2e/runtime-error-guard.spec.ts',
    testTitle: 'negative-callback-auto-expiry',
  });
  try {
    await isolatedPage.setContent('<!DOCTYPE html><html><body>callback-scope-check</body></html>');

    // 1. 回调正常结束：回调内放行，退出后立即失效
    await allowExpectedRuntimeErrors(
      isolatedPage,
      {
        reason: 'callback normal completion scope',
        consoleErrors: [/callback-expiry-error/],
      },
      async () => {
        await isolatedPage.evaluate(() => {
          console.error('callback-expiry-error');
        });
      },
    );
    expect(isolatedSensor.collect().totals.unexpectedTotal).toBe(0);
    expect(isolatedSensor.collect().totals.suppressedTotal).toBe(1);

    await isolatedPage.evaluate(() => {
      console.error('callback-expiry-error');
    });
    await isolatedPage.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    expect(isolatedSensor.collect().totals.unexpectedTotal).toBe(1);
    expect(() => isolatedSensor.assertClean()).toThrow(/callback-expiry-error/);

    // 2. 回调中途抛错：finally 自动回收作用域，退出后同款错误必须报红
    await expect(
      allowExpectedRuntimeErrors(
        isolatedPage,
        {
          reason: 'callback throwing scope',
          consoleErrors: [/callback-throw-expiry-error/],
        },
        async () => {
          await isolatedPage.evaluate(() => {
            console.error('callback-throw-expiry-error');
          });
          throw new Error('intentional-callback-failure');
        },
      ),
    ).rejects.toThrow('intentional-callback-failure');
    expect(isolatedSensor.collect().totals.suppressedTotal).toBe(2);
    expect(isolatedSensor.collect().totals.unexpectedTotal).toBe(1);

    await isolatedPage.evaluate(() => {
      console.error('callback-throw-expiry-error');
    });
    await isolatedPage.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    const afterThrowReport = isolatedSensor.collect();
    expect(afterThrowReport.totals.unexpectedTotal).toBe(2);
    expect(
      afterThrowReport.unexpected.consoleErrors.some((e) => e.text.includes('callback-throw-expiry-error')),
    ).toBe(true);
  } finally {
    isolatedSensor.detach();
    await isolatedContext.close();
  }
});
