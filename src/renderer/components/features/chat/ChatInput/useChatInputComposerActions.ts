import { useCallback, useEffect, useRef } from 'react';
import type React from 'react';
import type { MessageAttachment } from '@shared/contract';
import type { SpeechTranscribeResult } from '@shared/contract';
import type { ConversationVoiceInputMetadata } from '@shared/contract/conversationEnvelope';
import { UI } from '@shared/constants';
import { useI18n } from '../../../../hooks/useI18n';
import { toast } from '../../../../hooks/useToast';
import { createLogger } from '../../../../utils/logger';
import { mergeAttachments } from './attachmentDedupe';
import { dismissAttachmentLimitToast } from './attachmentMergeToast';
import { notifyAttachmentMerge } from './attachmentDiscard';
import type { InputAreaRef } from './InputArea';

const logger = createLogger('useChatInputComposerActions');

type VoiceInputContextValue = {
  anchor: string;
  metadata: ConversationVoiceInputMetadata;
} | null;

export interface UseChatInputComposerActionsParams {
  processFile: (file: File) => Promise<MessageAttachment | null>;
  inputAreaRef: React.RefObject<InputAreaRef | null>;
  setIsUploading: (uploading: boolean) => void;
  routeUpload?: (attachments: MessageAttachment[]) => boolean;
  attachmentCount: number;
  setAttachments: React.Dispatch<React.SetStateAction<MessageAttachment[]>>;
  setValue: React.Dispatch<React.SetStateAction<string>>;
  setVoiceInputContext: React.Dispatch<React.SetStateAction<VoiceInputContextValue>>;
}

/**
 * ChatInput 的附件 / 语音动作单元：
 * 文件选择、图片粘贴、附件移除、语音转写回填。
 * 纯结构性抽取自 index.tsx，零行为改动。
 */
export function useChatInputComposerActions(params: UseChatInputComposerActionsParams) {
  const {
    processFile,
    inputAreaRef,
    setIsUploading,
    routeUpload,
    attachmentCount,
    setAttachments,
    setValue,
    setVoiceInputContext,
  } = params;
  const { t } = useI18n();

  const previousAttachmentCount = useRef(attachmentCount);
  // Removing attachments or sending makes the previous limit warning stale.
  useEffect(() => {
    if (attachmentCount < previousAttachmentCount.current) dismissAttachmentLimitToast();
    previousAttachmentCount.current = attachmentCount;
  }, [attachmentCount]);

  const appendAttachments = useCallback((incoming: MessageAttachment[]) => {
    if (incoming.length === 0 || routeUpload?.(incoming)) return;
    setAttachments((prev) => {
      const result = mergeAttachments(prev, incoming, UI.MAX_ATTACHMENTS);
      notifyAttachmentMerge(result, t.chatInput);
      return result.attachments;
    });
  }, [routeUpload, setAttachments, t.chatInput]);

  // processFile 抛异常时不能静默：否则用户选了文件却既没有 chip 也没有任何提示
  const processFileOrToast = async (file: File): Promise<MessageAttachment | null> => {
    try {
      return await processFile(file);
    } catch (error) {
      logger.error('processFile threw', error, { fileName: file.name });
      toast.show('error', t.chatInput.uploadProcessFailed.replace('{name}', file.name));
      return null;
    }
  };

  // 处理文件选择
  const handleFileSelect = async (files: FileList) => {
    setIsUploading(true);
    try {
      const newAttachments: MessageAttachment[] = [];
      for (const file of Array.from(files)) {
        const attachment = await processFileOrToast(file);
        if (attachment) newAttachments.push(attachment);
      }
      appendAttachments(newAttachments);
    } finally {
      setIsUploading(false);
    }
  };

  // 处理图片粘贴（如微信截图）
  const handleImagePaste = useCallback(async (file: File) => {
    setIsUploading(true);
    try {
      let attachment: MessageAttachment | null = null;
      try {
        attachment = await processFile(file);
      } catch (error) {
        logger.error('processFile threw', error, { fileName: file.name });
        toast.show('error', t.chatInput.uploadProcessFailed.replace('{name}', file.name));
      }
      if (attachment) appendAttachments([attachment]);
    } finally {
      setIsUploading(false);
    }
  }, [processFile, appendAttachments, setIsUploading, t.chatInput]);

  // 移除附件
  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id));
  };

  // 语音输入回调 - 追加到现有文本
  const handleVoiceTranscript = useCallback((text: string, result?: SpeechTranscribeResult) => {
    const transcript = text.trim();
    if (transcript) {
      const rawTranscript = result?.rawText?.trim();
      setValue(prev => {
        const current = prev.trimEnd();
        if (!current) return transcript;
        return `${current}\n\n${transcript}`;
      });
      setVoiceInputContext({
        anchor: transcript.slice(0, 64),
        metadata: {
          inputSource: 'voice',
          asrEngine: result?.engine,
          language: result?.language,
          model: result?.model,
          durationMs: result?.durationMs,
          audioDurationSeconds: result?.audioDurationSeconds,
          transcriptionMode: result?.engine === 'groq' ? 'cloud' : result?.engine === 'local-whisper' ? 'local' : undefined,
          transcriptChars: transcript.length,
          rawTranscriptChars: rawTranscript?.length,
          postProcessed: Boolean(rawTranscript && rawTranscript !== transcript),
          chunkCount: result?.chunkCount,
        },
      });
      // 聚焦输入框
      inputAreaRef.current?.focus();
    }
  }, [inputAreaRef, setValue, setVoiceInputContext]);

  return {
    handleFileSelect,
    handleImagePaste,
    removeAttachment,
    handleVoiceTranscript,
  };
}
