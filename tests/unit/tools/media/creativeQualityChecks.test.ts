import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { inspectHtmlQuality } from '../../../../src/host/tools/media/htmlQualityCheck';
import { inspectImageQuality } from '../../../../src/host/tools/media/imageQualityCheck';
import { inspectVideoQuality } from '../../../../src/host/tools/media/videoQualityCheck';
import { applyDeliverableCloseGates } from '../../../../src/host/agent/runtime/artifactRenderReview';
import { ArtifactState } from '../../../../src/host/agent/runtime/artifactState';
import { validateGameArtifact } from '../../../../src/host/agent/runtime/gameArtifactValidator';
import { HTML_QUALITY_CHECK_TIMEOUTS } from '../../../../src/shared/constants/timeouts';
import type { Message } from '../../../../src/shared/contract';

const workRoot = path.join(os.tmpdir(), `creative-quality-checks-${process.pid}-${Date.now()}`);

function hasFfmpeg(): boolean {
  try {
    execFileSync('which', ['ffmpeg'], { stdio: 'ignore' });
    execFileSync('which', ['ffprobe'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

afterEach(() => {
  if (existsSync(workRoot)) rmSync(workRoot, { recursive: true, force: true });
});

function userMsg(content: string): Message {
  return { id: 'u1', role: 'user', content, timestamp: 1_700_000_000_000 };
}

function wroteMsg(filePath: string): Message {
  return {
    id: `t-${path.basename(filePath)}`,
    role: 'assistant',
    content: '',
    timestamp: 1_700_000_000_050,
    toolCalls: [{ id: 'tc1', name: 'Write', arguments: { file_path: filePath } }],
    toolResults: [{ toolCallId: 'tc1', success: true, output: 'ok', metadata: { outputPath: filePath } }],
  };
}

describe('HTML responsive typography & game runtime checks (NEO-075, NEO-011, NEO-012)', () => {
  it('catches 390px orphan CJK heading wrap and number+unit line split', async () => {
    mkdirSync(workRoot, { recursive: true });
    const file = path.join(workRoot, 'narrow-bad.html');
    writeFileSync(file, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <style>
        body{margin:0;padding:18px;font-family:-apple-system,"PingFang SC",sans-serif;}
        header{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;}
        h1{margin:0;font-family:Georgia,"Songti SC",serif;font-size:30px;line-height:1.15;width:248px;}
        .btn{white-space:nowrap;padding:10px 17px;}
        .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:20px;}
        .grid strong{display:block;font-size:20px;width:62px;}
      </style></head><body>
      <header><h1>带上好心情，去野餐。</h1><button class="btn">一键重置</button></header>
      <div class="grid"><div><strong>4 个</strong></div><div><strong>2 颗</strong></div><div><strong>1,500 毫升</strong></div></div>
      </body></html>`);

    const res = await inspectHtmlQuality(file);
    expect(res.browserChecked).toBe(true);
    expect(res.issues.some((i) => i.description.includes('orphan'))).toBe(true);
    expect(res.issues.some((i) => i.description.includes('1,500 毫升'))).toBe(true);
  });

  it('passes when heading balances and number+unit uses nowrap', async () => {
    mkdirSync(workRoot, { recursive: true });
    const file = path.join(workRoot, 'narrow-good.html');
    writeFileSync(file, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <style>
        body{margin:0;padding:18px;font-family:-apple-system,"PingFang SC",sans-serif;}
        h1{margin:0;font-size:26px;line-height:1.25;}
        .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:20px;}
        .grid strong{white-space:nowrap;font-size:18px;}
      </style></head><body>
      <h1>周末野餐采购清单</h1>
      <div class="grid"><div><strong>4 个</strong></div><div><strong>2 颗</strong></div><div><strong>1,500 毫升</strong></div></div>
      </body></html>`);

    const res = await inspectHtmlQuality(file);
    expect(res.browserChecked).toBe(true);
    expect(res.issues).toEqual([]);
  });

  it('catches premature endgame copy and frozen live HUD timer in game HTML', async () => {
    mkdirSync(workRoot, { recursive: true });
    const file = path.join(workRoot, 'buggy-game.html');
    writeFileSync(file, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body>
      <canvas id="c" width="320" height="200"></canvas>
      <div>得分 <b id="score">0</b> 剩余 <b id="time">20</b></div>
      <div id="overlay"><p id="tip">接到 0 个目标 · 20 秒追逐结束</p><button id="start">开始游戏</button></div>
      <script>
        const s = { status: 'ready', time: 20, score: 0, x: 100 };
        const c = document.getElementById('c');
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#123'; ctx.fillRect(0, 0, 320, 200);
        ctx.fillStyle = '#fa0'; ctx.fillRect(40, 40, 60, 60);
        function begin() { s.status = 'playing'; document.getElementById('overlay').hidden = true; }
        document.getElementById('start').onclick = begin;
        let last = performance.now();
        function loop(t) {
          const dt = Math.min(0.05, (t - last) / 1000); last = t;
          if (s.status === 'playing') { s.time = Math.max(0, s.time - dt); } // BUG: never refreshes #time HUD!
          requestAnimationFrame(loop);
        }
        requestAnimationFrame(loop);
        window.__GAME_META__ = {
          domain: 'game', controls: { right: 'ArrowRight' },
          scenarios: [{ id: 'start' }],
          progressPlan: [{ input: 'ArrowRight', frames: 6, metric: 'x', expect: 'increase' }],
          qualityPlan: { actorReadable: true, mechanics: ['move'], rewards: ['star'], risks: ['timeout'] },
        };
        window.__GAME_TEST__ = {
          start() { begin(); return this.snapshot(); },
          reset() { s.time = 20; s.score = 0; s.x = 100; s.status = 'playing'; return this.snapshot(); },
          snapshot() { return { x: s.x, score: s.score, time: s.time, status: s.status }; },
          step(inp = {}, n = 1) { for (let i = 0; i < n; i++) { if (inp.ArrowRight) s.x += 5; } return this.snapshot(); },
          runSmokeTest() { this.start(); this.step({ ArrowRight: true }, 6); return { passed: true, checks: ['move'], failures: [], coverage: { mechanics: ['move'], rewards: ['star'], risks: ['timeout'], stateChanges: ['x'] } }; },
        };
      </script></body></html>`);

    const validation = await validateGameArtifact(file, {
      contractLevel: 'full',
      runRuntimeSmoke: true,
      runtimeSmokeTimeoutMs: 7000,
    });
    expect(validation.passed).toBe(false);
    expect(validation.failures.some((f) => f.includes('追逐结束'))).toBe(true);
    expect(validation.failures.some((f) => f.includes('HUD 计时'))).toBe(true);
  });

  it('flags external online script dependencies in standalone game validator', async () => {
    mkdirSync(workRoot, { recursive: true });
    const file = path.join(workRoot, 'cdn-game.html');
    writeFileSync(file, `<!doctype html><html><head><script src="https://cdn.example.com/lib.js"></script></head><body>
      <canvas id="c" width="320" height="200"></canvas>
      <script>
        window.addEventListener('keydown', () => {});
        window.__GAME_META__ = { domain: 'game' };
      </script></body></html>`);

    const res = await validateGameArtifact(file, { contractLevel: 'light' });
    expect(res.passed).toBe(false);
    expect(res.failures.some((f) => f.includes('外部在线资源'))).toBe(true);
  });

  it('does not false-positive truncation when comments or whitespace follow </html> (M3)', async () => {
    mkdirSync(workRoot, { recursive: true });
    const file = path.join(workRoot, 'trailing-comment.html');
    writeFileSync(
      file,
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>OK</title></head><body><h1>Hello</h1></body></html>\n<!-- build-hash: abc123 -->\n  <!-- extra note -->\n`,
    );

    const res = await inspectHtmlQuality(file, { skipBrowser: true });
    expect(res.issues).toEqual([]);
    expect(HTML_QUALITY_CHECK_TIMEOUTS.TOTAL_MS).toBe(12_000);
  });

  it('still catches genuinely truncated HTML or </html> hidden inside comments/scripts (M3)', async () => {
    mkdirSync(workRoot, { recursive: true });
    const commentTrick = path.join(workRoot, 'comment-only-close.html');
    writeFileSync(commentTrick, '<!doctype html><html><body><!-- </html> --><div>cut off');
    const res1 = await inspectHtmlQuality(commentTrick, { skipBrowser: true });
    expect(res1.issues.some((i) => i.severity === 'high' && i.description.includes('truncated'))).toBe(true);

    const unclosedTrailingComment = path.join(workRoot, 'unclosed-trailing-comment.html');
    writeFileSync(unclosedTrailingComment, '<!doctype html><html><body>ok</body></html><!-- truncated comment');
    const res2 = await inspectHtmlQuality(unclosedTrailingComment, { skipBrowser: true });
    expect(res2.issues.some((i) => i.severity === 'high' && i.description.includes('truncated'))).toBe(true);

    const unclosedScript = path.join(workRoot, 'unclosed-script.html');
    writeFileSync(unclosedScript, '<!doctype html><html><body><script>const x = "</html>";');
    const res3 = await inspectHtmlQuality(unclosedScript, { skipBrowser: true });
    expect(res3.issues.some((i) => i.severity === 'high' && i.description.includes('truncated'))).toBe(true);

    // M3: real tag stack catches unclosed paired container elements such as <div>/<section>/<body>
    const unclosedDiv = path.join(workRoot, 'unclosed-div.html');
    writeFileSync(unclosedDiv, '<!doctype html><html><body><div><p>hello</p></body></html>');
    const res4 = await inspectHtmlQuality(unclosedDiv, { skipBrowser: true });
    expect(res4.issues.some((i) => i.severity === 'high' && i.description.includes('unclosed'))).toBe(true);

    const unclosedSection = path.join(workRoot, 'unclosed-section.html');
    writeFileSync(unclosedSection, '<!doctype html><html><body><section><main><div>ok</div></section></body></html>');
    const res5 = await inspectHtmlQuality(unclosedSection, { skipBrowser: true });
    expect(res5.issues.some((i) => i.severity === 'high' && i.description.includes('unclosed'))).toBe(true);

    // Valid HTML5 with void elements, self-closing SVG children, and tag-like strings inside <script> must still pass
    const validHtml5 = path.join(workRoot, 'valid-html5.html');
    writeFileSync(
      validHtml5,
      '<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="data:,"></head>'
      + '<body><main><div><img src="data:,"><br><hr><input type="text">'
      + '<svg width="10" height="10"><path d="M0 0"/><circle cx="5" cy="5" r="4"/></svg>'
      + '</div></main><script>const tmpl = "<div>unclosed in js";</script></body></html>',
    );
    const res6 = await inspectHtmlQuality(validHtml5, { skipBrowser: true });
    expect(res6.issues).toEqual([]);
  });

  it('catches overlapping positioned HUD/touch buttons and hidden/0x0 start button on game ready screen (MIX-04)', async () => {
    mkdirSync(workRoot, { recursive: true });
    const buggyGame = path.join(workRoot, 'buggy-game.html');
    writeFileSync(
      buggyGame,
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
        body { margin: 0; }
        .wrap { position: relative; width: 800px; height: 450px; }
        .hud { position: absolute; inset: 0; display: flex; flex-direction: column; justify-content: flex-end; pointer-events: none; padding: 16px; }
        .hud-bottom { display: flex; justify-content: flex-end; }
        .restart { pointer-events: auto; width: 96px; height: 40px; }
        .controls { position: absolute; left: 0; right: 0; bottom: 16px; display: flex; justify-content: space-between; padding: 0 16px; pointer-events: none; }
        .control { pointer-events: auto; width: 80px; height: 50px; }
        .overlay[hidden] { display: none; }
      </style></head><body>
      <div class="wrap">
        <canvas id="game" width="800" height="450"></canvas>
        <div class="hud"><div class="hud-bottom"><button id="restart" class="restart" type="button">重新开始</button></div></div>
        <div class="overlay" id="overlay" hidden><button id="startButton" type="button">开始夜跑</button></div>
        <div class="controls">
          <button id="leftButton" class="control" type="button">←</button>
          <button id="rightButton" class="control" type="button">→</button>
        </div>
      </div>
      <script>
        window.__GAME_TEST__ = { snapshot: () => ({ status: 'ready', time: 20, elapsed: 0 }) };
      </script></body></html>`,
    );

    const res = await inspectHtmlQuality(buggyGame);
    if (!res.browserChecked) return;
    expect(res.issues.some((i) => i.kind === 'overlap' && i.severity === 'high')).toBe(true);
    expect(res.issues.some((i) => i.severity === 'high' && /start button/i.test(i.description))).toBe(true);

    const fixedGame = path.join(workRoot, 'fixed-game.html');
    writeFileSync(
      fixedGame,
      `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
        body { margin: 0; }
        .wrap { position: relative; width: min(100%, 800px); height: 450px; }
        canvas { display: block; width: 100%; height: 100%; }
        .hud-top { position: absolute; top: 12px; right: 12px; }
        .restart { width: 96px; height: 36px; }
        .controls { position: absolute; left: 0; right: 0; bottom: 12px; display: flex; justify-content: space-between; padding: 0 16px; }
        .control { width: 72px; height: 44px; }
        .overlay { position: absolute; inset: 0; display: grid; place-items: center; }
        .overlay[hidden] { display: none; }
      </style></head><body>
      <div class="wrap">
        <canvas id="game" width="800" height="450"></canvas>
        <div class="hud-top"><span id="time">20</span><button id="restart" class="restart" type="button">重新开始</button></div>
        <div class="overlay" id="overlay"><button id="startButton" type="button">开始夜跑</button></div>
        <div class="controls">
          <button id="leftButton" class="control" type="button">←</button>
          <button id="rightButton" class="control" type="button">→</button>
        </div>
      </div>
      <script>
        let state = { status: 'ready', time: 20, elapsed: 0 };
        document.getElementById('startButton').addEventListener('click', () => {
          state.status = 'playing';
          document.getElementById('overlay').hidden = true;
          setInterval(() => {
            state.elapsed += 0.25;
            state.time = Math.max(0, state.time - 0.25);
            document.getElementById('time').textContent = String(Math.ceil(state.time));
          }, 250);
        });
        window.__GAME_TEST__ = { snapshot: () => state };
      </script></body></html>`,
    );

    const fixedRes = await inspectHtmlQuality(fixedGame);
    expect(fixedRes.browserChecked).toBe(true);
    expect(fixedRes.issues).toEqual([]);
  }, 20_000);
});

describe('Image quality & local-edit consistency checks (IMG-05, NEO-073)', () => {
  it('rejects SVG content disguised with .png extension', async () => {
    mkdirSync(workRoot, { recursive: true });
    const fakePng = path.join(workRoot, 'poster.png');
    writeFileSync(fakePng, '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"></svg>');

    const res = await inspectImageQuality(fakePng);
    expect(res.info?.actualFormat).toBe('svg');
    expect(res.issues.some((i) => i.severity === 'high' && i.description.includes('SVG'))).toBe(true);
  });

  it('catches missing transparency when transparent background is required and passes real RGBA PNG', async () => {
    if (!hasFfmpeg()) return;
    mkdirSync(workRoot, { recursive: true });
    const opaquePng = path.join(workRoot, 'opaque.png');
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=128x96:rate=1',
      '-frames:v', '1', '-pix_fmt', 'rgb24', opaquePng,
    ]);
    const opaqueRes = await inspectImageQuality(opaquePng, { requireTransparency: true });
    expect(opaqueRes.issues.some((i) => /alpha|transparent/i.test(i.description))).toBe(true);

    const alphaPng = path.join(workRoot, 'alpha.png');
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=128x96:rate=1',
      '-vf', 'format=rgba,geq=r=\'r(X,Y)\':g=\'g(X,Y)\':b=\'b(X,Y)\':a=\'if(lt(X,64),0,255)\'',
      '-frames:v', '1', alphaPng,
    ]);
    const alphaRes = await inspectImageQuality(alphaPng, { requireTransparency: true });
    expect(alphaRes.issues).toEqual([]);
  });

  it('catches flat-fill texture collapse during local image edit (NEO-073)', async () => {
    if (!hasFfmpeg()) return;
    mkdirSync(workRoot, { recursive: true });
    const srcPng = path.join(workRoot, 'orig.png');
    const badEdit = path.join(workRoot, 'edited.png');
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=256x192:rate=1',
      '-frames:v', '1', srcPng,
    ]);
    // Paint over the bottom half with a flat solid color block
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-i', srcPng,
      '-vf', 'drawbox=x=0:y=96:w=256:h=96:color=0x662211:t=fill',
      '-frames:v', '1', badEdit,
    ]);
    const res = await inspectImageQuality(badEdit, { sourceReferencePath: srcPng });
    expect(res.issues.some((i) => /flattened|texture gradient/i.test(i.description))).toBe(true);
  });

  it('does not false-positive semi-transparent visible blue-white PNG (Alpha=210) as fully transparent (I7)', async () => {
    if (!hasFfmpeg()) return;
    mkdirSync(workRoot, { recursive: true });
    const translucentPng = path.join(workRoot, 'translucent-alpha210.png');
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=128x96:d=1',
      '-vf', "format=rgba,geq=r='if(lt(X,64),30,255)':g='if(lt(X,64),100,255)':b='255':a='210'",
      '-frames:v', '1', translucentPng,
    ]);

    const res = await inspectImageQuality(translucentPng);
    expect(res.issues).toEqual([]);
  });

  it('still catches completely transparent PNG (Alpha=0 across all pixels) (I7)', async () => {
    if (!hasFfmpeg()) return;
    mkdirSync(workRoot, { recursive: true });
    const zeroAlphaPng = path.join(workRoot, 'fully-transparent.png');
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black@0.0:s=128x96:d=1,format=rgba',
      '-frames:v', '1', zeroAlphaPng,
    ]);

    const res = await inspectImageQuality(zeroAlphaPng);
    expect(res.issues.some((i) => i.severity === 'high' && /100% transparent/i.test(i.description))).toBe(true);
  });

  it('reports corrupt_or_unreadable_image issue on 33-byte truncated PNG and corrupt-IDAT PNG (I7)', async () => {
    mkdirSync(workRoot, { recursive: true });
    const validPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const truncated33 = path.join(workRoot, 'truncated-33.png');
    writeFileSync(truncated33, validPng.subarray(0, 33));

    const truncRes = await inspectImageQuality(truncated33);
    expect(truncRes.issues.length).toBeGreaterThan(0);
    expect(truncRes.issues.some((i) => i.severity === 'high' && i.description.includes('corrupt_or_unreadable_image'))).toBe(true);

    if (hasFfmpeg()) {
      // Valid IHDR + syntactically framed corrupt IDAT + valid IEND -> must fail ffmpeg decode
      const ihdrAndSig = validPng.subarray(0, 33);
      const badIdatData = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x00, 0x11, 0x22, 0x33]);
      const idatLen = Buffer.alloc(4);
      idatLen.writeUInt32BE(badIdatData.length, 0);
      const idatType = Buffer.from('IDAT', 'ascii');
      const idatCrc = Buffer.alloc(4);
      const iend = validPng.subarray(validPng.length - 12);
      const corruptIdatPng = path.join(workRoot, 'corrupt-idat.png');
      writeFileSync(corruptIdatPng, Buffer.concat([ihdrAndSig, idatLen, idatType, badIdatData, idatCrc, iend]));

      const decodeRes = await inspectImageQuality(corruptIdatPng);
      expect(decodeRes.issues.length).toBeGreaterThan(0);
      expect(decodeRes.issues.some((i) => i.severity === 'high' && i.description.includes('corrupt_or_unreadable_image'))).toBe(true);
    }
  });
});

describe('Video quality checks (NEO-013, NEO-060)', () => {
  it('catches all-black video, catches static frozen video, and passes animated video', async () => {
    if (!hasFfmpeg()) return;
    mkdirSync(workRoot, { recursive: true });

    const blackMp4 = path.join(workRoot, 'black.mp4');
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=160x90:r=15:d=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', blackMp4,
    ]);
    const blackRes = await inspectVideoQuality(blackMp4);
    expect(blackRes.issues.some((i) => i.description.includes('black'))).toBe(true);

    const staticImg = path.join(workRoot, 'still.png');
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=1',
      '-frames:v', '1', staticImg,
    ]);
    const frozenMp4 = path.join(workRoot, 'frozen.mp4');
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-loop', '1', '-i', staticImg, '-t', '2',
      '-r', '15', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', frozenMp4,
    ]);
    const frozenRes = await inspectVideoQuality(frozenMp4);
    expect(frozenRes.issues.some((i) => i.description.includes('static'))).toBe(true);

    const goodMp4 = path.join(workRoot, 'animated.mp4');
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15:d=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', goodMp4,
    ]);
    const goodRes = await inspectVideoQuality(goodMp4);
    expect(goodRes.issues).toEqual([]);
    expect(goodRes.framesSampled).toBeGreaterThanOrEqual(3);
  });
});

describe('applyDeliverableCloseGates multi-modal close-gate loop', () => {
  it('triggers bounded visual repair for PPTX decorative overlap (NEO-085) even when LibreOffice and VLM are unavailable', async () => {
    mkdirSync(workRoot, { recursive: true });
    const pptxPath = path.join(workRoot, 'overlap.pptx');
    const zip = new JSZip();
    zip.file('ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>');
    zip.file('ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>');
    zip.file('ppt/slides/slide1.xml', `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="F7F3EA"/></a:solidFill></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="body"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="3600000"/><a:ext cx="2660000" cy="640000"/></a:xfrm><a:noFill/></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1400"><a:solidFill><a:srgbClr val="1E2A22"/></a:solidFill></a:rPr><a:t>从一张纸开始，折出属于自己的浮岛并参与现场活动。</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="deco-leaf"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="3100000" y="3620000"/><a:ext cx="640000" cy="600000"/></a:xfrm><a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="0" b="0"/><a:pathLst/></a:custGeom><a:solidFill><a:srgbClr val="3D7A56"/></a:solidFill></p:spPr></p:sp></p:spTree></p:cSld></p:sld>`);
    writeFileSync(pptxPath, await zip.generateAsync({ type: 'nodebuffer' }));

    const artifact = ArtifactState.forTest();
    const res = await applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: [userMsg('制作展览活动介绍演示稿'), wroteMsg(pptxPath)],
      finalText: '已生成 `overlap.pptx`。',
      diskRepairsUsed: 0,
      visualRepairsUsed: 0,
      artifact,
      deps: {
        libreOfficeAvailable: () => false,
        vlm: async () => '',
      },
    });

    expect(res.action).toBe('repair');
    if (res.action === 'repair') {
      expect(res.kind).toBe('visual');
      expect(res.prompt).toContain('deco-leaf');
    }
    expect(artifact.renderReview?.status).toBe('failed');
  });

  it('does not block a valid animated video when VLM returns empty (NEO-060)', async () => {
    if (!hasFfmpeg()) return;
    mkdirSync(workRoot, { recursive: true });
    const mp4Path = path.join(workRoot, 'clip.mp4');
    execFileSync('ffmpeg', [
      '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15:d=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', mp4Path,
    ]);

    const artifact = ArtifactState.forTest();
    const res = await applyDeliverableCloseGates({
      workingDirectory: workRoot,
      messages: [userMsg('导出一段动画视频'), wroteMsg(mp4Path)],
      finalText: '已生成 `clip.mp4`。',
      diskRepairsUsed: 0,
      visualRepairsUsed: 0,
      artifact,
      deps: {
        vlm: async () => '',
      },
    });

    expect(res.action).toBe('pass');
    expect(artifact.renderReview?.status).toBe('passed');
  });
});
