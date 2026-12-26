import type { BrowserInteractionStep } from '@shared/contract/browserInteraction';

const demoHtmlZh = `<!doctype html>
<html><head><meta charset="utf-8"><title>in-app demo</title>
<style>
  body { font-family: -apple-system, sans-serif; padding: 24px; background: #0f172a; color: #e2e8f0; }
  button { padding: 8px 16px; font-size: 14px; cursor: pointer; border-radius: 6px; border: 1px solid #334155; background: #1e293b; color: #e2e8f0; }
  button:hover { background: #334155; }
  #msg { margin-top: 16px; padding: 12px; border-radius: 6px; background: #14532d; color: #bbf7d0; display: none; }
  input { padding: 8px; border-radius: 4px; border: 1px solid #334155; background: #1e293b; color: #e2e8f0; margin-right: 8px; }
  .row { margin-top: 16px; }
</style>
</head>
<body>
  <h2 style="margin-top:0">In-App Validation Demo</h2>
  <div class="row">
    <button id="toggle">Toggle</button>
    <div id="msg">已切换为可见</div>
  </div>
  <div class="row">
    <input id="name" placeholder="输入姓名" />
    <button id="greet">问好</button>
    <div id="greeting" style="margin-top:8px;"></div>
  </div>
  <script>
    const nameField = document.getElementById('name');
    nameField.addEventListener('click', () => nameField.focus());
    document.getElementById('toggle').addEventListener('click', () => {
      const msg = document.getElementById('msg');
      msg.style.display = msg.style.display === 'block' ? 'none' : 'block';
    });
    document.getElementById('greet').addEventListener('click', () => {
      const name = nameField.value;
      document.getElementById('greeting').textContent = name ? '你好, ' + name + '!' : '请先输入姓名';
    });
  </script>
</body></html>
`;

const demoStepsZh: BrowserInteractionStep[] = [
  {
    label: '点切换按钮',
    action: { type: 'click-selector', selector: '#toggle' },
    expect: { textVisible: '已切换为可见', timeoutMs: 1500 },
  },
  {
    label: '再点切换按钮（隐藏）',
    action: { type: 'click-selector', selector: '#toggle' },
    expect: { textHidden: '已切换为可见', timeoutMs: 1500 },
  },
  {
    label: '点输入框',
    action: { type: 'click-selector', selector: '#name' },
  },
  {
    label: '输入姓名',
    action: { type: 'type', text: '测试用户' },
  },
  {
    label: '点问好按钮',
    action: { type: 'click-selector', selector: '#greet' },
    expect: { textVisible: '你好, 测试用户!', timeoutMs: 1500 },
  },
];

const demoHtmlEn = `<!doctype html>
<html><head><meta charset="utf-8"><title>in-app demo</title>
<style>
  body { font-family: -apple-system, sans-serif; padding: 24px; background: #0f172a; color: #e2e8f0; }
  button { padding: 8px 16px; font-size: 14px; cursor: pointer; border-radius: 6px; border: 1px solid #334155; background: #1e293b; color: #e2e8f0; }
  button:hover { background: #334155; }
  #msg { margin-top: 16px; padding: 12px; border-radius: 6px; background: #14532d; color: #bbf7d0; display: none; }
  input { padding: 8px; border-radius: 4px; border: 1px solid #334155; background: #1e293b; color: #e2e8f0; margin-right: 8px; }
  .row { margin-top: 16px; }
</style>
</head>
<body>
  <h2 style="margin-top:0">In-App Validation Demo</h2>
  <div class="row">
    <button id="toggle">Toggle</button>
    <div id="msg">Now visible</div>
  </div>
  <div class="row">
    <input id="name" placeholder="Enter name" />
    <button id="greet">Greet</button>
    <div id="greeting" style="margin-top:8px;"></div>
  </div>
  <script>
    const nameField = document.getElementById('name');
    nameField.addEventListener('click', () => nameField.focus());
    document.getElementById('toggle').addEventListener('click', () => {
      const msg = document.getElementById('msg');
      msg.style.display = msg.style.display === 'block' ? 'none' : 'block';
    });
    document.getElementById('greet').addEventListener('click', () => {
      const name = nameField.value;
      document.getElementById('greeting').textContent = name ? 'Hello, ' + name + '!' : 'Please enter a name first';
    });
  </script>
</body></html>
`;

const demoStepsEn: BrowserInteractionStep[] = [
  {
    label: 'Click toggle button',
    action: { type: 'click-selector', selector: '#toggle' },
    expect: { textVisible: 'Now visible', timeoutMs: 1500 },
  },
  {
    label: 'Click toggle button again (hide)',
    action: { type: 'click-selector', selector: '#toggle' },
    expect: { textHidden: 'Now visible', timeoutMs: 1500 },
  },
  {
    label: 'Click name input',
    action: { type: 'click-selector', selector: '#name' },
  },
  {
    label: 'Type name',
    action: { type: 'type', text: 'Test User' },
  },
  {
    label: 'Click greet button',
    action: { type: 'click-selector', selector: '#greet' },
    expect: { textVisible: 'Hello, Test User!', timeoutMs: 1500 },
  },
];

const validationZh = {
  backToChat: '返回对话',
  loadDemo: '载入 Demo',
  reload: '重载',
  run: '运行脚本',
  running: '运行中…',
  ipcDriven: 'IPC 驱动中',
  heldTitle: '收到新的验证请求',
  heldBody: '你手动修改过当前内容，加载新请求会覆盖这些编辑。',
  loadRequest: '加载新请求',
  keepEditing: '保留当前编辑',
  requestDeclined: '用户选择保留当前编辑，该请求未执行。',
  emptyHint: '点「运行脚本」开始验证。',
  emptySchemaTitle: 'Step 脚本格式示例：',
  emptySchemaExample: '[\n  {\n    "label": "点按钮",\n    "action": { "type": "click-selector", "selector": "#ok" },\n    "expect": { "textVisible": "完成", "timeoutMs": 1500 }\n  }\n]',
  iframePreviewLabel: 'iframe 预览（沙箱）',
  htmlSourceLabel: 'HTML 源码',
  stepsLabel: 'Step 脚本（JSON）',
  passedBadge: '{passed}/{total} 通过',
  stepsInvalidJson: 'JSON 解析失败：{message}',
  failedSummary: '{n} 个失败（已置顶）',
  allPassedSummary: '全部通过',
  iframeNotReady: 'iframe 还没加载完，再等等。',
  demoHtml: demoHtmlZh,
  demoSteps: demoStepsZh,
};

const validationEn: typeof validationZh = {
  backToChat: 'Back to chat',
  loadDemo: 'Load demo',
  reload: 'Reload',
  run: 'Run script',
  running: 'Running…',
  ipcDriven: 'IPC driven',
  heldTitle: 'New validation request received',
  heldBody: 'You have manual edits. Loading the new request will overwrite them.',
  loadRequest: 'Load new request',
  keepEditing: 'Keep my edits',
  requestDeclined: 'The user kept their edits; this request was not executed.',
  emptyHint: 'Press "Run script" to start validation.',
  emptySchemaTitle: 'Step script format example:',
  emptySchemaExample: '[\n  {\n    "label": "Click button",\n    "action": { "type": "click-selector", "selector": "#ok" },\n    "expect": { "textVisible": "Done", "timeoutMs": 1500 }\n  }\n]',
  iframePreviewLabel: 'iframe preview (sandboxed)',
  htmlSourceLabel: 'HTML source',
  stepsLabel: 'Step script (JSON)',
  passedBadge: '{passed}/{total} passed',
  stepsInvalidJson: 'Invalid JSON: {message}',
  failedSummary: '{n} failed (pinned to top)',
  allPassedSummary: 'All passed',
  iframeNotReady: 'The iframe is still loading, please wait.',
  demoHtml: demoHtmlEn,
  demoSteps: demoStepsEn,
};

export const inAppValidationZh = { inAppValidation: validationZh };
export const inAppValidationEn = { inAppValidation: validationEn };
