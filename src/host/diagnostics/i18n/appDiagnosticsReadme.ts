import { readUiLanguage } from '../../session/sessionTitleHostPrompt';

const README_COPY = {
  zh: {
    title: 'Agent Neo 诊断包',
    generated: (timestamp: string) => `生成时间：${timestamp}`,
    window: (days: number) => `时间范围：最近 ${days} 天`,
    logs: 'logs/            后台日志（按文件修改时间筛选）',
    desktop: 'desktop-shell/   桌面应用启动诊断和运行事件（如有）',
    audit: 'audit/           时间范围内的安全审计日志',
    config: 'config.sanitized.json   应用设置副本，密钥、令牌、密码等凭据字段已清除',
    environment: 'environment.json        操作系统、Node.js、应用版本和 Git 状态摘要',
    cache: 'renderer-cache-manifest.json  界面更新缓存清单（只包含文件信息，不包含内容）',
    doctor: 'doctor-report.json      导出时的诊断报告',
    voice: 'voice-recordings/       你选择导出的通话录音（含麦克风和助手播报的原始音频）',
    redaction: '主文件夹路径已替换为 ~，疑似密钥的字符串和敏感字段值已清除。包内可能仍有项目路径、命令历史等信息，请只发给可信的开发或支持人员。',
    voiceWarning: '注意：原始通话录音无法脱敏。发送前请确认接收方可信。',
  },
  en: {
    title: 'Agent Neo diagnostics package',
    generated: (timestamp: string) => `Generated: ${timestamp}`,
    window: (days: number) => `Time range: last ${days} ${days === 1 ? 'day' : 'days'}`,
    logs: 'logs/            Background logs, selected by file modification time',
    desktop: 'desktop-shell/   Desktop startup diagnostics and lifecycle events, if available',
    audit: 'audit/           Security audit logs for the selected time range',
    config: 'config.sanitized.json   A copy of your settings with key, token, secret, password and credential fields cleared',
    environment: 'environment.json        Operating system, Node.js and app versions, and Git status fingerprints',
    cache: 'renderer-cache-manifest.json  Index of cached interface updates (file information only, not contents)',
    doctor: 'doctor-report.json      The diagnostics report at the time of export',
    voice: 'voice-recordings/       Call recordings you chose to include (raw microphone and assistant audio)',
    redaction: 'Your home folder was replaced with ~, and strings that look like keys and sensitive field values were removed. The package may still contain project paths or command history. Share it only with developers or support staff you trust.',
    voiceWarning: 'Warning: Raw call recordings cannot be redacted. Make sure you trust the recipient before sharing.',
  },
};

export function buildAppDiagnosticsReadme(options: {
  now: number;
  windowDays: number;
  hasDoctorReport: boolean;
  hasVoiceRecordings: boolean;
}): string {
  const copy = README_COPY[readUiLanguage()];
  return [
    copy.title,
    copy.generated(new Date(options.now).toISOString()),
    copy.window(options.windowDays),
    '',
    copy.logs,
    copy.desktop,
    copy.audit,
    copy.config,
    copy.environment,
    copy.cache,
    ...(options.hasDoctorReport ? [copy.doctor] : []),
    ...(options.hasVoiceRecordings ? [copy.voice] : []),
    '',
    copy.redaction,
    ...(options.hasVoiceRecordings ? [copy.voiceWarning] : []),
  ].join('\n');
}
