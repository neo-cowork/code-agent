// 语音转写路径的中文显示文案，按路径 id 收全。契约 src/shared/contract/voiceTranscription.ts
// 只留 id 和取数函数，中文从这里组回去；英文在 src/renderer/i18n/privacyVoiceAuthEn.ts。
// 中文逐字节与迁出前相同。postProcessing、cleanupPolicy、settingsEntry 目前没有界面显示，原样保留。

import type { VoiceTranscriptionPath, VoiceTranscriptionPathId } from '../contract/voiceTranscription';

export const voiceTranscriptionPathsZh: Record<VoiceTranscriptionPathId, Omit<VoiceTranscriptionPath, 'id'>> = {
  chat_voice: {
    title: '聊天语音输入',
    trigger: '按住或点击聊天输入框里的语音按钮。',
    providers: ['Groq Whisper'],
    cloud: '音频会发送给 Groq Whisper 转成文字。',
    temporaryStorage: '音频文件暂存在系统的临时文件夹，转写完成后删除。',
    postProcessing: '无额外文本后处理。',
    logPolicy: '日志只记录 文件大小、音频格式、时长、错误码，不记录转写正文。',
    cleanupPolicy: '成功、失败和异常路径都清理临时音频文件。',
    settingsEntry: '隐私防线 / 模型服务',
  },
  voice_paste: {
    title: 'Voice Paste',
    trigger: '开始语音粘贴录音，把转成的文字粘贴到当前应用。',
    providers: ['本地 whisper-cpp', 'Groq Whisper', '智谱/Kimi（整理文字）'],
    cloud: '优先在本机用 whisper-cpp 转写。本机无法转写时会使用 Groq，整理文字时可能用到智谱或 Kimi。',
    temporaryStorage: '录音写入系统临时目录，转写或粘贴完成后清理。',
    postProcessing: '可用智谱/Kimi 清理口头禅、标点和同音字。',
    logPolicy: '日志只记录转写服务、字数、耗时、错误码，不记录正文片段。',
    cleanupPolicy: '录音、转换后的 wav 和失败残留都应尽力删除。',
    settingsEntry: '隐私防线 / 语音转写边界',
  },
  desktop_audio: {
    title: '桌面或会议音频',
    trigger: '启用桌面音频、会议转写或桌面助手的声音功能。',
    providers: ['whisper-cpp', 'qwen3-asr', '不转写'],
    cloud: '取决于桌面助手选用的转写服务。使用本机转写时，音频不会离开这台设备。',
    temporaryStorage: '音频片段应只在本地临时目录或桌面采集缓存中短期存在。',
    postProcessing: '取决于桌面音频 pipeline。',
    logPolicy: '日志记录 所用转写服务、耗时、音频段数量和错误码，不记录转写正文。',
    cleanupPolicy: '停止采集或任务结束后清理临时音频片段。',
    settingsEntry: '应用截图 / Native Desktop',
  },
  channel_audio: {
    title: '通道语音消息',
    trigger: '飞书、Telegram、HTTP API 等通道收到语音或音频附件。',
    providers: ['为这项外部连接选用的转写服务'],
    cloud: '音频是否离开设备取决于这项外部连接的转写设置，与桌面 Whisper 设置无关。',
    temporaryStorage: '下载的音频附件应只在本机临时保存并按消息处理周期清理。',
    postProcessing: '按通道 adapter 策略处理，不继承桌面语音设置。',
    logPolicy: '日志只记录 消息来源、转写服务、耗时、错误码，不记录正文。',
    cleanupPolicy: '消息处理完成后清理下载文件和中间音频。',
    settingsEntry: '通道 / 隐私策略',
  },
};
