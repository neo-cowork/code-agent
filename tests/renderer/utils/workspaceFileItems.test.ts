// ============================================================================
// 右栏产物 / 聊天流文件卡：命令写出的文件列得出来
// （N-FIX-DELIVERABLE-CHECK-FALSE-NOT-GENERATED-CSV）
//
// realrun141：右栏产物只列了 make_xlsx.py，没列脚本写出的 11月流水.xlsx。宿主侧现在把
// 命令输出里报告、盘上核对过的文件挂进工具结果（与 Write 产物同一条产物链），最终回复
// 链接到的新文件、后台任务写出的文件挂在消息上。这里从渲染侧的生产入口验列得出来、不重复。
// ============================================================================
import { describe, expect, it } from 'vitest';
import type { Message, TraceTurn } from '../../../src/shared/contract';
import type { ToolArtifact } from '../../../src/shared/contract/artifactBlob';
import { buildWorkspacePreviewSections } from '../../../src/renderer/utils/workspacePreview';
import { buildArtifactOwnershipItems } from '../../../src/renderer/utils/artifactOwnership';

const WORKSPACE = '/Users/me/Neo-dev/任务_1129';
const LEDGER = '/Users/me/工作/记账';
const XLSX = `${LEDGER}/11月流水.xlsx`;
const SCRIPT = `${WORKSPACE}/make_xlsx.py`;

const XLSX_ARTIFACT: ToolArtifact = {
  artifactId: 'artifact_xlsx',
  kind: 'spreadsheet',
  role: 'deliverable',
  sourceTool: 'Bash',
  name: '11月流水.xlsx',
  path: XLSX,
  mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  sizeBytes: 7353,
  createdAt: '2026-11-29T11:22:01.352Z',
};

function toolMessage(id: string, name: string, result: Record<string, unknown>, timestamp = 10): Message {
  return {
    id: `${id}-call`,
    role: 'assistant',
    content: '',
    timestamp,
    toolCalls: [{ id, name, arguments: {}, result: { toolCallId: id, success: true, output: 'ok', ...result } }],
  };
}

/** 141 批的形状：Write 写脚本，Bash 跑脚本（输出里报了 xlsx 的路径）。 */
function batch141Messages(): Message[] {
  return [
    toolMessage('write-1', 'Write', {
      outputPath: SCRIPT,
      metadata: { artifact: { artifactId: 'artifact_script', kind: 'text', role: 'deliverable', sourceTool: 'Write', name: 'make_xlsx.py', path: SCRIPT } },
    }),
    toolMessage('bash-1', 'Bash', {
      output: `[cwd: ${WORKSPACE}]\nsaved: ${XLSX} 7353 bytes`,
      metadata: {
        process: { cwd: WORKSPACE },
        artifact: { artifactId: 'artifact_output', kind: 'process-output', sourceTool: 'Bash', name: 'Bash output' },
        artifacts: [XLSX_ARTIFACT],
      },
    }, 20),
  ];
}

function fileItems(messages: Message[]) {
  return buildWorkspacePreviewSections({ messages, workingDirectory: WORKSPACE }).items.filter((item) => item.file);
}

describe('buildWorkspacePreviewSections lists files written by commands', () => {
  it('batch-141 shape: the script-written xlsx is under Outputs next to the script, not the script alone', () => {
    const files = fileItems(batch141Messages());
    expect(files.map((item) => item.title)).toEqual(['11月流水.xlsx', 'make_xlsx.py']);
    const xlsx = files.find((item) => item.title === '11月流水.xlsx');
    expect(xlsx).toMatchObject({
      kind: 'spreadsheet',
      status: 'ready',
      file: { path: XLSX, name: '11月流水.xlsx', size: 7353 },
      source: { kind: 'tool', toolName: 'Bash' },
    });
    expect(xlsx?.actions?.map((action) => action.kind)).toContain('open');
  });

  it('a file written by a spawned background task is listed from the task-result row', () => {
    const taskResult: Message = {
      id: 'session-task-result-1',
      role: 'system',
      content: '[任务结果] 转把11｜已完成｜Excel 已经做好了',
      timestamp: 30,
      metadata: { backgroundTaskResult: { source: 'agent-result', taskId: 'task-1', shortName: '转把11', status: 'completed', summary: 'Excel 已经做好了', artifacts: [{ ...XLSX_ARTIFACT, label: '11月流水.xlsx' }] } },
    };
    const files = fileItems([toolMessage('write-1', 'Write', { outputPath: SCRIPT }), taskResult]);
    expect(files.map((item) => item.file?.path)).toEqual([XLSX, SCRIPT]);
    expect(files[0]).toMatchObject({ kind: 'spreadsheet', source: { kind: 'message', messageId: 'session-task-result-1' } });
  });

  it('a file linked only in the final reply is listed once, and not again when a tool already reported it', () => {
    const reply: Message = {
      id: 'final-1',
      role: 'assistant',
      content: `Excel 已经做好了：[11月流水.xlsx](${XLSX})`,
      timestamp: 20,
      metadata: { replyFileArtifacts: [XLSX_ARTIFACT] },
    };
    expect(fileItems([reply]).map((item) => item.file?.path)).toEqual([XLSX]);
    expect(fileItems([...batch141Messages(), reply]).filter((item) => item.file?.path === XLSX)).toHaveLength(1);
  });

  it('routes a reply-linked material entry to Materials rather than Deliverables, and skips receipts', () => {
    const reply: Message = {
      id: 'final-2',
      role: 'assistant',
      content: '来源表格',
      timestamp: 20,
      metadata: {
        replyFileArtifacts: [
          { ...XLSX_ARTIFACT, role: 'material' },
          { ...XLSX_ARTIFACT, artifactId: 'artifact_receipt', path: `${WORKSPACE}/sent.txt`, name: 'sent.txt', role: 'receipt' },
        ],
      },
    };
    const sections = buildWorkspacePreviewSections({ messages: [reply], workingDirectory: WORKSPACE });
    expect(sections.items.filter((item) => item.file)).toEqual([]);
    expect(sections.materialItems.map((item) => item.file?.path)).toEqual([XLSX]);
  });

  it('places reply-registered intermediate JSON once in Materials while Deliverables lists only the PPTX', () => {
    const pptxPath = `${WORKSPACE}/门店销售分析.pptx`;
    const jsonPath = `${WORKSPACE}/sales_agg.json`;
    const scriptPath = `${WORKSPACE}/build_ppt.py`;
    const pptxArtifact: ToolArtifact = {
      artifactId: 'artifact_pptx',
      kind: 'document',
      role: 'deliverable',
      sourceTool: 'assistant',
      name: '门店销售分析.pptx',
      path: pptxPath,
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      sizeBytes: 542526,
      createdAt: '2026-12-10T10:17:00.000Z',
    };
    const jsonArtifact: ToolArtifact = {
      artifactId: 'artifact_json',
      kind: 'text',
      role: 'material',
      sourceTool: 'assistant',
      name: 'sales_agg.json',
      path: jsonPath,
      mimeType: 'application/json',
      sizeBytes: 18650,
      createdAt: '2026-12-10T10:17:00.000Z',
    };
    const scriptArtifact: ToolArtifact = {
      artifactId: 'artifact_py',
      kind: 'text',
      role: 'material',
      sourceTool: 'Write',
      name: 'build_ppt.py',
      path: scriptPath,
      mimeType: 'text/x-python',
      sizeBytes: 34581,
      createdAt: '2026-12-10T10:16:00.000Z',
    };
    const messages: Message[] = [
      toolMessage('write-py', 'Write', {
        outputPath: scriptPath,
        metadata: { artifact: scriptArtifact },
      }, 10),
      {
        id: 'bg-result-1',
        role: 'system',
        content: '[任务结果] 门店销售PPT｜已完成',
        timestamp: 20,
        metadata: {
          backgroundTaskResult: {
            source: 'agent-result',
            taskId: 'task-ppt',
            shortName: '门店销售PPT',
            status: 'completed',
            summary: '已完成 10 页 PPT',
            artifacts: [
              { ...pptxArtifact, label: '门店销售分析.pptx' },
              { ...jsonArtifact, label: 'sales_agg.json' },
            ],
          },
        },
      },
      {
        id: 'final-ppt',
        role: 'assistant',
        content: 'PPT 已生成，附中间汇总 sales_agg.json 与脚本 build_ppt.py',
        timestamp: 30,
        metadata: {
          replyFileArtifacts: [pptxArtifact, jsonArtifact, { ...scriptArtifact, sourceTool: 'assistant' }],
        },
      },
    ];

    const sections = buildWorkspacePreviewSections({ messages, workingDirectory: WORKSPACE });
    expect(sections.items.map((item) => item.file?.path)).toEqual([pptxPath]);
    expect(sections.materialItems.filter((item) => item.file?.path === jsonPath)).toHaveLength(1);
    expect(sections.materialItems.filter((item) => item.file?.path === scriptPath)).toHaveLength(1);
    expect(sections.materialItems.find((item) => item.file?.path === scriptPath)?.source).toMatchObject({ kind: 'tool', toolName: 'Write' });
    expect(sections.materialItems.map((item) => item.file?.path)).toEqual([scriptPath, jsonPath]);
  });

  it('routes a reply-only intermediate JSON alongside a PPTX to Materials once and keeps Deliverables PPTX-only', () => {
    const pptxPath = `${WORKSPACE}/门店销售分析.pptx`;
    const jsonPath = `${WORKSPACE}/sales_agg.json`;
    const reply: Message = {
      id: 'final-reply-only',
      role: 'assistant',
      content: '已完成 门店销售分析.pptx，过程数据见 sales_agg.json',
      timestamp: 40,
      metadata: {
        replyFileArtifacts: [
          {
            artifactId: 'artifact_pptx_reply',
            kind: 'document',
            role: 'deliverable',
            sourceTool: 'assistant',
            name: '门店销售分析.pptx',
            path: pptxPath,
            createdAt: '2026-12-10T10:17:00.000Z',
          },
          {
            artifactId: 'artifact_json_reply',
            kind: 'text',
            role: 'material',
            sourceTool: 'assistant',
            name: 'sales_agg.json',
            path: jsonPath,
            createdAt: '2026-12-10T10:17:00.000Z',
          },
        ],
      },
    };
    const sections = buildWorkspacePreviewSections({ messages: [reply], workingDirectory: WORKSPACE });
    expect(sections.items.map((item) => item.file?.path)).toEqual([pptxPath]);
    expect(sections.materialItems.map((item) => item.file?.path)).toEqual([jsonPath]);
  });

  it('resolves a relative reply-linked path against the working directory', () => {
    const reply: Message = {
      id: 'final-3',
      role: 'assistant',
      content: 'done',
      timestamp: 20,
      metadata: { replyFileArtifacts: [{ ...XLSX_ARTIFACT, path: 'out/11月流水.xlsx' }] },
    };
    expect(fileItems([reply]).map((item) => item.file?.path)).toEqual([`${WORKSPACE}/out/11月流水.xlsx`]);
  });
});

describe('buildArtifactOwnershipItems (message card)', () => {
  function turn(nodes: TraceTurn['nodes']): TraceTurn {
    return { turnNumber: 1, turnId: 'turn-1', status: 'completed', startTime: 1, endTime: 2, nodes };
  }

  const assistantNode: TraceTurn['nodes'][number] = {
    id: 'final-1',
    type: 'assistant_text',
    content: `Excel 已经做好了：[11月流水.xlsx](${XLSX})`,
    timestamp: 20,
    metadata: { replyFileArtifacts: [XLSX_ARTIFACT] },
  };

  it('a reply-linked file becomes a deliverable file item owned by the assistant', () => {
    const items = buildArtifactOwnershipItems(turn([assistantNode]), undefined, WORKSPACE);
    expect(items).toEqual([
      expect.objectContaining({ kind: 'file', role: 'deliverable', ownerKind: 'assistant', label: '11月流水.xlsx', path: XLSX }),
    ]);
    expect(items[0].fileMetadata).toEqual({ sha256: undefined, sizeBytes: 7353, mimeType: XLSX_ARTIFACT.mimeType });
  });

  it('the same file reported by a tool in the turn is listed once', () => {
    const toolNode: TraceTurn['nodes'][number] = {
      id: 'bash-1',
      type: 'tool_call',
      content: '',
      timestamp: 10,
      toolCall: { id: 'bash-1', name: 'Bash', args: {}, success: true, metadata: { artifacts: [XLSX_ARTIFACT] } },
    };
    const items = buildArtifactOwnershipItems(turn([toolNode, assistantNode]), undefined, WORKSPACE);
    expect(items.map((item) => item.path)).toEqual([XLSX]);
    expect(items[0]).toMatchObject({ ownerKind: 'tool' });
  });

  it('a non-deliverable reply-linked entry does not become an ownership item', () => {
    const items = buildArtifactOwnershipItems(turn([{ ...assistantNode, metadata: { replyFileArtifacts: [{ ...XLSX_ARTIFACT, role: 'material' }] } }]), undefined, WORKSPACE);
    expect(items.filter((item) => item.path === XLSX && item.role === 'deliverable')).toEqual([]);
  });
});
