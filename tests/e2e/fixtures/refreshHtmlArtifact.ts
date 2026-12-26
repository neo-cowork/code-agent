import assert from 'node:assert/strict';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import { beginArtifactRefresh, finishArtifactRefresh } from '../../../src/host/cron/artifactStandingRefresh';

// Run with tsx so the host module graph uses the same TypeScript and JSON
// resolution as the Web build, independently of Playwright's spec loader.
async function refreshHtmlArtifact(filePath: string, html: string) {
  const sidecar = filePath + '.user-state.json';
  const refresh = beginArtifactRefresh({
    id: 'checklist-refresh',
    name: 'Refresh checklist',
    scheduleType: 'every',
    schedule: { type: 'every', interval: 1, unit: 'hours' },
    action: { type: 'agent', agentType: 'default', prompt: 'Update the checklist' },
    runsOn: 'local',
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    metadata: { artifactRefresh: { path: filePath, instruction: 'Update the checklist', cadence: 'hourly' } },
  });
  assert.ok(refresh?.userState);
  assert.deepEqual(refresh.userState.values, JSON.parse(await readFile(sidecar, 'utf8')));

  await writeFile(filePath, html);
  // Exercise recovery from the refresh snapshot by removing the live sidecar.
  await unlink(sidecar);
  await finishArtifactRefresh(refresh, { runFailed: false });
  assert.deepEqual(JSON.parse(await readFile(sidecar, 'utf8')), refresh.userState.values);
}

void refreshHtmlArtifact(process.argv[2], process.argv[3]).catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
