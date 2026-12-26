// ============================================================================
// WorkflowPanel - 工作流全屏页面（集成 DAGViewer）
// Session 5: React Flow 可视化
// ============================================================================

import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { humanizeInternalText } from '@shared/humanizeInternalText';
import { Workflow } from 'lucide-react';
import { DAGViewer } from './DAGViewer';
import { useCurrentDAG, useDAGList } from '../../../stores/dagStore';
import { useSessionStore } from '../../../stores/sessionStore';
import { useAppStore } from '../../../stores/appStore';
import { workflowGraph } from '../../../i18n/workflowGraph';
import { Button } from '../../primitives/Button';
import { FullScreenPage, FullScreenPageHeader } from '../shared/FullScreenPage';

interface WorkflowPanelProps {
  /** 关闭回调 */
  onClose?: () => void;
}

/**
 * 工作流全屏页面
 */
export const WorkflowPanel = memo(({ onClose }: WorkflowPanelProps) => {
  const language = useAppStore(state => state.language);
  const copy = workflowGraph[language];
  const sessionId = useSessionStore(state => state.currentSessionId);
  const dagList = useDAGList(sessionId);
  const workflow = useCurrentDAG();
  const chat = dagList.find(dag => dag.chatTurn);
  const [selection, setSelection] = useState<{ scope?: string; id: string }>();
  const scope = chat?.dagId ?? sessionId ?? undefined;
  const selected = selection?.scope === scope && dagList.find(dag => dag.dagId === selection?.id);
  const currentDAG = selected || chat || workflow;
  const view = useMemo(() => {
    if (!currentDAG?.chatTurn) return currentDAG;
    return {
      ...currentDAG,
      nodes: currentDAG.nodes.map(node => {
        const text = humanizeInternalText(node.data.description ?? '', language).text;
        const description = text.length > 96 ? text.slice(0, 96).replace(/\s+\S*$/, '') + '…' : text;
        return {
          ...node,
          data: { ...node.data, description, name: copy.chat, role: undefined, chatStatus: copy[node.data.status] },
        };
      }),
    };
  }, [currentDAG, copy, language]);

  // 处理关闭
  const handleClose = useCallback(() => {
    onClose?.();
  }, [onClose]);

  // ESC 键关闭
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleClose]);

  return (
    <FullScreenPage testId="workflow-panel">
      <FullScreenPageHeader
        icon={<Workflow className="h-4 w-4 text-badge-info" />}
        title={copy.title}
        description={copy.description}
        onClose={handleClose}
        actions={(
          <>
          {/* DAG 选择器（多个 DAG 时显示） */}
          {dagList.length > 1 && (
            <div
              className="flex items-center gap-1"
            >
              {dagList.map((dag) => (
                <Button
                  key={dag.dagId}
                  size="sm"
                  variant="secondary"
                  aria-pressed={currentDAG?.dagId === dag.dagId}
                  className="aria-pressed:bg-blue-600 aria-pressed:text-white"
                  onClick={() => setSelection({ scope, id: dag.dagId })}
                >
                  {dag.chatTurn ? copy.chat : dag.name}
                </Button>
              ))}
            </div>
          )}
          {/* 状态指示器 */}
          {currentDAG && (
            <DAGStatusBadge status={currentDAG.status} label={copy[currentDAG.status]} />
          )}
          </>
        )}
      />

      {/* DAG 视图 - 占据剩余空间 */}
      <div className="flex-1 min-h-0" data-dag-id={view?.dagId}>
        <DAGViewer
          key={view?.dagId}
          dagState={view}
          height="100%"
          showMiniMap={true}
          showControls={true}
          emptyMessage={copy.empty}
        />
      </div>
    </FullScreenPage>
  );
});

WorkflowPanel.displayName = 'WorkflowPanel';

/**
 * DAG 状态徽章
 */
const DAGStatusBadge = memo(({ status, label }: { status: string; label: string }) => {
  const statusConfig: Record<string, string> = {
    idle: 'bg-gray-500',
    running: 'bg-blue-500',
    paused: 'bg-yellow-500',
    completed: 'bg-green-500',
    failed: 'bg-red-500',
    cancelled: 'bg-gray-500',
  };

  const config = statusConfig[status] || statusConfig.idle;

  return (
    <span className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs font-medium ${config} text-white`}>
      <span className={`w-1.5 h-1.5 rounded-full bg-white ${status === 'running' ? 'animate-ping' : ''}`} />
      {label}
    </span>
  );
});

DAGStatusBadge.displayName = 'DAGStatusBadge';

export default WorkflowPanel;
