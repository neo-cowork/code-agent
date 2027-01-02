import type {
  SurfaceEvidenceKindV1,
  SurfaceExecutionControlV1,
  SurfaceSessionStateV1,
} from '@shared/contract/surfaceExecution';
import { outcomeWordsEn, outcomeWordsZh } from './outcomeWords';
import type { PluralTemplates } from './interpolate';

type SurfacePhaseV1 = 'prepare' | 'observe' | 'act' | 'verify' | 'human' | 'recover' | 'artifact' | 'cleanup';
type SurfaceEventStatusV1 = 'queued' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'ambiguous' | 'cancelled';

export interface SurfaceExecutionTranslationsV1 {
  countdown: { click: string; step: string; hint: string };
  emergencyStop: { hint: string; stopped: string };
  panel: {
    /** 面板标题按会话所在的面命名：只有电脑 / 只有浏览器 / 两者都有。 */
    label: Record<'computer' | 'browser' | 'mixed', string>;
    sessionCount: PluralTemplates;
    native: string;
    compatibility: string;
  };
  surface: Record<'browser' | 'computer', string>;
  provider: Record<'managed' | 'relay' | 'computer' | 'other', string>;
  state: Record<SurfaceSessionStateV1, string>;
  target: {
    browser: string;
    computer: string;
    unavailable: string;
  };
  controller: {
    label: string;
    agent: string;
    human: string;
    archive: string;
  };
  isolation: {
    label: string;
    managed: string;
    relay: string;
    computer: string;
    other: string;
  };
  timing: {
    elapsed: string;
    ended: string;
    heartbeat: string;
    justNow: string;
    minutes: PluralTemplates;
    hours: PluralTemplates;
  };
  permission: {
    title: string;
    grantActive: string;
    grantConsumed: string;
    grantRevoked: string;
    grantExpired: string;
    grantNone: string;
    capabilities: string;
    actionScope: PluralTemplates;
    dataScope: PluralTemplates;
    expires: string;
    readonly: string;
    capability: Record<'observe' | 'input' | 'navigate' | 'file' | 'secret' | 'destructive', string>;
  };
  timeline: {
    title: string;
    empty: string;
    findings: string;
    phase: Record<SurfacePhaseV1, string>;
    status: Record<SurfaceEventStatusV1, string>;
    verdict: Record<'pass' | 'partial' | 'fail' | 'inconclusive' | 'not_requested', string>;
  };
  evidence: {
    title: string;
    empty: string;
    kind: Record<SurfaceEvidenceKindV1, string>;
    source: Record<'browser' | 'computer' | 'compat', string>;
    assetReady: string;
    previewLoading: string;
    previewUnavailable: string;
    previewExpand: string;
    previewCollapse: string;
    captureSource: string;
    captureViewport: string;
    capturedAt: string;
    capture: string;
    analysis: string;
    verification: string;
    captureState: Record<'captured' | 'unavailable' | 'blocked', string>;
    analysisState: Record<'not_requested' | 'analyzing' | 'analyzed' | 'failed', string>;
    analysisIncomplete: string;
    verificationState: Record<'not_requested' | 'verified' | 'rejected' | 'inconclusive', string>;
    checklist: string;
    checklistState: Record<'passed' | 'failed' | 'inconclusive' | 'not_checked', string>;
    redaction: Record<'clean' | 'redacted' | 'blocked', string>;
  };
  resources: {
    outputs: string;
    evidence: string;
    sources: string;
    emptyOutputs: string;
    emptySources: string;
    readonlySource: string;
    openOutput: string;
    closeOutput: string;
    loadingOutput: string;
    unavailableOutput: string;
    readonlyOutput: string;
    truncatedOutput: string;
    outputKind: Record<'artifact' | 'file' | 'download' | 'trace', string>;
  };
  takeover: {
    title: string;
    description: string;
    waitingTitle: string;
    stoppedTitle: string;
    done: string;
  };
  activity: Record<'expand' | 'collapse' | 'review' | 'challenge' | 'private' | 'empty' | 'expired' | 'chrome' | 'managed'
    | 'focus' | 'focusFailed' | 'navigationFailed' | 'goal' | 'history' | 'approval' | 'other' | 'preview', string>;
  compact: {
    active: string;
    completed: string;
    failed: string;
    paused: string;
    open: string;
  };
  terminal: {
    /** 终态留影 / 摘要卡上的「已结束」角标 */
    badge: string;
    /** 浏览器正常结束，但它所属的任务没有做完 */
    unfinished: string;
    /** 置灰留影帧的 alt 文本 */
    frameAlt: string;
    /** 摘要卡：会话没报标题时的兜底 */
    untitled: string;
    /** 摘要卡：用时行（{time} 为已格式化的时长） */
    duration: string;
    durationSeconds: string;
    durationMinutes: string;
    durationHours: string;
  };
  recovery: {
    title: string;
    description: string;
  };
  resumeState: {
    exportFailed: string;
    importFailed: string;
  };
  controls: {
    label: string;
    readonly: string;
    unavailable: string;
    pending: string;
    failed: string;
    action: Record<Exclude<SurfaceExecutionControlV1, 'skip'>, string>;
    hint: Record<Exclude<SurfaceExecutionControlV1, 'skip'>, string>;
  };
  fallback: {
    stage: string;
    evidence: string;
    output: string;
    source: string;
  };
  /**
   * host 写死的系统句（英文 / 内部动作 ID），渲染时按原句换成本地化文案，存量事件同样生效；
   * 事件本身原样保留。{action} 是步骤行同一套动作名，{app} 是事件里记录的应用名。
   */
  stock: {
    isolatedBrowserReady: string;
    personalBrowserReady: string;
    sessionEnded: string;
    sessionEnding: string;
    cleanupFailed: string;
    observedWindow: string;
    observedTab: string;
    observedAfterInput: string;
    continuedFromCheckpoint: string;
    inputLock: Record<
      'acquired' | 'refreshed' | 'unavailable' | 'released' | 'alreadyReleased' | 'releaseRejected' | 'recovered' | 'recoveryFailed',
      string
    >;
    action: Record<'running' | 'succeeded' | 'failed' | 'ambiguous' | 'delivered_unverified' | 'unsupported', string>;
    output: string;
    evidenceSummary: Record<'blocked' | 'verified' | 'rejected' | 'inconclusive' | 'analyzed' | 'captured' | 'missing', string>;
    checklist: Record<'delivery' | 'verification' | 'redaction', string>;
    checklistRetry: string;
  };
  replay: {
    title: string;
    play: string;
    pause: string;
    prev: string;
    next: string;
    speed: string;
    scrubberLabel: string;
    stepOf: string;
    stepMarker: string;
    durationBadge: string;
    skippedSensitive: string;
    frameAlt: string;
    frameUnavailable: string;
    frameRedacted: string;
    frameLoading: string;
    verification: Record<'captured' | 'verified' | 'failed', string>;
  };
}

export const surfaceExecutionZh: SurfaceExecutionTranslationsV1 = {
  countdown: {
    click: '{n} 秒后点「{label}」',
    step: '{n} 秒后继续这一步',
    hint: '按 Esc 或移动鼠标取消',
  },
  emergencyStop: { hint: '连按两次 Esc 停止', stopped: '已停下，电脑交还给你' },
  panel: {
    label: { computer: '电脑操作', browser: '浏览器操作', mixed: '电脑与浏览器操作' },
    sessionCount: { one: '{count} 个执行会话', other: '{count} 个执行会话' },
    native: '实时执行账本',
    compatibility: '历史兼容记录',
  },
  surface: { browser: '浏览器', computer: '电脑' },
  provider: { managed: '托管浏览器', relay: '授权标签页', computer: '本机电脑', other: '交互环境' },
  state: {
    preparing: '准备中',
    waiting_permission: '等待授权',
    running: '执行中',
    waiting_human: '等待你操作',
    paused: '已暂停',
    stopping: '正在停止',
    completed: outcomeWordsZh.outcomeWords.completed.timeline.label,
    failed: outcomeWordsZh.outcomeWords['failed-tool'].timeline.label,
  },
  target: { browser: '当前页面', computer: '当前窗口', unavailable: '目标尚未就绪' },
  controller: { label: '当前控制者', agent: 'Neo', human: '你', archive: '只读记录' },
  isolation: {
    label: '隔离边界',
    managed: '本次会话独立环境',
    relay: '仅限已授权标签页',
    computer: '仅限当前应用窗口',
    other: '仅限本次执行目标',
  },
  timing: {
    elapsed: '已运行 {time}',
    ended: '用时 {time}',
    heartbeat: '最近更新 {time}',
    justNow: '刚刚',
    minutes: { one: '{count} 分钟前', other: '{count} 分钟前' },
    hours: { one: '{count} 小时前', other: '{count} 小时前' },
  },
  permission: {
    title: '权限范围',
    grantActive: '授权有效',
    grantConsumed: '授权已使用',
    grantRevoked: '授权已撤销',
    grantExpired: '授权已过期',
    grantNone: '未授予操作权限',
    capabilities: '能力',
    actionScope: { one: '{count} 类允许动作', other: '{count} 类允许动作' },
    dataScope: { one: '{count} 个数据范围', other: '{count} 个数据范围' },
    expires: '到期 {time}',
    readonly: '历史记录不会恢复旧授权；续跑会创建新的受控执行',
    capability: {
      observe: '观察',
      input: '输入',
      navigate: '导航',
      file: '文件',
      secret: '敏感信息',
      destructive: '高风险操作',
    },
  },
  timeline: {
    title: '执行时间线',
    empty: '还没有可展示的执行节点',
    findings: '判断',
    phase: {
      prepare: '准备',
      observe: '观察',
      act: '操作',
      verify: '验证',
      human: '接管',
      recover: '恢复',
      artifact: '产物',
      cleanup: '清理',
    },
    status: {
      queued: '排队中',
      running: '进行中',
      waiting: '等待中',
      succeeded: outcomeWordsZh.outcomeWords.completed.timeline.label,
      failed: outcomeWordsZh.outcomeWords['failed-tool'].timeline.label,
      ambiguous: '结果待确认',
      cancelled: outcomeWordsZh.outcomeWords['cancelled-by-user'].timeline.label,
    },
    verdict: {
      pass: '通过',
      partial: '部分符合',
      fail: '未通过',
      inconclusive: '无法确认',
      not_requested: '尚未验证',
    },
  },
  evidence: {
    title: '证据',
    empty: '还没有持久证据',
    kind: {
      screenshot: '截图',
      dom: '页面结构',
      a11y: '可访问性结构',
      ax: '应用结构',
      window: '窗口状态',
      network: '网络记录',
      console: '控制台记录',
    },
    source: { browser: '浏览器', computer: '电脑', compat: '历史记录' },
    assetReady: '原始证据已保存',
    previewLoading: '正在读取证据画面…',
    previewUnavailable: '证据画面不可用，记录仍已保留',
    previewExpand: '放大查看证据',
    previewCollapse: '收起证据',
    captureSource: '采集对象',
    captureViewport: '画面尺寸',
    capturedAt: '采集于 {time}',
    capture: '采集',
    analysis: '读取',
    verification: '验证',
    captureState: { captured: '已采集', unavailable: '不可用', blocked: '已阻断' },
    analysisState: {
      not_requested: '未读取',
      analyzing: '读取中',
      analyzed: '已读取',
      failed: '读取失败',
    },
    analysisIncomplete: '读取记录不完整',
    verificationState: {
      not_requested: '未验证',
      verified: '已通过',
      rejected: '未通过',
      inconclusive: '无法确认',
    },
    checklist: '检查项',
    checklistState: {
      passed: '通过',
      failed: outcomeWordsZh.outcomeWords['failed-tool'].badge.label,
      inconclusive: '待确认',
      not_checked: '未检查',
    },
    redaction: { clean: '无敏感内容', redacted: '已脱敏', blocked: '敏感内容已阻断' },
  },
  resources: {
    outputs: '产物',
    evidence: '证据',
    sources: '来源',
    emptyOutputs: '暂无产物',
    emptySources: '暂无可展示来源',
    readonlySource: '只读来源',
    openOutput: '打开产物',
    closeOutput: '收起产物',
    loadingOutput: '正在读取…',
    unavailableOutput: '产物不可用',
    readonlyOutput: '只读记录',
    truncatedOutput: '内容较长，这里仅展示安全预览。',
    outputKind: { artifact: '产物', file: '文件', download: '下载', trace: '执行记录' },
  },
  takeover: { title: '需要你接管', description: 'Neo 已释放输入控制。完成操作后可继续执行。', waitingTitle: 'Neo 在等你', stoppedTitle: 'Neo 已停下，在等你', done: '好了' },
  activity: {
    navigationFailed: '页面未能加载，请检查网址或网络连接。',
    challenge: '页面需要登录或验证身份，请接管后在原页完成。',
    expand: '展开', collapse: '收起现场', review: '核对页面', private: '已隐藏预览。请在原页面完成操作，再交还给 Neo。',
    empty: '暂时没有当前页面的画面', expired: '画面已过期，等待更新', chrome: '你的 Chrome', managed: 'Neo 托管浏览器',
    focus: '定位原标签页', focusFailed: '无法定位，请在 Chrome 中切换到已授权的原标签页。',
    goal: '查看网页内容', history: '操作记录', approval: '请核对页面，在确认请求中单独决定是否允许。',
    other: '当前正在显示另一项任务的画面', preview: '当前网页预览',
  },
  compact: { active: '正在操作 {target}', completed: '已结束', failed: '已失败', paused: '已暂停', open: '在右栏查看浏览器现场' },
  terminal: {
    badge: '已结束',
    unfinished: '没有完成',
    frameAlt: 'Neo 结束操作前的最后一帧画面',
    untitled: '未命名页面',
    duration: '用时 {time}',
    durationSeconds: '{count} 秒',
    durationMinutes: '{count} 分钟',
    durationHours: '{count} 小时',
  },
  recovery: { title: '执行正在恢复', description: '目标状态发生变化，Neo 会基于新证据继续。' },
  resumeState: {
    exportFailed: '浏览器已关闭，但登录状态没有保存成功；下一轮可能需要重新登录。',
    importFailed: '新浏览器已启动，但上一轮的登录状态恢复失败。',
  },
  controls: {
    label: '执行控制',
    readonly: '历史记录只读',
    unavailable: '当前没有可用控制',
    pending: '正在处理…',
    failed: '控制请求未生效，请根据最新状态重试。',
    action: {
      pause: '暂停',
      resume: '继续',
      continue: '从检查点续跑',
      takeover: '我来操作',
      stop: '停止',
      end_session: '结束操作',
    },
    hint: {
      pause: '暂停后保留本次操作，可继续执行',
      resume: '基于最新目标状态继续执行',
      continue: '以这条只读记录为起点，新建一次受控执行',
      takeover: '释放 Neo 的输入控制，由你完成操作',
      stop: '停止当前执行，不再发出新操作',
      end_session: '结束本次操作并清理目标资源',
    },
  },
  fallback: { stage: '执行状态已更新', evidence: '执行证据', output: '未命名产物', source: '执行来源' },
  stock: {
    isolatedBrowserReady: '已打开独立的浏览器窗口（可能需要重新登录）',
    personalBrowserReady: '已打开浏览器（沿用之前保存的登录）',
    sessionEnded: '本次操作已结束，控制权已交还给你',
    sessionEnding: '正在结束本次操作并交还控制权',
    cleanupFailed: '结束操作时没有清理完成',
    observedWindow: '查看了 {app} 窗口',
    observedTab: '查看了浏览器标签页',
    observedAfterInput: '输入后查看了目标应用',
    continuedFromCheckpoint: '已从只读记录续跑，需要先重新查看目标',
    inputLock: {
      acquired: 'Neo 已取得输入控制',
      refreshed: 'Neo 仍保有输入控制',
      unavailable: '暂时拿不到输入控制',
      released: '已交还输入控制',
      alreadyReleased: '输入控制此前已交还',
      releaseRejected: '交还输入控制没有成功',
      recovered: '已收回之前遗留的输入控制',
      recoveryFailed: '收回之前遗留的输入控制没有成功',
    },
    action: {
      running: '{action} · 进行中',
      succeeded: '{action} · 已执行',
      failed: '{action} · 未完成',
      ambiguous: '{action} · 结果待确认',
      delivered_unverified: '{action} · 已送达，结果未确认',
      unsupported: '{action} · 暂不支持',
    },
    output: '产物 {index}',
    evidenceSummary: {
      blocked: '证据含敏感内容已被拦下，需要重新采集干净的画面再验证。',
      verified: '已根据操作后的画面确认结果。',
      rejected: '结果没有通过检查。重试前请重新查看目标，再检查一遍。',
      inconclusive: '暂时无法确认结果。重试前先看看操作后的状态，不要自动重复这一步。',
      analyzed: '已查看证据；这一步没有设定预期结果。',
      captured: '证据已采集，确认结果前需要先查看。',
      missing: '没有采集到可用的证据；确认结果前需要先查看目标。',
    },
    checklist: { delivery: '动作送达', verification: '预期结果', redaction: '敏感内容检查' },
    checklistRetry: '重试前请重新查看目标，再检查一遍。',
  },
  replay: {
    title: '操作回放',
    play: '播放',
    pause: '暂停',
    prev: '上一步',
    next: '下一步',
    speed: '播放速度 {speed}',
    scrubberLabel: '回放进度',
    stepOf: '第 {current} / {total} 步',
    stepMarker: '跳转到第 {step} 步：{action}',
    durationBadge: '总时长 {time}',
    skippedSensitive: '已跳过 {count} 个隐私步骤',
    frameAlt: '第 {step} 步画面：{action}',
    frameUnavailable: '当前步骤没有可预览画面',
    frameRedacted: '画面含隐私内容，已自动隐藏',
    frameLoading: '正在加载画面',
    verification: {
      captured: '已记录',
      verified: '已核对',
      failed: '未通过',
    },
  },
};

const surfaceExecutionEn: SurfaceExecutionTranslationsV1 = {
  countdown: {
    click: 'Clicking “{label}” in {n}s',
    step: 'Continuing in {n}s',
    hint: 'Press Esc or move the mouse to cancel',
  },
  emergencyStop: { hint: 'Press Esc twice to stop', stopped: 'Stopped. The computer is yours again.' },
  panel: {
    label: { computer: 'Computer use', browser: 'Browser use', mixed: 'Computer and browser use' },
    sessionCount: { one: '{count} execution session', other: '{count} execution sessions' },
    native: 'Live execution ledger',
    compatibility: 'Historical compatibility record',
  },
  surface: { browser: 'Browser', computer: 'Computer' },
  provider: { managed: 'Managed browser', relay: 'Authorized tab', computer: 'Local computer', other: 'Interactive surface' },
  state: {
    preparing: 'Preparing',
    waiting_permission: 'Waiting for permission',
    running: 'Running',
    waiting_human: 'Waiting for you',
    paused: 'Paused',
    stopping: 'Stopping',
    completed: outcomeWordsEn.outcomeWords.completed.timeline.label,
    failed: outcomeWordsEn.outcomeWords['failed-tool'].timeline.label,
  },
  target: { browser: 'Current page', computer: 'Current window', unavailable: 'Target is not ready' },
  controller: { label: 'Controller', agent: 'Neo', human: 'You', archive: 'Read-only record' },
  isolation: {
    label: 'Isolation',
    managed: 'Dedicated to this conversation',
    relay: 'Authorized tab only',
    computer: 'Current app window only',
    other: 'Current execution target only',
  },
  timing: {
    elapsed: 'Running for {time}',
    ended: 'Ran for {time}',
    heartbeat: 'Updated {time}',
    justNow: 'just now',
    minutes: { one: '{count} minute ago', other: '{count} minutes ago' },
    hours: { one: '{count} hour ago', other: '{count} hours ago' },
  },
  permission: {
    title: 'Permission scope',
    grantActive: 'Permission active',
    grantConsumed: 'Permission consumed',
    grantRevoked: 'Permission revoked',
    grantExpired: 'Permission expired',
    grantNone: 'No operation permission',
    capabilities: 'Capabilities',
    actionScope: { one: '{count} allowed action class', other: '{count} allowed action classes' },
    dataScope: { one: '{count} data scope', other: '{count} data scopes' },
    expires: 'Expires {time}',
    readonly: 'History never restores old authority; continuation creates a new controlled run',
    capability: {
      observe: 'Observe',
      input: 'Input',
      navigate: 'Navigate',
      file: 'Files',
      secret: 'Secrets',
      destructive: 'High-risk actions',
    },
  },
  timeline: {
    title: 'Execution timeline',
    empty: 'No execution milestones yet',
    findings: 'Assessment',
    phase: {
      prepare: 'Prepare',
      observe: 'Observe',
      act: 'Act',
      verify: 'Verify',
      human: 'Takeover',
      recover: 'Recover',
      artifact: 'Output',
      cleanup: 'Cleanup',
    },
    status: {
      queued: 'Queued',
      running: 'Running',
      waiting: 'Waiting',
      succeeded: outcomeWordsEn.outcomeWords.completed.timeline.label,
      failed: outcomeWordsEn.outcomeWords['failed-tool'].timeline.label,
      ambiguous: 'Needs confirmation',
      cancelled: outcomeWordsEn.outcomeWords['cancelled-by-user'].timeline.label,
    },
    verdict: {
      pass: 'Passed',
      partial: 'Partially passed',
      fail: outcomeWordsEn.outcomeWords['failed-tool'].badge.label,
      inconclusive: 'Inconclusive',
      not_requested: 'Not verified',
    },
  },
  evidence: {
    title: 'Evidence',
    empty: 'No durable evidence yet',
    kind: {
      screenshot: 'Screenshot',
      dom: 'Page structure',
      a11y: 'Accessibility tree',
      ax: 'App structure',
      window: 'Window state',
      network: 'Network record',
      console: 'Console record',
    },
    source: { browser: 'Browser', computer: 'Computer', compat: 'Historical record' },
    assetReady: 'Original evidence saved',
    previewLoading: 'Loading evidence frame…',
    previewUnavailable: 'Evidence frame unavailable; the record remains preserved',
    previewExpand: 'Expand evidence',
    previewCollapse: 'Collapse evidence',
    captureSource: 'Captured target',
    captureViewport: 'Frame size',
    capturedAt: 'Captured {time}',
    capture: 'Capture',
    analysis: 'Read',
    verification: 'Verification',
    captureState: { captured: 'Captured', unavailable: 'Unavailable', blocked: 'Blocked' },
    analysisState: {
      not_requested: 'Not read',
      analyzing: 'Reading',
      analyzed: 'Read',
      failed: 'Read failed',
    },
    analysisIncomplete: 'Inspection record incomplete',
    verificationState: {
      not_requested: 'Not verified',
      verified: 'Passed',
      rejected: 'Rejected',
      inconclusive: 'Inconclusive',
    },
    checklist: 'Checklist',
    checklistState: {
      passed: 'Passed',
      failed: outcomeWordsEn.outcomeWords['failed-tool'].badge.label,
      inconclusive: 'Inconclusive',
      not_checked: 'Not checked',
    },
    redaction: { clean: 'No sensitive content', redacted: 'Redacted', blocked: 'Sensitive content blocked' },
  },
  resources: {
    outputs: 'Outputs',
    evidence: 'Evidence',
    sources: 'Sources',
    emptyOutputs: 'No outputs yet',
    emptySources: 'No displayable sources',
    readonlySource: 'Read-only source',
    openOutput: 'Open output',
    closeOutput: 'Close output',
    loadingOutput: 'Loading…',
    unavailableOutput: 'Output unavailable',
    readonlyOutput: 'Read-only record',
    truncatedOutput: 'This safe preview shows only part of the output.',
    outputKind: { artifact: 'Artifact', file: 'File', download: 'Download', trace: 'Execution record' },
  },
  takeover: { title: 'Your action is needed', description: 'Neo released input control. Resume when you are done.', waitingTitle: 'Neo is waiting for you', stoppedTitle: 'Neo stopped and is waiting for you', done: 'Done' },
  activity: {
    navigationFailed: 'The page did not load. Check the address or connection.',
    challenge: 'Sign-in or verification needed. Take over to complete it on the original page.',
    expand: 'Expand', collapse: 'Collapse view', review: 'Check page', private: 'Preview hidden. Finish on the original page, then hand control back to Neo.',
    empty: 'No preview of this page yet', expired: 'Preview expired. Waiting for an update.', chrome: 'Your Chrome', managed: 'Neo managed browser',
    focus: 'Show original tab', focusFailed: 'Switch to the original approved tab in Chrome to continue.',
    goal: 'Review the page', history: 'Activity history', approval: 'Check the page and decide separately in the approval request.',
    other: 'Showing another task’s preview', preview: 'Current page preview',
  },
  compact: { active: 'Working on {target}', completed: 'Ended', failed: "Didn't finish", paused: 'Paused', open: 'View the live browser scene in the sidebar' },
  terminal: {
    badge: 'Ended',
    unfinished: "Didn't finish",
    frameAlt: 'The last frame before Neo finished',
    untitled: 'Untitled page',
    duration: 'Duration {time}',
    durationSeconds: '{count}s',
    durationMinutes: '{count} min',
    durationHours: '{count} h',
  },
  recovery: { title: 'Execution is recovering', description: 'The target changed. Neo will continue from fresh evidence.' },
  resumeState: {
    exportFailed: 'The browser closed, but its login state could not be saved. The next run may require login again.',
    importFailed: 'The new browser started, but the previous run\'s login state could not be restored.',
  },
  controls: {
    label: 'Execution controls',
    readonly: 'Historical record is read-only',
    unavailable: 'No controls are available right now',
    pending: 'Applying…',
    failed: 'The control did not take effect. Retry from the latest state.',
    action: {
      pause: 'Pause',
      resume: 'Resume',
      continue: 'Continue from checkpoint',
      takeover: 'Take over',
      stop: 'Stop',
      end_session: 'End session',
    },
    hint: {
      pause: 'Pause and retain the session for later resume',
      resume: 'Continue from the latest observed target state',
      continue: 'Create a new controlled run linked to this read-only checkpoint',
      takeover: 'Release Neo input control so you can act',
      stop: 'Stop execution and prevent new operations',
      end_session: 'End the session and clean up target resources',
    },
  },
  fallback: { stage: 'Execution state updated', evidence: 'Execution evidence', output: 'Untitled output', source: 'Execution source' },
  stock: {
    isolatedBrowserReady: 'Opened a separate browser window (you may need to sign in again)',
    personalBrowserReady: 'Opened the browser (keeps your saved sign-ins)',
    sessionEnded: 'Session ended and control was handed back to you',
    sessionEnding: 'Ending the session and handing control back',
    cleanupFailed: "Cleanup didn't finish when the session ended",
    observedWindow: 'Looked at the {app} window',
    observedTab: 'Looked at the browser tab',
    observedAfterInput: 'Looked at the target app after input',
    continuedFromCheckpoint: 'Continued from the read-only record; Neo needs to look at the target again first',
    inputLock: {
      acquired: 'Neo has input control',
      refreshed: 'Neo still has input control',
      unavailable: "Input control isn't available right now",
      released: 'Input control handed back',
      alreadyReleased: 'Input control was already handed back',
      releaseRejected: "Couldn't hand back input control",
      recovered: 'Cleared input control left over from earlier',
      recoveryFailed: "Couldn't clear input control left over from earlier",
    },
    action: {
      running: '{action} · in progress',
      succeeded: '{action} · done',
      failed: "{action} · didn't finish",
      ambiguous: '{action} · needs confirmation',
      delivered_unverified: '{action} · delivered, outcome not confirmed',
      unsupported: '{action} · not supported',
    },
    output: 'Output {index}',
    evidenceSummary: {
      blocked: 'Evidence was blocked because it contained sensitive content; capture a clean one before checking.',
      verified: 'Outcome confirmed from the view after the action.',
      rejected: "The outcome didn't pass the check. Look at the target again and recheck before retrying.",
      inconclusive: "The outcome can't be confirmed yet. Check the state after the action before retrying; don't repeat the step automatically.",
      analyzed: 'Evidence reviewed; this step had no expected outcome to check.',
      captured: 'Evidence captured; review it before confirming the outcome.',
      missing: 'No usable evidence was captured; look at the target before confirming the outcome.',
    },
    checklist: { delivery: 'Action reached the target', verification: 'Expected outcome', redaction: 'Sensitive content check' },
    checklistRetry: 'Look at the target again and rerun this check before retrying.',
  },
  replay: {
    title: 'Action replay',
    play: 'Play',
    pause: 'Pause',
    prev: 'Previous step',
    next: 'Next step',
    speed: 'Speed {speed}',
    scrubberLabel: 'Replay timeline',
    stepOf: 'Step {current} / {total}',
    stepMarker: 'Jump to step {step}: {action}',
    durationBadge: 'Duration {time}',
    skippedSensitive: 'Skipped {count} private steps',
    frameAlt: 'Step {step} preview: {action}',
    frameUnavailable: 'No preview available for this step',
    frameRedacted: 'Preview hidden for privacy',
    frameLoading: 'Loading preview',
    verification: {
      captured: 'Captured',
      verified: 'Verified',
      failed: outcomeWordsEn.outcomeWords['failed-tool'].badge.label,
    },
  },
};

export function getSurfaceExecutionTranslations(
  language: 'zh' | 'en',
): SurfaceExecutionTranslationsV1 {
  return language === 'en' ? surfaceExecutionEn : surfaceExecutionZh;
}

export function formatSurfaceExecutionCopy(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match
  ));
}
