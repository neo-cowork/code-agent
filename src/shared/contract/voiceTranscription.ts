// ============================================================================
// Voice and Transcription Boundary Contract
// ============================================================================

import { voiceTranscriptionPathsZh } from '../i18n/voiceTranscriptionZh';

export type VoiceTranscriptionPathId =
  | 'chat_voice'
  | 'voice_paste'
  | 'desktop_audio'
  | 'channel_audio';

export interface VoiceTranscriptionPath {
  id: VoiceTranscriptionPathId;
  title: string;
  trigger: string;
  providers: string[];
  cloud: string;
  temporaryStorage: string;
  postProcessing: string;
  logPolicy: string;
  cleanupPolicy: string;
  settingsEntry: string;
}

// 显示文案在 src/shared/i18n/voiceTranscriptionZh.ts，那张表按路径 id 收全，表里的顺序就是
// VOICE_TRANSCRIPTION_PATH_IDS 和列表的顺序。
export const VOICE_TRANSCRIPTION_PATHS: Record<VoiceTranscriptionPathId, VoiceTranscriptionPath> = Object.fromEntries(
  (Object.keys(voiceTranscriptionPathsZh) as VoiceTranscriptionPathId[]).map((id) => {
    const path: VoiceTranscriptionPath = { id, ...voiceTranscriptionPathsZh[id] };
    return [id, path];
  }),
) as Record<VoiceTranscriptionPathId, VoiceTranscriptionPath>;

export const VOICE_TRANSCRIPTION_PATH_IDS = Object.keys(VOICE_TRANSCRIPTION_PATHS) as VoiceTranscriptionPathId[];

export function getVoiceTranscriptionPath(id: VoiceTranscriptionPathId): VoiceTranscriptionPath {
  return VOICE_TRANSCRIPTION_PATHS[id];
}

export function listVoiceTranscriptionPaths(): VoiceTranscriptionPath[] {
  return VOICE_TRANSCRIPTION_PATH_IDS.map((id) => VOICE_TRANSCRIPTION_PATHS[id]);
}
