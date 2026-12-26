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
    summary: 'Taking screenshots, reading window text, clicking for you and reading system audio are four different things, each managed separately.',
    data: ['Screenshots', 'Window titles and text', 'On-screen controls that Accessibility access can read', 'System audio status'],
    storage: 'Screenshots and summaries made from them are kept in the local cache or as attachments of the current conversation.',
    cloud: 'Screenshots or summaries are sent to the model only when a cloud model takes part in a desktop task.',
    revoke: 'Turn off Screen Recording or Accessibility access in macOS System Settings, or turn off app screenshots and desktop activity in Neo.',
    actionShortLabel: 'App screenshot settings',
  },
  voice: {
    title: 'Voice and transcription',
    summary: 'Chat voice, voice paste, desktop audio and channel voice messages each have their own transcription service, rules for where audio goes and rules for what is logged.',
    data: ['Microphone audio', 'Temporary audio files', 'Transcribed text', 'Service used and processing time'],
    storage: 'Audio should be stored on this device only temporarily; transcribed text goes into the current conversation, the clipboard or a channel reply.',
    cloud: 'When an outside transcription service such as Groq, Zhipu or Kimi is used, your audio is sent to that service.',
    revoke: 'Turn off microphone access, or turn off cloud transcription in the matching voice, channel or model provider settings.',
    actionShortLabel: 'Voice transcription boundaries',
  },
  voiceprint: {
    title: 'Voiceprint identity',
    summary: 'Telling speakers apart during one call and recognizing you across calls are two different things: the first stores nothing and builds no profile; the second needs you to enroll explicitly.',
    data: ['Voice characteristics represented by 192 numbers', 'When you enrolled and when your voice last matched'],
    storage: 'Kept only in the local voiceprint folder, separate from account identity; no raw audio is stored. In-call comparison happens in memory only and is discarded when the call ends. Deleted automatically after 90 days without a match.',
    cloud: 'Never uploaded: your voice characteristics stay on this computer and are not included in diagnostic bundles. Recognition accuracy cannot be fully guaranteed, so voiceprints are used only for personalization and telling speakers apart, never to unlock or authorize anything.',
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
    summary: 'Messages from the HTTP API, Feishu and Telegram are handled separately from the credentials used to connect those services.',
    data: ['Received messages', 'Sender and chat details', 'Attachments', 'Connection keys and app passwords'],
    storage: 'Channel settings are kept in a protected location. By default, sensitive details are hidden on this device before messages are added to a chat.',
    cloud: 'Replies are sent back to the channel; the model may use message content after sensitive details are hidden.',
    revoke: 'Disable or delete the channel account, or cancel the connection key on the external platform.',
    actionShortLabel: 'Channel settings',
  },
  mcp_plugin: {
    title: 'MCP and plugins',
    summary: 'Detail pages explain the risks of MCP services, plugin commands, automatic actions and external services.',
    data: ['Service and tool names', 'Information sent to tools', 'Materials they can read', 'Plugin description', 'Information used by automatic actions'],
    storage: 'MCP and plugin settings are stored on this device; sign-in credentials are listed under Stored credentials below.',
    cloud: 'Whether data leaves this device depends on the service or plugin. Features that can reach the open internet or outside services are marked high risk by default.',
    revoke: 'Turn off the service or plugin, cancel its sign-in access, or delete the keys used to start the service or send requests.',
    actionShortLabel: 'MCP settings',
  },
  model_provider: {
    title: 'Model providers and API keys',
    summary: 'A key connects you to the model provider. The model you use determines whether messages and tool results leave your device.',
    data: ['Provider API key', 'Service address', 'Related content sent to the model', 'Tool summaries'],
    storage: 'Keys are kept in a protected location such as the system Keychain. Settings only show whether a key is saved.',
    cloud: 'When a cloud model is used, your messages, tool summaries and necessary attachments are sent to the provider.',
    revoke: "Delete the provider key, switch to a local model, or replace the key on the provider's website.",
    actionShortLabel: 'Model settings',
  },
  memory: {
    title: 'Memory',
    summary: 'Memory is stored on this device by default; it can leave the device only when it is sent to the model.',
    data: ['Memory text', 'Linked conversations', 'Last updated time', 'Short summaries'],
    storage: 'Stored in a database on this device or in the memory folder you chose.',
    cloud: 'If you use a cloud model, the selected memory snippets are sent to the current model provider.',
    revoke: 'Delete, export or turn off the relevant memory in memory settings.',
    actionShortLabel: 'Memory settings',
  },
  telemetry_diagnostic: {
    title: 'Telemetry and diagnostic bundles',
    summary: 'Automatic usage reports contain only information about how the app runs. Diagnostic bundles for troubleshooting and files you export yourself are handled separately.',
    data: ['Run details', 'Error categories', 'Version identifier', 'Troubleshooting details with sensitive information hidden'],
    storage: 'Diagnostic bundles are generated on this computer first and have sensitive information hidden before upload.',
    cloud: 'Automatic reports contain no full prompts or code. Uploading a diagnostic bundle is explained separately beforehand.',
    revoke: 'Turn off telemetry; a diagnostic bundle is uploaded only when you choose to do it.',
    actionShortLabel: 'Privacy guard',
  },
};
