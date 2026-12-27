// 实时预览框（LivePreviewFrame）与样式微调面板（TweakPanel）的文案。
// 独立域文件，避免拉长 chatTranscript.ts / zh.ts / en.ts。

const frameZh = {
  bridgeConnected: 'Bridge connected',
  bridgeWaiting: 'Waiting for bridge...',
  selectedBadge: 'selected',
  openSourceTitle: '在编辑器打开并跳转到该行（需 workingDirectory 设为项目根）',
  openSource: '跳转源码',
  clearSelection: '清除',
  feedbackPlaceholder: '这里改成…（针对选中元素的反馈，回车发送）',
  sendFeedbackTitle: '把反馈发给 agent，针对选中元素定向修改',
  sending: '发送中',
  send: '发送',
  cspMissingFrameSrc: 'frame-src 未在 meta CSP 中',
  cspNoMeta: 'meta CSP 未注入（可能通过 HTTP header）',
  errBridgeNotReady:
    'iframe 加载完成但 bridge 未报 ready —— 可能 spike-app 未装 vite-plugin-code-agent-bridge，或 bridge runtime 未注入',
  errFrameNotLoaded:
    'iframe 未能加载 —— 检查：1) spike-app dev server 在否 2) Tauri CSP frame-src 是否允许 localhost 3) 端口是否正确',
  errSourceNotFound: 'bridge 源码定位失败：{relative} 不存在',
  errSourceDenied: 'bridge 源码定位被拒绝：{detail}',
  errInvalidDevServerUrl: 'dev server URL 无效，无法发送 bridge ping',
  errIframeOnError: 'iframe onError 触发（可能 CSP 拒绝、URL 错误、或跨域阻塞）',
  tweak: {
    expandTitle: '展开 Tweak 面板',
    collapse: '收起',
    noClassName:
      '元素无 className 属性。Tweak 面板只能在已有 className 字面量的元素上工作。 先给元素加 {attr} 后再选中。',
    noClassNameAttr: 'className=""',
    errExpression: 'className 是表达式（cn/三元等），需走 visual_edit',
  },
};

const frameEn: typeof frameZh = {
  bridgeConnected: 'Preview connected',
  bridgeWaiting: 'Waiting for preview connection…',
  selectedBadge: 'Selected',
  openSourceTitle: 'Open the source file at this line in the editor',
  openSource: 'Open source code',
  clearSelection: 'Clear',
  feedbackPlaceholder: 'Describe what to change for this element, then press Enter',
  sendFeedbackTitle: 'Send this change request for the selected element',
  sending: 'Sending',
  send: 'Send',
  cspMissingFrameSrc: 'frame-src is not set in the page meta CSP',
  cspNoMeta: 'No meta CSP found (may be set via HTTP header)',
  errBridgeNotReady:
    'The preview loaded, but the page bridge did not connect — check that the preview bridge is installed and active in this project',
  errFrameNotLoaded:
    'The preview failed to load — check that the local dev server is running, localhost is allowed by the security policy, and the port is correct',
  errSourceNotFound: 'Could not locate the source file: {relative} does not exist',
  errSourceDenied: 'Could not locate the source file: {detail}',
  errInvalidDevServerUrl: 'Invalid dev server URL; cannot check the preview connection',
  errIframeOnError: 'The preview frame failed to load (blocked by security policy, invalid URL, or cross-origin restriction)',
  tweak: {
    expandTitle: 'Expand Tweak panel',
    collapse: 'Collapse',
    noClassName:
      'This element has no className attribute. The Tweak panel only works on elements with a plain className string. Add {attr} first, then select the element again.',
    noClassNameAttr: 'className="text-base"',
    errExpression:
      'This element uses dynamic styles. Describe the change you want in the feedback box above instead.',
  },
};

export const livePreviewFrameZh = { livePreviewFrame: frameZh };
export const livePreviewFrameEn = { livePreviewFrame: frameEn };
