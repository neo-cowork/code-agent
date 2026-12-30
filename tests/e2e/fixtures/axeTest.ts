import { AxeBuilder } from '@axe-core/playwright';
import {
  expect,
  test as base,
  type APIRequestContext,
  type Locator,
  type Page,
  type Route,
  type TestInfo,
} from '@playwright/test';
import path from 'node:path';
import {
  installGeometrySensor,
  type GeometryCriticalControl,
  type GeometrySensor,
} from './geometrySensor';
import {
  allowExpectedRuntimeErrors,
  installRuntimeErrorSensor,
  writeRuntimeErrorSensorReport,
  type RuntimeErrorSensor,
} from './runtimeErrorSensor';
import {
  AXE_ATTACHMENT_NAME,
  AXE_WCAG_TAGS,
  type AxeRoot,
  type AxeScanRecord,
} from './axeReport';

export { allowExpectedRuntimeErrors, expect };
export type { APIRequestContext, Locator, Page, Route };

interface ScanA11yOptions {
  root?: AxeRoot;
  scanName?: string;
}

export async function scanA11y(
  page: Page,
  testInfo: TestInfo,
  options: ScanA11yOptions = {},
): Promise<AxeScanRecord> {
  if (page.isClosed()) {
    throw new Error(`[axe] 无法扫描已关闭页面：${testInfo.titlePath.join(' > ')}`);
  }

  const builder = new AxeBuilder({ page }).withTags([...AXE_WCAG_TAGS]);
  if (options.root) builder.include(options.root);
  const results = await builder.analyze();
  const record: AxeScanRecord = {
    schemaVersion: 1,
    scanName: options.scanName ?? 'manual',
    root: options.root ?? 'document',
    url: page.url(),
    scannedAt: new Date().toISOString(),
    testId: testInfo.testId,
    spec: path.relative(process.cwd(), testInfo.file).split(path.sep).join('/'),
    titlePath: testInfo.titlePath,
    projectName: testInfo.project.name,
    retry: testInfo.retry,
    violations: results.violations,
  };

  await testInfo.attach(AXE_ATTACHMENT_NAME, {
    body: Buffer.from(JSON.stringify(record)),
    contentType: 'application/json',
  });
  return record;
}

/**
 * 默认登记的 4 类关键交互控件几何守卫（挂在所有 E2E 自动 teardown 传感器上）：
 * 1. 确认卡底部开关与操作区（ScheduleConfirmCard：底部开关 + 取消 + 确认独立必选）
 * 2. 审批卡允许/拒绝按钮（PermissionCard 标准卡 + demo-send 外发卡 + SensitiveStepHandbackCard 交回卡）
 * 3. 聊天输入框（ChatInput / InputArea，.composer-elevated 挂载时必选）
 * 4. 发送/停止/语音/口述录音操作按钮（ComposerCoreActions 含 Send/Stop/Stopping/Interrupting/Continue/LiveVoice + DictationRecordingBar）
 *
 * 硬断言：命中时必须 100% 在视口边界与非裁切流内，且 elementFromPoint 命中自身或其子元素。
 */
export const DEFAULT_CRITICAL_CONTROLS: readonly GeometryCriticalControl[] = [
  {
    id: 'schedule-confirm-toggle',
    selector: '[data-schedule-confirm] [role="switch"]',
    whenContainerPresent: '[data-schedule-confirm]',
    region: 'composer',
  },
  {
    id: 'schedule-confirm-cancel',
    selector: '[data-schedule-confirm] [data-schedule-confirm-cancel]',
    whenContainerPresent: '[data-schedule-confirm]',
    requiredWhenContainerPresent: true,
    region: 'composer',
  },
  {
    id: 'schedule-confirm-submit',
    selector: '[data-schedule-confirm] [data-schedule-confirm-submit]',
    whenContainerPresent: '[data-schedule-confirm]',
    requiredWhenContainerPresent: true,
    region: 'composer',
  },
  {
    id: 'permission-card-actions',
    selector: [
      '[data-testid="permission-card-pinned-options"] button',
      '[data-testid="permission-card-actions"] button',
      '[data-testid="permission-card"] [data-testid="permission-card-details-scroll"] + div > button',
    ].join(', '),
    whenContainerPresent: '[data-testid="permission-card"]',
    requiredWhenContainerPresent: true,
    minCount: 2,
    region: 'composer',
  },
  {
    id: 'permission-demo-send-actions',
    selector: '[data-testid="demo-send"] button',
    whenContainerPresent: '[data-testid="demo-send"]',
    requiredWhenContainerPresent: true,
    minCount: 2,
    region: 'composer',
  },
  {
    id: 'sensitive-step-handback-actions',
    selector: [
      '[data-testid="sensitive-step-handback-card-pinned-options"] button',
      '[data-testid="sensitive-step-handback-card-actions"] button',
    ].join(', '),
    whenContainerPresent: '[data-testid="sensitive-step-handback-card-pinned-options"]',
    requiredWhenContainerPresent: true,
    minCount: 2,
    region: 'composer',
  },
  {
    id: 'chat-composer-input',
    selector: '[data-testid="chat-composer-textarea"], [data-testid="member-input"]',
    whenContainerPresent: '.composer-elevated',
    requiredWhenContainerPresent: true,
    region: 'composer',
  },
  {
    id: 'member-composer-send',
    selector: '[data-testid="member-input-send"]',
    whenContainerPresent: '[data-testid="member-input"]',
    requiredWhenContainerPresent: true,
    region: 'composer',
  },
  {
    id: 'chat-composer-submit-or-stop',
    selector: [
      '[data-testid="composer-core-actions"] button[type="submit"]',
      '[data-testid="composer-core-actions"] > button',
      '[data-testid="composer-stop-button"]',
      '[data-testid="composer-stop-stopping"]',
      '[data-testid="composer-stop-while-drafting"]',
      '[data-testid="continue-run-button"]',
      '[data-testid="live-voice-button"]',
      '[data-testid="live-voice-button-unconfigured"]',
    ].join(', '),
    whenContainerPresent: '[data-testid="composer-core-actions"]',
    requiredWhenContainerPresent: true,
    region: 'composer',
  },
  {
    id: 'dictation-recording-actions',
    selector: '[data-testid="dictation-recording-bar"] button',
    whenContainerPresent: '[data-testid="dictation-recording-bar"]',
    requiredWhenContainerPresent: true,
    minCount: 2,
    region: 'composer',
  },
];

type AxeFixtures = {
  axeAutoScan: void;
  geometrySensor: GeometrySensor;
  runtimeErrorSensor: RuntimeErrorSensor;
};

export const test = base.extend<AxeFixtures>({
  axeAutoScan: [async ({ page }, use, testInfo) => {
    await use();
    const alreadyScanned = testInfo.attachments.some(({ name }) => name === AXE_ATTACHMENT_NAME);
    if (!alreadyScanned) await scanA11y(page, testInfo, { scanName: 'automatic' });
  }, { auto: true }],
  geometrySensor: [async ({ page }, use) => {
    const sensor = await installGeometrySensor(page, {
      criticalControls: [...DEFAULT_CRITICAL_CONTROLS],
    });
    await use(sensor);
    const report = await sensor.collect();
    if (report.violations.length > 0) {
      throw new Error(`[geometry] ${JSON.stringify(report.violations)}`);
    }
  }, { auto: true }],
  runtimeErrorSensor: [async ({ page, context }, use, testInfo) => {
    const spec = path.relative(process.cwd(), testInfo.file).split(path.sep).join('/');
    const runId = process.env.E2E_SENSOR_RUN_ID?.trim()
      || `run-${process.ppid}-${testInfo.workerIndex}`;
    const sensor = installRuntimeErrorSensor(page, {
      runId,
      testId: testInfo.testId,
      retry: testInfo.retry,
      projectName: testInfo.project.name,
      spec,
      testTitle: testInfo.titlePath.join(' > '),
    });
    const onContextPage = (extraPage: Page) => sensor.attachPage(extraPage);
    for (const existingPage of context.pages()) {
      sensor.attachPage(existingPage);
    }
    context.on('page', onContextPage);
    let report: ReturnType<RuntimeErrorSensor['collect']> | undefined;
    try {
      await use(sensor);
    } finally {
      context.off('page', onContextPage);
      for (const openPage of context.pages()) {
        if (!openPage.isClosed()) {
          await openPage.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 0))).catch(() => {});
        }
      }
      sensor.detach();
      report = sensor.collect();
      const sensorOut = process.env.E2E_SENSOR_OUT?.trim();
      if (sensorOut) {
        writeRuntimeErrorSensorReport(sensorOut, report);
      }
    }
    if (report.totals.unexpectedTotal > 0) {
      sensor.assertClean();
    }
  }, { auto: true }],
});
