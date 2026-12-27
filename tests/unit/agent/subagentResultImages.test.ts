import { VISION_IMAGE } from '../../../src/shared/constants/vision';
import { requireSharp } from '../../../src/host/runtime/sharpRuntime';
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createSubagentResultImageCollector, createSubagentResultVisionProjection } from '../../../src/host/agent/subagentResultImages';

import { getToolScreenshotDir } from '../../../src/host/tools/utils/toolScreenshotDir';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQKT0LAAI/AW+RQuZeAAAAAElFTkSuQmCC';

describe('subagent result images', () => {
  it.each(['truncated', 'corrupt', 'excess bytes', 'excess width'])('omits %s images on every projection', async (kind) => {
    const root = await mkdtemp(join(tmpdir(), 'result-vision-'));
    try {
      const path = join(root, 'chart.png');
      const png = Buffer.from(PNG, 'base64');
      await writeFile(path, png);
      const refs = await createSubagentResultImageCollector(root, 'parent').finish([path]);
      expect(refs).toHaveLength(1);
      const invalid = kind === 'truncated' ? png.subarray(0, 44)
        : kind === 'corrupt' ? Buffer.concat([png.subarray(0, 41), Buffer.alloc(12), png.subarray(53)])
        : kind === 'excess bytes' ? Buffer.concat([png, Buffer.alloc(VISION_IMAGE.MAX_BYTES)])
        : await requireSharp()(png).resize(VISION_IMAGE.MAX_EDGE_PX + 1, 1).png().toBuffer();
      await writeFile(path, invalid);
      for (let turn = 0; turn < 2; turn++) {
        const project = createSubagentResultVisionProjection(root, 'parent', { bytes: VISION_IMAGE.MAX_BYTES * 3, images: 1 });
        expect((await project(refs)).length).toBe(0);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('collects changed files and tool artifacts, rejects escapes and fake images, and rechecks before loading vision bytes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'result-images-'));
    try {
      const workspace = join(root, 'workspace');
      const sibling = join(root, 'workspace-other');
      await mkdir(workspace);
      await mkdir(sibling);
      const chart = join(workspace, 'chart.png');
      const outside = join(sibling, 'outside.png');
      await writeFile(chart, Buffer.from(PNG, 'base64'));
      await writeFile(outside, Buffer.from(PNG, 'base64'));
      await writeFile(join(workspace, 'fake.png'), 'not an image');
      await symlink(chart, join(workspace, 'alias.png'));
      await symlink(outside, join(workspace, 'escape.png'));

      const collector = createSubagentResultImageCollector(workspace, 'image-test');
      collector.record('image_generate', { success: true, metadata: { imagePath: './alias.png' } });
      const refs = await collector.finish(['chart.png', 'escape.png', outside, 'fake.png', 'missing.png']);
      expect(refs).toEqual([{ path: await realpath(chart), mimeType: 'image/png' }]);
      const project = createSubagentResultVisionProjection(workspace, 'image-test', { bytes: 4096, images: 5 });
      expect(await project(JSON.parse(JSON.stringify(refs)))).toContainEqual({
        type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG },
      });
      expect(await project(refs)).toEqual([]);
      await rm(chart);
      await symlink(outside, chart);
      const projectAfterReplacement = createSubagentResultVisionProjection(workspace, 'image-test', { bytes: 4096, images: 5 });
      expect(await projectAfterReplacement(refs)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it('collects a managed screenshot from the current session and rejects sibling session screenshots', async () => {
    const root = await mkdtemp(join(tmpdir(), 'result-screenshots-'));
    vi.stubEnv('CODE_AGENT_DATA_DIR', join(root, 'app'));
    try {
      const workspace = join(root, 'workspace');
      const screenshotDir = getToolScreenshotDir('parent');
      const otherScreenshotDir = getToolScreenshotDir('other');
      await mkdir(workspace);
      await mkdir(screenshotDir, { recursive: true });
      await mkdir(otherScreenshotDir, { recursive: true });
      const screenshot = join(screenshotDir, 'screenshot.png');
      const other = join(otherScreenshotDir, 'other.png');
      await writeFile(screenshot, Buffer.from(PNG, 'base64'));
      await writeFile(other, Buffer.from(PNG, 'base64'));

      const collector = createSubagentResultImageCollector(workspace, 'parent');
      collector.record('screenshot', { success: true, metadata: { imagePath: screenshot } });
      collector.record('screenshot', { success: true, metadata: { imagePath: other } });
      expect(await collector.finish([])).toEqual([{ path: await realpath(screenshot), mimeType: 'image/png' }]);
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });

});
