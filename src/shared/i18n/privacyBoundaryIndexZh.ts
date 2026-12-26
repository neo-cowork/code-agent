// 隐私边界索引的中文显示文案，按条目 id 收全。契约 src/shared/contract/privacyBoundaryIndex.ts
// 只留 id、跳转页签和关联的边界 id，中文从这里组回去；英文在 src/renderer/i18n/privacyBoundaryIndexEn.ts。
// 中文界面使用这里的文案。

import type { PrivacyBoundaryIndexEntry, PrivacyBoundaryIndexId } from '../contract/privacyBoundaryIndex';

type PrivacyBoundaryIndexCopy =
  Pick<PrivacyBoundaryIndexEntry, 'title' | 'summary' | 'data' | 'storage' | 'cloud' | 'revoke'>
  & { /** 跳转按钮的完整文案（actionTarget.label）。 */ actionLabel: string };

export const privacyBoundaryIndexZh: Record<PrivacyBoundaryIndexId, PrivacyBoundaryIndexCopy> = {
  desktop: {
    title: '桌面采集与控制',
    summary: '截图、读取窗口文字、代你点击和读取系统声音各有独立权限。',
    data: ['屏幕截图', '窗口标题和文本', '辅助功能可以读取的界面结构', '系统音频状态'],
    storage: '截图和根据截图生成的摘要保存在本机缓存或当前会话附件。',
    cloud: '只有在云端模型参与桌面任务时，截图或摘要才会发送给模型。',
    revoke: '去 macOS 系统设置撤回屏幕录制/辅助功能权限，或关闭 Appshots/Native Desktop。',
    actionLabel: '打开应用截图设置',
  },
  voice: {
    title: '语音和转写',
    summary: '聊天语音、语音粘贴、桌面声音和外部语音消息各有自己的转写服务、传送方式和记录规则。',
    data: ['麦克风音频', '临时音频文件', '转写文本', '转写服务和处理时间'],
    storage: '音频只应临时保存在设备上；转写文本进入当前会话、剪贴板或通道回复。',
    cloud: '使用 Groq、智谱、Kimi 等外部转写服务时，语音数据会发往这些服务。',
    revoke: '撤回麦克风权限，或在对应语音/通道/模型服务设置里关闭云端路径。',
    actionLabel: '查看语音转写边界',
  },
  voiceprint: {
    title: '声纹身份',
    summary: '通话内临时说话人区分与跨通话认出本人是两件事：前者不会保存数据或建立档案，后者需要你主动登记声纹。',
    data: ['用 192 个数字表示的声音特征', '登记时间和最近识别时间'],
    storage: '只保存在本机声纹目录，与账号身份信息隔离；不存任何原始音频。通话内临时比对只在内存进行，通话结束即丢弃。连续 90 天未匹配自动删除。',
    cloud: '永不上传：声音特征只留在本机、不进诊断包。识别准确性无法完全保证，因此声纹只用于个性化与说话人区分，绝不用于解锁或授权。',
    revoke: '在语音设置里关闭声纹识别，或清除已注册的声纹；未注册/清除后核心功能不受影响，只失去跨通话个性化。',
    actionLabel: '打开实时语音设置',
  },
  call_recording: {
    title: '通话录音（诊断用）',
    summary: '默认关。只在你为排查问题主动打开后，才把通话的麦克风与助手播报两路音频存到本机。',
    data: ['麦克风原始音频', '助手播报原始音频', '通话时长与字节数'],
    storage: '只存本机数据目录的录音文件夹，有三项保存上限：保留 7 天、总量 500MB、最多 10 通，任一超限自动清理最旧的。每次清理都有记录，在实时语音设置里能看到删了几个、释放多少、触发的是哪条上限。',
    cloud: '永不自动上传。只有你在导出诊断包时主动勾选，录音才会进包；诊断包本身也只导出到你指定的本地路径，发给谁由你决定。',
    revoke: '在实时语音设置里关掉通话录音开关（关掉后不再产生新录音），已有录音可在录音文件夹里自行删除。',
    actionLabel: '打开实时语音设置',
  },
  channel: {
    title: '外部通道',
    summary: '通过 HTTP API、飞书或 Telegram 接收的消息，与用于连接这些服务的密钥分别处理。',
    data: ['收到的消息', '发送者和会话信息', '附件', '连接密钥和应用密码'],
    storage: '连接设置保存在受保护的位置。默认先在本机遮盖消息里的敏感信息，再把消息放进对话。',
    cloud: '回复会发回对应通道；模型可能使用遮盖敏感信息后的消息。',
    revoke: '禁用或删除通道账号，或去外部平台撤销连接密钥。',
    actionLabel: '打开通道设置',
  },
  mcp_plugin: {
    title: 'MCP 和插件',
    summary: '详情页会说明 MCP 服务、插件命令、自动触发的操作和外部服务有哪些风险。',
    data: ['服务和工具名称', '传给工具的信息', '可访问的资料', '插件说明', '自动操作用到的信息'],
    storage: 'MCP 和插件设置保存在本机；授权凭证列在下方的已保存凭证中。',
    cloud: '数据是否离开本机取决于服务或插件。能访问开放网络或外部服务的功能默认标为高风险。',
    revoke: '停用服务或插件、撤回授权，或删除启动服务和发送请求时用到的密钥。',
    actionLabel: '打开 MCP 设置',
  },
  model_provider: {
    title: '模型服务和密钥',
    summary: '密钥用于连接模型服务。你发的话和工具结果是否离开本机，取决于使用的模型服务。',
    data: ['模型服务密钥', '服务地址', '发给模型的相关内容', '工具摘要'],
    storage: '密钥保存在受保护的位置（如系统钥匙串）。设置只显示是否已保存密钥。',
    cloud: '使用云端模型时，你发的话、工具摘要和必要附件会发给模型服务。',
    revoke: '删除模型服务密钥，切换本地模型，或去服务商控制台轮换。',
    actionLabel: '打开模型设置',
  },
  memory: {
    title: 'Memory',
    summary: '记忆默认保存在本机；发送给模型时才可能出云端。',
    data: ['记忆文本', '关联会话', '更新时间', '简短摘要'],
    storage: '保存在本机数据库或用户配置的记忆目录。',
    cloud: '如果使用云端模型，选中的记忆片段会发送给当前模型服务。',
    revoke: '在记忆设置里删除、导出或关闭相关记忆。',
    actionLabel: '打开记忆设置',
  },
  telemetry_diagnostic: {
    title: '遥测和诊断包',
    summary: '自动收集的使用情况仅包含运行信息。排查故障的诊断包和你主动导出的资料分别处理。',
    data: ['运行情况', '错误分类', '版本标识', '遮盖敏感信息后的诊断详情'],
    storage: '诊断包先在本机生成，上传前会遮盖敏感信息。',
    cloud: '自动收集的记录不包含完整的提问或代码。上传诊断包前会另行说明。',
    revoke: '关闭遥测；诊断包只有经你主动操作才会上传。',
    actionLabel: '打开隐私防线',
  },
};
