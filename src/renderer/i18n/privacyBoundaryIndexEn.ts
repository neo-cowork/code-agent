// 隐私边界索引（src/shared/contract/privacyBoundaryIndex.ts）的英文文案，按条目 id 收录（FB-1289）。
// 索引本身是中文数据契约，中文界面直接显示它；英文界面经 utils/privacyBoundaryCopy 换成这里的写法。
// 索引新增条目或改动字段时这里要同步——tests/renderer/utils/privacyBoundaryCopy.test.ts 逐条核对。
import type { PrivacyBoundaryIndexId } from '@shared/contract/privacyBoundaryIndex';

export interface PrivacyBoundaryEntryCopy {
  title: string;
  summary: string;
  data: string[];
  storage: string;
  cloud: string;
  revoke: string;
  /** 条目右侧跳转按钮上的短标签（中文是 actionTarget.label 去掉「打开」）。 */
  actionShortLabel: string;
}

export const privacyBoundaryIndexEn: Record<PrivacyBoundaryIndexId, PrivacyBoundaryEntryCopy> = {
  desktop: {
    title: 'Desktop capture and control',
    summary: 'App screenshots, window text, accessibility clicks and system audio are handled separately.',
    data: ['Screenshots', 'Window titles and text', 'Interface details available through accessibility', 'System audio status'],
    storage: 'Screenshots and derived summaries are kept in the local cache or as attachments of the current conversation.',
    cloud: 'Screenshots or summaries are sent to the model only when a cloud model takes part in a desktop task.',
    revoke: 'Revoke Screen Recording / Accessibility in macOS System Settings, or turn off Appshots / Native Desktop.',
    actionShortLabel: 'App screenshot settings',
  },
  voice: {
    title: 'Voice and transcription',
    summary: 'Chat voice, voice paste, desktop audio and channel voice each have their own service, rules for where audio goes, and logging policy.',
    data: ['Microphone audio', 'Temporary audio files', 'Transcribed text', 'Service used and processing time'],
    storage: 'Audio should be stored on this device only temporarily; transcribed text goes into the current conversation, a clipboard action or a channel reply.',
    cloud: 'Depends on the transcription path; external providers such as Groq, Zhipu and Kimi send audio to the cloud.',
    revoke: 'Revoke microphone permission, or turn off the cloud path in the matching voice / channel / provider settings.',
    actionShortLabel: 'Voice transcription boundaries',
  },
  voiceprint: {
    title: 'Voiceprint identity',
    summary: 'Telling speakers apart during one call and recognizing you across calls are two different things: the first stores nothing and builds no profile; the second needs you to enroll explicitly.',
    data: ['Voice characteristics represented by 192 numbers', 'When you enrolled and when your voice last matched'],
    storage: 'Kept only in the local voiceprint folder, separate from account identity; no raw audio is stored. In-call comparison happens in memory only and is discarded when the call ends. Deleted automatically after 90 days without a match.',
    cloud: 'Never uploaded: your voice characteristics stay on this computer and is not included in diagnostic bundles. Recognition accuracy cannot be fully guaranteed, so voiceprints are used only for personalization and telling speakers apart, never to unlock or authorize anything.',
    revoke: 'Turn off voiceprint recognition in voice settings, or clear the enrolled voiceprint; without it core features keep working and only cross-call personalization is lost.',
    actionShortLabel: 'Live voice settings',
  },
  call_recording: {
    title: 'Call recording (for diagnostics)',
    summary: 'Off by default. Only after you turn it on to troubleshoot a problem are the microphone and assistant audio of a call saved on this computer.',
    data: ['Raw microphone audio', 'Raw assistant speech audio', 'Call duration and size in bytes'],
    storage: 'Stored only in the recordings folder of the local data directory, under three limits: kept 7 days, 500 MB in total, at most 10 calls; when any limit is exceeded the oldest recordings are removed automatically. Every cleanup is logged, and Live voice settings show how many were removed, how much space was freed and why.',
    cloud: 'Never uploaded automatically. Recordings are included only when you explicitly tick them while exporting a diagnostic bundle; the bundle itself is exported to a local path you choose, and who receives it is up to you.',
    revoke: 'Turn off call recording in Live voice settings (no new recordings are made after that); existing recordings can be deleted from the recordings folder.',
    actionShortLabel: 'Live voice settings',
  },
  channel: {
    title: 'External channels',
    summary: 'Messages from HTTP API, Feishu and Telegram are handled separately from the credentials used to connect those services.',
    data: ['Received messages', 'Sender and chat details', 'Attachments', 'Connection keys and app passwords'],
    storage: 'Channel settings are kept in a protected location. By default, sensitive details are hidden on this device before messages are added to a chat.',
    cloud: 'Replies are sent back to the channel; the model may use message content after sensitive details are hidden.',
    revoke: 'Disable or delete the channel account, or revoke the token on the external platform.',
    actionShortLabel: 'Channel settings',
  },
  mcp_plugin: {
    title: 'MCP and plugins',
    summary: 'Detail pages explain the risks of MCP services, plugin commands, automatic actions and external services.',
    data: ['Service and tool names', 'Information sent to tools', 'Resources', 'Plugin description', 'Information used by automatic actions'],
    storage: 'MCP / plugin configuration is stored locally; sign-in credentials are listed under stored credentials.',
    cloud: 'Depends on the server or plugin; features that can reach the open internet or outside services are marked high risk by default.',
    revoke: 'Disable the server or plugin, revoke OAuth, or delete keys used to start the service or send requests.',
    actionShortLabel: 'MCP settings',
  },
  model_provider: {
    title: 'Model providers and API keys',
    summary: 'A key connects you to the model provider. The model you use determines whether messages and tool results leave your device.',
    data: ['Provider API key', 'Service address', 'Related content sent to the model', 'Tool summaries'],
    storage: 'Keys are kept in a protected location such as the system Keychain. Settings only show whether a key is saved.',
    cloud: 'When a cloud model is used, prompts, tool summaries and necessary attachments are sent to the provider.',
    revoke: "Delete the provider key, switch to a local model, or rotate the key in the provider's console.",
    actionShortLabel: 'Model settings',
  },
  memory: {
    title: 'Memory',
    summary: 'Memory is stored locally by default; it can reach the cloud only when it enters the model context.',
    data: ['Memory text', 'Linked conversations', 'Last updated time', 'Compacted summaries'],
    storage: 'Stored in the local database or the memory folder you configured.',
    cloud: 'Memory snippets selected into the model context are sent to the current provider.',
    revoke: 'Delete, export or turn off the relevant memory in memory settings.',
    actionShortLabel: 'Memory settings',
  },
  telemetry_diagnostic: {
    title: 'Telemetry and diagnostic bundles',
    summary: 'Automatic usage reports contain only information about how the app runs. Troubleshooting reports and your own exports are handled separately.',
    data: ['Run details', 'Error categories', 'Version identifier', 'Troubleshooting details with sensitive information hidden'],
    storage: 'Diagnostic bundles are generated on this computer first and have sensitive information hidden before upload.',
    cloud: 'Automatic telemetry contains no full prompts or code; uploading a diagnostic bundle needs a separate explanation.',
    revoke: 'Turn off telemetry; uploading a diagnostic bundle stays an explicit action.',
    actionShortLabel: 'Privacy guard',
  },
};
