#!/usr/bin/env node
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const requireFromRepo = createRequire(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../package.json'),
);
const { Server } = await import(requireFromRepo.resolve('@modelcontextprotocol/server'));
const { serveStdio } = await import(requireFromRepo.resolve('@modelcontextprotocol/server/stdio'));
const sharp = requireFromRepo('sharp');

const defaultHomeDir = os.homedir();
const logPath = process.env.FAKE_CUA_DRIVER_JSONL
  || path.join(defaultHomeDir, '.code-agent', 'fake-cua-driver.jsonl');
const stateFile = process.env.FAKE_CUA_DRIVER_STATE_FILE
  || path.join(defaultHomeDir, '.code-agent', 'fake-cua-driver-state.json');

function readDynamicState() {
  if (!stateFile || !existsSync(stateFile)) return null;
  try {
    return JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch {
    return null;
  }
}

function recordCall(toolName, args) {
  if (!logPath) return;
  mkdirSync(path.dirname(logPath), { recursive: true });
  const entry = {
    ts: Date.now(),
    iso: new Date().toISOString(),
    pid: process.pid,
    toolName,
    args: args ?? {},
  };
  appendFileSync(logPath, `${JSON.stringify(entry)}\n`, 'utf8');
}

const MUTATION_TOOLS = [
  'click',
  'double_click',
  'right_click',
  'set_value',
  'type_text',
  'press_key',
  'hotkey',
  'scroll',
  'drag',
];

const ALL_TOOLS = [
  'start_session',
  'end_session',
  'list_apps',
  'list_windows',
  'get_window_state',
  'zoom',
  ...MUTATION_TOOLS,
];

let observation = 0;
let listAppsCalls = 0;
let returnPressed = false;

const INDEXED_TREE_ROW = /^(\s*)-\s+\[(\d+)\]\s+(AX\w+)(?:\s+"((?:[^"\\]|\\.)*)")?(?:\s+=\s*"((?:[^"\\]|\\.)*)")?(?:\s+\(([^)]*)\))?/;

function parseTreeElements(treeMarkdown, snapshotId, bounds) {
  const elements = [];
  for (const row of treeMarkdown.split('\n')) {
    const m = INDEXED_TREE_ROW.exec(row);
    if (!m) continue;
    const [, indent, indexRaw, role, titleRaw, valueRaw, parenLabelRaw] = m;
    const elementIndex = Number(indexRaw);
    const depth = Math.floor(indent.length / 2);
    const label = (titleRaw ?? parenLabelRaw ?? '').trim();
    const isWindow = role === 'AXWindow';
    const element = {
      depth,
      element_index: elementIndex,
      element_token: `${snapshotId}:${elementIndex}`,
      frame: isWindow
        ? { x: bounds.x, y: bounds.y, w: bounds.width, h: bounds.height }
        : { x: bounds.x + 16, y: bounds.y + 20 + elements.length * 28, w: Math.max(40, bounds.width - 32), h: 24 },
      role,
      ...(label ? { label } : {}),
      ...(depth > 0 ? { enabled: true, parent_index: 0 } : {}),
      ...(valueRaw !== undefined ? { value: valueRaw } : {}),
    };
    elements.push(element);
  }
  return elements;
}

function isPlainReturnPressKey(args) {
  const key = typeof args?.key === 'string' ? args.key.trim().toLowerCase() : '';
  if (key !== 'return' && key !== 'enter') return false;
  const mods = args?.modifiers;
  return mods === undefined || mods === null || (Array.isArray(mods) && mods.length === 0);
}

function frame(state) {
  const width = state?.captureWidth ?? 200;
  const height = state?.captureHeight ?? 100;
  const scale = state?.scale ?? 1;
  return {
    width, height, scale,
    bounds: { x: 20, y: 40, width: width / scale, height: height / scale, ...state?.bounds },
  };
}

function pixels(state) {
  const { width, height } = frame(state);
  const data = Buffer.alloc(width * height * 3, 40);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 3;
      const base = (x * 3 + y * 2) % 96 + 32;
      data.fill(base, offset, offset + 3);
      const b = state?.brightRect;
      if (b && x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height) {
        data.fill(250, offset, offset + 3);
      }
    }
  }
  return sharp(data, { raw: { width, height, channels: 3 } });
}

function failed(text) {
  return { isError: true, content: [{ type: 'text', text }] };
}

const server = new Server(
  { name: 'cua-driver-fake', version: '0.14.2' },
  { capabilities: { tools: {} } },
);

// The optional AX fixture needs typed targets just like get_window_state.
// Without these declarations the model sends strings, which the host rejects.
function treeActionProperties(name) {
  if ((name !== 'click' && name !== 'press_key') || typeof readDynamicState()?.treeMarkdown !== 'string') return {};
  return {
    pid: { type: 'integer' },
    window_id: { type: 'integer' },
    ...(name === 'click' ? { element_index: { type: 'integer' } } : {}),
  };
}

server.setRequestHandler('tools/list', async () => ({
  tools: ALL_TOOLS.map((name) => ({
    name,
    description: name === 'get_window_state' ? 'Inspect a native window by PID and window ID. Use som for elements and screenshot bounds.' : `Fake cua-driver tool: ${name}`,
    inputSchema: {
      type: 'object',
      ...(name === 'get_window_state' ? {
        properties: {
          pid: { type: 'integer' },
          window_id: { type: 'integer' },
          capture_mode: { type: 'string', enum: ['ax', 'som', 'vision'] },
          include_screenshot: { type: 'boolean' },
        },
        required: ['pid', 'window_id'],
      } : { properties: treeActionProperties(name) }),
      additionalProperties: true,
    },
  })),
}));

server.setRequestHandler('tools/call', async (request) => {
  const toolName = String(request.params?.name ?? '');
  const args = (request.params?.arguments && typeof request.params.arguments === 'object')
    ? request.params.arguments
    : {};

  if (toolName === 'start_session' || toolName === 'end_session') {
    recordCall(toolName, args);
    const structured = { ok: true, session: args.session ?? null };
    return {
      content: [{ type: 'text', text: JSON.stringify(structured) }],
      structuredContent: structured,
    };
  }

  if (toolName === 'list_apps') {
    listAppsCalls += 1;
    recordCall(toolName, args);
    const dyn = readDynamicState();
    const active = Array.isArray(dyn?.activeSequence) && dyn.activeSequence.length > 0
      ? dyn.activeSequence[Math.min(listAppsCalls - 1, dyn.activeSequence.length - 1)]
      : dyn?.active;
    const app = {
      pid: 42,
      name: dyn?.appName ?? 'Notes',
      running: true,
      ...(typeof active === 'boolean' ? { active } : {}),
    };
    return {
      content: [{ type: 'text', text: 'Found one running app.' }],
      structuredContent: { apps: [app] },
    };
  }

  if (toolName === 'list_windows') {
    recordCall('list_windows', args);
    const dyn = readDynamicState();
    if (dyn?.listFailed) return failed('Window list unavailable');
    const structured = {
      windows: dyn?.windows ?? [
        {
          pid: 42,
          window_id: 7,
          app_name: 'Notes',
          title: dyn?.windowTitle ?? (observation === 0 ? 'Notes Sign In' : 'Weekly report'),
          is_on_screen: true,
          on_current_space: true,
          z_index: 4,
          bounds: frame(dyn).bounds,
        },
      ],
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(structured) }],
      structuredContent: structured,
    };
  }

  if (toolName === 'get_window_state') {
    observation += 1;
    recordCall('get_window_state', { ...args, _observationSeq: observation });
    const dyn = readDynamicState();
    const phase = dyn?.phase ?? (observation > 1 ? 'unlocked' : 'login_dialog');
    const elements = phase === 'login_dialog'
      ? [
          {
            element_index: 1,
            element_token: `token-${observation}-1`,
            role: 'AXStaticText',
            label: 'iCloud Sign-In Dialog — Verification required before editing Notes',
            frame: { x: 10, y: 10, w: 180, h: 24 },
          },
          {
            element_index: 2,
            element_token: `token-${observation}-2`,
            role: 'AXButton',
            label: 'Sign in',
            frame: { x: 10, y: 40, w: 80, h: 24 },
          },
        ]
      : [
          {
            element_index: 1,
            element_token: `token-${observation}-1`,
            role: 'AXTextArea',
            label: 'Weekly report body',
            value: dyn?.noteBody ?? '',
            frame: { x: 10, y: 10, w: 180, h: 70 },
          },
          {
            element_index: 2,
            element_token: `token-${observation}-2`,
            role: 'AXButton',
            label: 'Continue after login',
            frame: { x: 10, y: 82, w: 120, h: 16 },
          },
        ];
    const { width, height, scale, bounds } = frame(dyn);
    const resize = Math.min(1, 1568 / Math.max(width, height));
    const screenshotWidth = Math.round(width * resize);
    const screenshotHeight = Math.round(height * resize);
    if (typeof dyn?.treeMarkdown === 'string') {
      const activeTree = returnPressed && typeof dyn?.treeMarkdownAfterReturn === 'string'
        ? dyn.treeMarkdownAfterReturn
        : dyn.treeMarkdown;
      const treeWithNewline = activeTree.endsWith('\n') ? activeTree : `${activeTree}\n`;
      const snapshotId = `s${String(observation).padStart(8, '0')}`;
      const pid = typeof args.pid === 'number' ? args.pid : (dyn.windows?.[0]?.pid ?? 42);
      const windowId = typeof args.window_id === 'number' ? args.window_id : (dyn.windows?.[0]?.window_id ?? 7);
      const parsedElements = Array.isArray(dyn.elements) ? dyn.elements : parseTreeElements(treeWithNewline, snapshotId, bounds);
      const structured = {
        element_count: parsedElements.length,
        elements: parsedElements,
        pid,
        snapshot_id: snapshotId,
        tree_markdown: treeWithNewline,
        window_id: windowId,
        screenshot_width: screenshotWidth,
        screenshot_height: screenshotHeight,
        screenshot_scale: scale,
        ...(dyn?.noBounds || args.include_screenshot === false || args.capture_mode === 'ax' ? {} : { window_bounds: bounds }),
      };
      const content = [{
        type: 'text',
        text: `window_id=${windowId} pid=${pid} elements=${parsedElements.length}\n\n${treeWithNewline}`,
      }];
      if (!dyn?.snapshotImageMissing && args.include_screenshot !== false && args.capture_mode !== 'ax') {
        const png = await pixels(dyn).resize(screenshotWidth, screenshotHeight).png().toBuffer();
        content.push({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' });
      }
      return { content, structuredContent: structured };
    }
    const structured = {
      snapshot_id: `snapshot-${observation}`,
      screenshot_width: screenshotWidth,
      screenshot_height: screenshotHeight,
      screenshot_scale: scale,
      ...(dyn?.noBounds || args.include_screenshot === false || args.capture_mode === 'ax' ? {} : { window_bounds: bounds }),
      elements: dyn?.elements ?? elements,
    };
    const content = [{ type: 'text', text: JSON.stringify(structured) }];
    if (!dyn?.snapshotImageMissing && args.include_screenshot !== false && args.capture_mode !== 'ax') {
      const png = await pixels(dyn).resize(screenshotWidth, screenshotHeight).png().toBuffer();
      content.push({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' });
    }
    return { content, structuredContent: structured };
  }

  if (toolName === 'zoom') {
    recordCall(toolName, args);
    const dyn = readDynamicState();
    if (dyn?.zoomDelay) await delay(dyn.zoomDelay);
    if (dyn?.zoomFailed) return failed('Capture unavailable');
    if (dyn?.zoomImageMissing) return { content: [{ type: 'text', text: 'No image' }] };
    const { width, height } = frame(dyn);
    const cropAxis = (lo, hi, limit) => {
      const pad = Math.max(1, hi - lo) * 0.20;
      const start = Math.floor(Math.max(0, lo - pad));
      return [start, Math.floor(Math.min(limit, hi + pad)) - start];
    };
    const [left, w] = cropAxis(args.x1, args.x2, width);
    const [top, h] = cropAxis(args.y1, args.y2, height);
    const jpeg = await pixels(dyn).extract({ left, top, width: w, height: h }).jpeg().toBuffer();
    return {
      structuredContent: { width: w, height: h, format: 'jpeg' },
      content: [{ type: 'image', data: jpeg.toString('base64'), mimeType: 'image/jpeg' }],
    };
  }

  if (MUTATION_TOOLS.includes(toolName)) {
    recordCall(toolName, args);
    if (toolName === 'press_key' && isPlainReturnPressKey(args)) {
      returnPressed = true;
    }
    // Same reply as cua-driver 0.14.2 for an Electron window.
    if (toolName === 'scroll' && readDynamicState()?.backgroundScrollRefused && args.delivery_mode !== 'foreground') {
      return {
        isError: true,
        content: [{ type: 'text', text: 'Background scroll is unavailable for Electron/Chromium windows on macOS.' }],
        structuredContent: { code: 'background_unavailable' },
      };
    }
    return {
      content: [{ type: 'text', text: 'ok' }],
      structuredContent: { ok: true, tool: toolName },
    };
  }

  recordCall(`unknown:${toolName}`, args);
  return {
    isError: true,
    content: [{ type: 'text', text: `Unknown tool: ${toolName}` }],
  };
});

serveStdio(() => server);
