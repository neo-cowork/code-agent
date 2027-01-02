import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyDeliverableCloseGates } from '../../../../src/host/agent/runtime/artifactRenderReview';
import { ArtifactState } from '../../../../src/host/agent/runtime/artifactState';
import type { Message } from '../../../../src/shared/contract';

const workRoot = path.join(os.tmpdir(), `artifact-html-vlm-${process.pid}-${Date.now()}`);

function makeUserMessage(): Message {
  return {
    id: 'msg-user-1',
    role: 'user',
    content: 'Build a landing page',
    timestamp: 1_700_000_000_000,
  };
}

function makeProducingMessage(filePath: string): Message {
  return {
    id: `tool-${path.basename(filePath)}`,
    role: 'assistant',
    content: '',
    timestamp: 1_700_000_000_050,
    toolCalls: [{ id: `write-${path.basename(filePath)}`, name: 'Write', arguments: { file_path: filePath } }],
    toolResults: [{
      toolCallId: `write-${path.basename(filePath)}`,
      success: true,
      output: 'ok',
      metadata: { outputPath: filePath },
    }],
  };
}

afterEach(() => {
  if (existsSync(workRoot)) rmSync(workRoot, { recursive: true, force: true });
});

describe('N-HTML-VLM-REVIEW-WIRE: Phase 2 VLM visual review for HTML deliverables', () => {
  it('runs VLM on captured HTML viewport screenshots and enters visual repair when VLM flags defects', async () => {
    mkdirSync(workRoot, { recursive: true });
    const htmlPath = path.join(workRoot, 'landing.html');
    writeFileSync(htmlPath, '<!doctype html><html><body><h1>Hero</h1></body></html>');

    let capturedDir: string | undefined;
    const vlmCalls: string[] = [];
    const artifact = ArtifactState.forTest();

    const result = await applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: [makeUserMessage(), makeProducingMessage(htmlPath)],
      finalText: '已生成 `landing.html`。',
      diskRepairsUsed: 0,
      visualRepairsUsed: 0,
      artifact,
      deps: {
        checkHtml: async (_filePath, options) => {
          capturedDir = options?.screenshotDir;
          expect(capturedDir).toBeTruthy();
          const desktopShot = path.join(capturedDir!, 'desktop-1280.png');
          writeFileSync(desktopShot, 'fake-png');
          return { issues: [], browserChecked: true, screenshots: [desktopShot] };
        },
        vlm: vi.fn(async (_prompt: string, imagePath: string) => {
          vlmCalls.push(imagePath);
          return JSON.stringify({
            passed: false,
            issues: [{ kind: 'low_contrast', description: 'Hero headline blends into background gradient', severity: 'high' }],
          });
        }),
      },
    });

    expect(vlmCalls).toHaveLength(1);
    expect(result.action).toBe('repair');
    if (result.action === 'repair') {
      expect(result.kind).toBe('visual');
      expect(result.prompt).toContain('<artifact-render-review>');
      expect(result.prompt).toContain('Hero headline blends into background gradient');
    }
    expect(artifact.renderReview?.status).toBe('failed');
    expect(artifact.renderReview?.fileResults).toEqual([
      expect.objectContaining({ file: htmlPath, status: 'failed' }),
    ]);
    // Managed temp screenshot directory must be cleaned up after review.
    expect(capturedDir && existsSync(capturedDir)).toBe(false);
  });

  it('passes cleanly and cleans up temp screenshots when VLM finds no visual issues', async () => {
    mkdirSync(workRoot, { recursive: true });
    const htmlPath = path.join(workRoot, 'clean.html');
    writeFileSync(htmlPath, '<!doctype html><html><body><h1>Clean</h1></body></html>');

    let capturedDir: string | undefined;
    const vlm = vi.fn(async () => JSON.stringify({ passed: true, issues: [] }));
    const artifact = ArtifactState.forTest();

    const result = await applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: [makeUserMessage(), makeProducingMessage(htmlPath)],
      finalText: '已生成 `clean.html`。',
      diskRepairsUsed: 0,
      visualRepairsUsed: 0,
      artifact,
      deps: {
        checkHtml: async (_filePath, options) => {
          capturedDir = options?.screenshotDir;
          const mobileShot = path.join(capturedDir!, 'mobile-390.png');
          const desktopShot = path.join(capturedDir!, 'desktop-1280.png');
          writeFileSync(mobileShot, 'fake-png-1');
          writeFileSync(desktopShot, 'fake-png-2');
          return { issues: [], browserChecked: true, screenshots: [mobileShot, desktopShot] };
        },
        vlm,
      },
    });

    expect(vlm).toHaveBeenCalledTimes(2);
    expect(result.action).toBe('pass');
    expect(artifact.renderReview?.status).toBe('passed');
    expect(capturedDir && existsSync(capturedDir)).toBe(false);
  });

  it('blocks screenshots outside workspace/temp boundary with skipped_boundary', async () => {
    mkdirSync(workRoot, { recursive: true });
    const htmlPath = path.join(workRoot, 'boundary.html');
    writeFileSync(htmlPath, '<!doctype html><html><body><h1>Boundary</h1></body></html>');

    const outsideShot = path.join(os.tmpdir(), `outside-shot-${process.pid}.png`);
    writeFileSync(outsideShot, 'outside');
    const vlm = vi.fn(async () => JSON.stringify({ passed: true, issues: [] }));
    const artifact = ArtifactState.forTest();

    try {
      const result = await applyDeliverableCloseGates({
        workingDirectory: workRoot,
        messages: [makeUserMessage(), makeProducingMessage(htmlPath)],
        finalText: '已生成 `boundary.html`。',
        diskRepairsUsed: 0,
        visualRepairsUsed: 0,
        artifact,
        deps: {
          checkHtml: async () => ({ issues: [], browserChecked: true, screenshots: [outsideShot] }),
          vlm,
        },
      });

      expect(vlm).not.toHaveBeenCalled();
      expect(result.action).toBe('pass');
      expect(artifact.renderReview?.status).toBe('skipped_boundary');
    } finally {
      if (existsSync(outsideShot)) rmSync(outsideShot, { force: true });
    }
  });
});
