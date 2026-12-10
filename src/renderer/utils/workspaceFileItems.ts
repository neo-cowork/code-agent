// ============================================================================
// 产物列表里的文件条目共用的路径解析，以及「消息自带的文件产物」
// （N-FIX-DELIVERABLE-CHECK-FALSE-NOT-GENERATED-CSV）
//
// 工具结果里的文件 artifact 一直是右栏产物和聊天流文件卡的来源；消息自己也能带文件：
//   · 最终回复链接到、宿主在盘上核对过的本轮新文件（metadata.replyFileArtifacts）——本轮
//     工具结果没报过的，例如派出去的后台任务在别的记录里写的；
//   · 派出去的后台任务那一轮写出的文件（[任务结果] 行的 metadata.backgroundTaskResult.artifacts）。
// 两者都是宿主确认过的文件产物，按同一条产物链列出；只是被文字提到、盘上没有的到不了这里。
// ============================================================================

import type { Message, WorkspacePreviewFileRef } from '@shared/contract';
import { collectToolArtifactsFromMetadata } from '@shared/contract/artifactBlob';
import { resolveArtifactRole } from '@shared/contract/artifactRoleRegistry';

export function basename(value: string): string {
  return value.split('/').filter(Boolean).pop() || value;
}

export function resolvePath(filePath: string, workingDirectory?: string | null): string {
  const trimmed = filePath.trim();
  if (!trimmed) return trimmed;
  if (trimmed.startsWith('/') || trimmed.startsWith('~') || /^[a-z]+:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return workingDirectory ? `${workingDirectory.replace(/\/+$/, '')}/${trimmed}` : trimmed;
}

interface MessageFileArtifact {
  messageId: string;
  createdAt: number;
  /** 解析后的路径（相对路径按工作目录补全），也是产物列表里同一条去重键的依据 */
  path: string;
  title: string;
  role: 'deliverable' | 'material';
  file: WorkspacePreviewFileRef;
}

export function collectMessageFileArtifacts(
  messages: Message[],
  workingDirectory?: string | null,
): MessageFileArtifact[] {
  const collected: MessageFileArtifact[] = [];
  for (const message of messages) {
    const artifacts = [
      ...(message.metadata?.replyFileArtifacts ?? []),
      ...(message.metadata?.backgroundTaskResult?.artifacts ?? []),
    ];
    for (const artifact of collectToolArtifactsFromMetadata({ artifacts })) {
      const role = resolveArtifactRole(artifact);
      if (!artifact.path || (role !== 'deliverable' && role !== 'material')) continue;
      const path = resolvePath(artifact.path, workingDirectory);
      if (!path) continue;
      const title = artifact.label || basename(path);
      collected.push({
        messageId: message.id,
        createdAt: message.timestamp,
        path,
        title,
        role,
        file: {
          path,
          name: artifact.name || title,
          mimeType: artifact.mimeType,
          size: artifact.sizeBytes,
          sha256: artifact.sha256,
        },
      });
    }
  }
  return collected;
}
