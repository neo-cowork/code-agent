// 隐私防线页底部两张表的英文文案：语音转写路径（src/shared/contract/voiceTranscription.ts）
// 与凭证清单（src/shared/contract/authInventory.ts）。中文界面沿用契约文案，凭证示例单独本地化。
// 英文界面经 utils/privacyBoundaryCopy 使用这里的文案。契约新增条目或改字段时这里要同步——
// tests/renderer/utils/privacyVoiceAuthCopy.test.ts 逐条核对。
import type { AuthInventoryItemId } from '@shared/contract/authInventory';
import type { VoiceTranscriptionPathId } from '@shared/contract/voiceTranscription';

export interface VoiceTranscriptionPathCopy {
  title: string;
  trigger: string;
  providers: string[];
  cloud: string;
  temporaryStorage: string;
  logPolicy: string;
}

export interface AuthInventoryItemCopy {
  title: string;
  examples: string[];
  storage: string;
  display: string;
  diagnosticPolicy: string;
}

export const voiceTranscriptionPathsEn: Record<VoiceTranscriptionPathId, VoiceTranscriptionPathCopy> = {
  chat_voice: {
    title: 'Chat voice input',
    trigger: 'Hold or click the voice button in the chat input box.',
    providers: ['Groq Whisper'],
    cloud: 'Audio is sent to Groq Whisper to turn it into text.',
    temporaryStorage: 'The recording is saved in the system’s temporary folder and deleted after transcription.',
    logPolicy: 'Logs record only file size, audio format, duration and error codes, never the transcribed text.',
  },
  voice_paste: {
    title: 'Voice Paste',
    trigger: 'Start a Voice Paste recording from any app and paste the transcript into the current app.',
    providers: ['Local whisper-cpp', 'Groq Whisper', 'Zhipu/Kimi for tidying up text'],
    cloud: 'Uses whisper-cpp on this device first. If it is unavailable, Groq is used instead, and tidying up the text may use Zhipu or Kimi.',
    temporaryStorage: 'The recording is written to the system temp folder and cleaned up after transcription or pasting finishes.',
    logPolicy: 'Logs record only the transcription service, character count, duration and error codes, never fragments of the text.',
  },
  desktop_audio: {
    title: 'Desktop or meeting audio',
    trigger: 'Turn on desktop audio, meeting transcription or the desktop assistant audio feature.',
    providers: ['whisper-cpp', 'qwen3-asr', 'No transcription'],
    cloud: 'This depends on the desktop assistant’s transcription service. When it runs locally, audio stays on this device.',
    temporaryStorage: 'Audio segments should exist only briefly in the local temp folder or the desktop capture cache.',
    logPolicy: 'Logs record the transcription service, duration, number of audio segments and error codes, never the transcribed text.',
  },
  channel_audio: {
    title: 'Channel voice messages',
    trigger: 'A channel such as Feishu, Telegram or the HTTP API receives a voice message or audio attachment.',
    providers: ['The transcription service selected for the channel'],
    cloud: 'The channel’s transcription settings determine whether audio leaves this device, independently of desktop Whisper settings.',
    temporaryStorage: 'Downloaded audio attachments should be kept only temporarily on this device and removed once the message has been handled.',
    logPolicy: 'Logs record only the message source, transcription service, duration and error codes, never the text.',
  },
};

// 凭证清单的 id 带 api_key / token 字样，写成对象键会被 rendererTokenBoundary 规则 A 当作凭证形成员名，
// 所以这里用 [id, 文案] 列表。
const AUTH_INVENTORY_EN_ENTRIES: Array<[AuthInventoryItemId, AuthInventoryItemCopy]> = [
  ['provider.api_key', {
    title: 'Model provider API keys',
    examples: ['OpenAI', 'Anthropic', 'Groq', 'Moonshot', 'Zhipu'],
    storage: 'Protected storage, the system Keychain or an encrypted backup',
    display: 'Settings only show whether a key is saved. The full key is never shown.',
    diagnosticPolicy: 'Diagnostic bundles and logs must hide model provider keys.',
  }],
  ['channel.token', {
    title: 'Channel connection keys and app passwords',
    examples: ['HTTP API key', 'Feishu app password', 'Telegram bot connection key'],
    storage: 'Channel settings are kept in a protected location.',
    display: 'Forms hide keys and passwords by default. The full value is copied only when you choose to copy it.',
    diagnosticPolicy: 'Channel message details and logs hide keys, passwords, authorization details and sign-in cookies by default.',
  }],
  ['mcp.env', {
    title: 'Credentials used to start MCP services',
    examples: ['Connection keys', 'Service keys', 'Private keys'],
    storage: 'Stored on this device in the MCP service settings.',
    display: 'By default, values that look like passwords or keys are hidden. The page only shows whether they’re set.',
    diagnosticPolicy: 'MCP logs hide startup settings that look like passwords or keys, even within nested details.',
  }],
  ['mcp.header', {
    title: 'Credentials sent with MCP requests',
    examples: ['Authorization details', 'Service keys', 'Sign-in cookies'],
    storage: 'Stored on this device in the MCP service settings.',
    display: 'Settings hide the values sent with requests by default and warn you before you edit the full configuration directly.',
    diagnosticPolicy: 'Diagnostic bundles and logs hide authorization details, sign-in cookies and service keys.',
  }],
  ['mcp.oauth', {
    title: 'Sign-in access for MCP services',
    examples: ['Access credentials', 'Renewal credentials', 'App passwords'],
    storage: 'Kept in the sign-in credential store or another protected location.',
    display: 'The page only shows whether the connection is active or expired, with options to renew or remove access. It never displays the credentials.',
    diagnosticPolicy: 'Ordinary settings data, logs and diagnostic bundles never contain readable sign-in credentials.',
  }],
  ['browser.relay_token', {
    title: 'Browser connection key',
    examples: ['Chrome extension connection key', 'Local browser connection key'],
    storage: 'Stored on this device in the browser extension and its connection settings.',
    display: 'The page shows a hint and connection status. The full connection key appears only during controlled management actions.',
    diagnosticPolicy: 'Logs and diagnostic bundles hide the browser connection key, sign-in cookies and authorization details.',
  }],
];

export const authInventoryEn = new Map<AuthInventoryItemId, AuthInventoryItemCopy>(AUTH_INVENTORY_EN_ENTRIES);
