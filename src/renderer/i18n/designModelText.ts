// 模型输入与返回给 agent 的协议文本（Trap 1 & Trap 2）。
// 两套界面语言共用同一份字节：不随 UI 语言翻译，避免改动模型提示词分布或把 host 中文包裹句拆成半中半英。

export const DESIGN_MODEL_TONE_OPTIONS = [
  '编辑风',
  '专业',
  '活泼',
  '极简',
  '大胆',
  '温暖',
  '科技感',
  '严肃',
] as const;

export const DESIGN_MODEL_SURFACE_LABELS = {
  brand: 'Brand-led（营销 / 落地页 / 作品集——设计本身就是产品）',
  product: 'Product-led（应用 UI / 仪表盘 / 工具——设计服务于产品）',
} as const;

export const DESIGN_MODEL_CONTEXT = {
  header: '设计上下文（每个视觉决策都要遵守）：',
  brandColorLine: (brandColor: string): string =>
    `- 品牌色锚点: ${brandColor} —— 围绕它组织配色；不要回退到紫→蓝的 AI 默认渐变。`,
  toneLine: (tones: readonly string[]): string => `- 语气: ${tones.join('、')}`,
  antiAiLine:
    '- 规避通用 AI 痕迹：米/沙色默认底、紫→蓝渐变、弹跳/橡皮筋缓动、嵌套卡片、彩底灰字。' +
    '校验文字对比度，并提供 prefers-reduced-motion 兜底。',
} as const;

export const DESIGN_MODEL_PROTOTYPE_PROMPT = {
  intro: '请构建一个可交互的 HTML 原型。',
  reservedPathLine: (reservedPath: string): string => `预留原型文件路径：${reservedPath}`,
  hardRulesHeader: '硬性规则：',
  ruleSingleFile: (reservedPath: string): string =>
    `- 在 \`${reservedPath}\` 产出一个完整、独立的单文件 HTML 文档；按需创建父目录。`,
  ruleIncremental:
    '- 分步增量构建：先用 Write 写一个最小可用骨架（doctype、head、空 body），' +
    '再用若干次 Edit 逐段把 hero、内容、样式、脚本补全。每次写入控制在约 1500 字符' +
    '以内的小块——不要试图在一次 Write 里塞进整页 HTML，过大的工具入参会在流式中途中断。',
  ruleOnlyFile: '- 本回合只操作这一个文件，不要创建或修改其他文件。',
  ruleRawHtml: '- 文件内容必须是 raw HTML——不要 markdown 围栏、不要在文件内写说明。',
  ruleRealTags:
    '- 任何 HTML 标签都写成真实标签，禁止用转义实体（如 &lt;nav&gt;）或把标签当可见文本，' +
    '否则会在页面上显示成原始代码。导航 / 页头这类结构要在同一次 Edit 内把开闭标签成对写完，' +
    '不要跨多次 Edit 把一个元素切成半截，避免预览在中途渲染出未闭合的原始标记残影。',
  rulePlaceholderImg:
    '- 需要配图 / 头像 / 封面 / 缩略图时，用真实占位图，不要灰色空框：' +
    '`<img src="https://picsum.photos/seed/{desc}/{w}/{h}">`——{desc} 换成描述内容的英文 slug（如 ' +
    '`office-team`）、{w}/{h} 换成像素宽高（如 `800/600`），并写贴切的 alt。禁止用灰色空 div、' +
    '`background:#ccc` / `bg-gray-200` 这类纯色块或 via.placeholder.com / dummyimage.com 等灰图床充当图片。',
  ruleClosing: '- 以文档的 `</html>` 收尾，然后用一段话总结你实现了哪些交互。',
  requirementHeader: '需求：',
} as const;

export const DESIGN_MODEL_CONTINUE_EDIT_PROMPT = {
  intro: '在现有 HTML 原型上做局部修改，不要重写整页。',
  fileLine: (reservedPath: string): string => `原型文件：${reservedPath}`,
  hardRulesHeader: '硬性规则：',
  ruleMinimalEdit: (reservedPath: string): string =>
    `- 用 Edit 工具对 \`${reservedPath}\` 做最小必要的局部修改，保持页面其余部分不变。`,
  ruleOnlyFile: '- 本回合只操作这一个文件，不要新建或修改其他文件。',
  ruleRawHtml: '- 文件内容保持 raw HTML，仍以 `</html>` 收尾。',
  targetHeader: '目标元素（用户在预览里圈选的，优先改它）：',
  selectorLine: (selector: string): string => `- CSS 选择器：${selector}`,
  tagLine: (tag: string): string => `- 标签：<${tag}>`,
  textLine: (text: string): string => `- 文案：「${text}」`,
  instructionHeader: '修改要求：',
} as const;

export const DESIGN_MODEL_IMAGE_PROMPT = {
  outputLabels: {
    mockup: 'UI 设计稿',
    infographic: '信息图',
  },
  brandColorPart: (brandColor: string): string => `主色调 ${brandColor}`,
  tonePart: (tones: readonly string[]): string => `风格：${tones.join('、')}`,
  brandSurfacePart: '品牌主导视觉',
  infographicLayoutPart: '信息图排版，层次清晰',
  mockupLayoutPart: 'UI 设计稿',
  partSeparator: '，',
} as const;

export const DESIGN_MODEL_SELECTION_HINT = {
  header: (count: number): string => `当前画布选中 ${count} 个对象：`,
  footer: '这次生成/修改应优先围绕上述选中对象，不要让模型只靠用户口头描述猜目标。',
} as const;

export const AGENT_DESIGN_REMINDER_MODEL = {
  designBriefIntro: '当前会话已锁定 design brief，按此结构化 JSON 直接出 artifact。',
  referenceScreenshotHint:
    '用户选择「匹配参考截图」模式：请查看用户在本轮附带的参考截图，从图中提取配色/字体/版式/间距并尽力复刻，而不是套用预设方向。',
  acceptanceContractIntro:
    '当前 turn 携带验收/约束契约：这是给 agent 收敛产物的隐藏意图，用于自检、QA 修复和 handoff，不要把它当成给用户看的开发规格。',
} as const;

export const AGENT_CANVAS_REPLIES_MODEL = {
  proposalApplyInternalError: '画布应用内部错误',
  proposalSessionMismatch: '画布当前不属于该会话，提议被隔离拒绝',
  proposalDirectApplyFailed: '画布免批落地失败',
  autonomySessionMismatch: '画布当前不属于该会话，自主信封请求被隔离拒绝',
  videoNotDesignSession: '当前不在设计画布会话，已隔离拒绝',
  videoBaseNodeNotFound: '找不到底图节点（baseNodeId）',
  videoResolveDirFailed: '无法解析设计目录',
  videoFailed: '出视频失败',
  videoCanvasSwitched: '画布已切换，已放弃落地',
} as const;
