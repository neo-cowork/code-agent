export interface RestoreWorkspaceFilesAtCheckpointRequest {
  sessionId: string;
  checkpointMessageId: string;
}

export interface RestoreWorkspaceFilesAtCheckpointResult {
  success: true;
  sessionId: string;
  checkpointMessageId: string;
  restoredFileCount: number;
  deletedFileCount: number;
  workspaceChanged: boolean;
  conversationChanged: false;
}

export type WorkspaceFileRestoreErrorCode =
  | 'INVALID_FILE_RESTORE_REQUEST'
  | 'SESSION_ACCESS_DENIED'
  | 'SESSION_RUNNING'
  | 'CHECKPOINT_NOT_FOUND'
  | 'WORKSPACE_FILE_RESTORE_FAILED';

export class WorkspaceFileRestoreError extends Error {
  readonly name = 'WorkspaceFileRestoreError';

  constructor(
    readonly code: WorkspaceFileRestoreErrorCode,
    message: string,
    readonly restoredFileCount = 0,
    readonly deletedFileCount = 0,
    readonly failedFileCount = 0,
  ) {
    super(`${code}: ${message}`);
  }
}

/** 一条没逐条问过用户的命令弄丢的原有文件；旧版本留 7 天。 */
export interface LostFileRecord {
  id: string;
  sessionId: string;
  /** 命令开始的时间，对话里按它归到对应的一轮。 */
  createdAt: number;
  root: string;
  files: Array<{
    path: string;
    kind: 'deleted' | 'overwritten';
    restored: boolean;
    /** 恢复时原处有另一份文件，它留在记录里，可以换回去。 */
    swappable?: boolean;
  }>;
}

export interface RestoreLostFilesResult {
  record: LostFileRecord | null;
  failed: string[];
}
