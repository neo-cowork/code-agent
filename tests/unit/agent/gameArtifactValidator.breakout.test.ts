import { readFileSync } from 'node:fs';
import './runtime/browser/smokeHostBundle';
import { mkdtemp, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import { describe, expect, it } from 'vitest';

import { validateGameArtifact } from '../../../src/host/agent/runtime/gameArtifactValidator';

async function writeFixture(content: string, filename: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'code-agent-breakout-validator-'));
  const filePath = path.join(dir, filename);
  await writeFile(filePath, content, 'utf-8');
  return filePath;
}

function breakoutFixture(): string {
  return readFileSync(new URL('./breakout.html', import.meta.url), 'utf8').trimEnd();
}

describe('validateGameArtifact breakout subtype', () => {
  it('registers arkanoid as a breakout alias and validates deterministic runtime scenarios', async () => {
    const filePath = await writeFixture(breakoutFixture(), 'arkanoid.html');

    const result = await validateGameArtifact(filePath, {
      runRuntimeSmoke: true,
      runtimeSmokeTimeoutMs: 5000,
    });

    expect(result.passed).toBe(true);
    expect(result.checks).toContain('breakout subtype contract applies');
    expect(result.checks).toContain('breakout runtime browser Space launch moved ball from start state');
    expect(result.checks).toContain('breakout runtime increased wallBounceCount');
    expect(result.checks).toContain('breakout runtime covered wide/multi/slow/through/life powerups');
  });

  it('passes string scenario metadata through to reset instead of numeric indexes', async () => {
    const stringScenarioFixture = breakoutFixture().replace(
      /const scenarios = \[[\s\S]*?\];/,
      `const scenarios = [
      'paddleMove',
      'launch',
      'wallBounce',
      'paddleBounce',
      'brickHit',
      'powerup:wide',
      'powerup:multi',
      'powerup:slow',
      'powerup:through',
      'powerup:life',
      'win',
      'lose'
    ];`,
    );
    const filePath = await writeFixture(stringScenarioFixture, 'arkanoid-string-scenarios.html');

    const result = await validateGameArtifact(filePath, {
      runRuntimeSmoke: true,
      runtimeSmokeTimeoutMs: 5000,
    });

    expect(result.passed).toBe(true);
    expect(result.failures.join('\n')).not.toContain('startsWith is not a function');
  });

  it('allows runSmokeTest to use global aliases for exposed contract helpers', async () => {
    const globalHelperFixture = breakoutFixture().replace(
      `window.__GAME_TEST__.reset(name);
      const before = snapshot();
      window.__GAME_TEST__.step(input, frames);
      const after = snapshot();`,
      `reset(name);
      const before = snapshot();
      step(input, frames);
      const after = snapshot();`,
    );
    const filePath = await writeFixture(globalHelperFixture, 'arkanoid-global-helper-smoke.html');

    const result = await validateGameArtifact(filePath, {
      runRuntimeSmoke: true,
      runtimeSmokeTimeoutMs: 5000,
    });

    expect(result.passed).toBe(true);
    expect(result.failures.join('\n')).not.toContain('step is not defined');
  });

  it('lets breakout subtype probes supersede noisy generic author-smoke failures', async () => {
    const noisySmokeFixture = breakoutFixture().replace(
      `return {
          passed: failures.length === 0,`,
      `failures.push('progressPlan: synthetic generic author-smoke noise');
        return {
          passed: false,`,
    );
    const filePath = await writeFixture(noisySmokeFixture, 'arkanoid-noisy-author-smoke.html');

    const result = await validateGameArtifact(filePath, {
      runRuntimeSmoke: true,
      runtimeSmokeTimeoutMs: 5000,
    });

    expect(result.passed).toBe(true);
    expect(result.checks.join('\n')).toContain('breakout subtype runtime evidence superseded');
  });

  it('accepts structured runSmokeTest coverage when direct scenario probes are shorter than the authored path', async () => {
    const smokeCoverageFallbackFixture = breakoutFixture()
      .replace(`      if (state.scenario === 'wallBounce') state.wallBounceCount += 1;`, `      if (false && state.scenario === 'wallBounce') state.wallBounceCount += 1;`)
      .replace(`      if (state.scenario === 'win') state.status = 'won';`, `      if (false && state.scenario === 'win') state.status = 'won';`)
      .replace(`      if (state.scenario === 'lose') {
        state.status = 'lost';
        state.lives = 0;
      }`, `      if (false && state.scenario === 'lose') {
        state.status = 'lost';
        state.lives = 0;
      }`)
      .replace(
        `window.__GAME_TEST__.step(input, frames);
      const after = snapshot();`,
        `window.__GAME_TEST__.step(input, frames);
      if (name === 'wallBounce') state.wallBounceCount += 1;
      if (name === 'win') state.status = 'won';
      if (name === 'lose') { state.status = 'lost'; state.lives = 0; }
      const after = snapshot();`,
      );
    const filePath = await writeFixture(smokeCoverageFallbackFixture, 'arkanoid-smoke-coverage-fallback.html');

    const result = await validateGameArtifact(filePath, {
      runRuntimeSmoke: true,
      runtimeSmokeTimeoutMs: 5000,
    });

    expect(result.passed).toBe(true);
    expect(result.checks).toContain('breakout runtime covered wallBounceCount via runSmokeTest coverage');
    expect(result.checks).toContain('breakout runtime reached won state');
    expect(result.checks).toContain('breakout runtime reached lost state');
  });

  it('fails breakout artifacts that do not expose deterministic wall bounce evidence', async () => {
    const filePath = await writeFixture(
      breakoutFixture()
        .replace(/wallBounceCount: 0,/g, '')
        .replace(/if \(state\.scenario === 'wallBounce'\) state\.wallBounceCount \+= 1;\n/g, ''),
      'bad-breakout.html',
    );

    const result = await validateGameArtifact(filePath, {
      runRuntimeSmoke: true,
      runtimeSmokeTimeoutMs: 5000,
    });

    expect(result.passed).toBe(false);
    expect(result.failures.join('\n')).toContain('wallBounceCount');
  });

  it('fails breakout artifacts whose browser Space key does not launch the ball', async () => {
    const brokenSpaceFixture = breakoutFixture()
      .replace(
        `if (event.code === 'Space' || event.key === ' ') {
        browserInput.Space = true;
        event.preventDefault();
        return;
      }
      browserInput[event.key] = true;`,
        `browserInput[event.key] = true;
      if (event.key === ' ') event.preventDefault();`,
      )
      .replace(
        `if (event.code === 'Space' || event.key === ' ') {
        browserInput.Space = false;
        return;
      }
      browserInput[event.key] = false;`,
        `browserInput[event.key] = false;`,
      );
    const filePath = await writeFixture(brokenSpaceFixture, 'arkanoid-broken-space.html');

    const result = await validateGameArtifact(filePath, {
      runRuntimeSmoke: true,
      runtimeSmokeTimeoutMs: 5000,
    });

    expect(result.passed).toBe(false);
    expect(result.failures.join('\n')).toContain('真实 Space 发球证据');
  });

  it('fails breakout artifacts whose Space key only works after the test contract starts the game', async () => {
    const contractOnlyStartFixture = breakoutFixture()
      .replace(
        `if (input.Space || input.launch) {
        state.ball.x += state.ball.vx;
        state.ball.y += state.ball.vy;
      }`,
        `if ((input.Space || input.launch) && state.status === 'playing') {
        state.ball.x += state.ball.vx;
        state.ball.y += state.ball.vy;
      }`,
      )
      .replace(
        `window.__GAME_TEST__.start();
    requestAnimationFrame(animationLoop);`,
        `state = baseState('default');
    state.status = 'ready';
    requestAnimationFrame(animationLoop);`,
      );
    const filePath = await writeFixture(contractOnlyStartFixture, 'arkanoid-contract-start-only.html');

    const result = await validateGameArtifact(filePath, {
      runRuntimeSmoke: true,
      runtimeSmokeTimeoutMs: 5000,
    });

    expect(result.passed).toBe(false);
    expect(result.failures.join('\n')).toContain('__GAME_TEST__.start()');
  });

  it('fails breakout artifacts whose initial playable screen has no bricks', async () => {
    const emptyInitialFixture = breakoutFixture().replace(
      `window.__GAME_TEST__.start();
    requestAnimationFrame(animationLoop);`,
      `state = { ...baseState('default'), brickCount: 0, bricksRemaining: 0 };
    requestAnimationFrame(animationLoop);`,
    );
    const filePath = await writeFixture(emptyInitialFixture, 'arkanoid-empty-initial.html');

    const result = await validateGameArtifact(filePath, {
      runRuntimeSmoke: true,
      runtimeSmokeTimeoutMs: 5000,
    });

    expect(result.passed).toBe(false);
    expect(result.failures.join('\n')).toContain('初始首屏没有可打砖块');
  });

  it('fails breakout artifacts whose contract step moves launch but the live loop never advances', async () => {
    const noRealLoopFixture = breakoutFixture()
      .replace(
        `    function animationLoop() {
      tick(browserInput);
      requestAnimationFrame(animationLoop);
    }`,
        `    function animationLoop() {
      // animation loop intentionally does not advance gameplay
    }`,
      )
      .replace(
        `    requestAnimationFrame(animationLoop);`,
        `    // animation loop intentionally not started`,
      );
    const filePath = await writeFixture(noRealLoopFixture, 'arkanoid-no-real-loop.html');

    const result = await validateGameArtifact(filePath, {
      runRuntimeSmoke: true,
      runtimeSmokeTimeoutMs: 5000,
    });

    expect(result.passed).toBe(false);
    expect(result.failures.join('\n')).toContain('初始加载的开始状态派发浏览器 Space');
  });
});
