import {
  markFileEvidenceResult,
  summarizeArtifactRepairFileEvidenceForObservation,
} from '../../src/host/agent/runtime/toolObservationSanitizers';

export const READ_RESULT_BODY = '     1\tfirst line\n     2\tsecond line';

export const RAW_READ_RESULT = `Read version digest: 0123456789abcdef
${READ_RESULT_BODY}

<document-evidence>{"path":"/tmp/notes.txt","digest":"0123456789abcdef","kind":"unclassified","roots":["/tmp/notes.txt"]}; local file content, source independence unverified</document-evidence>`;

export const GLOB_NO_MATCH_RESULT = 'No files matched the pattern';
export const GLOB_EMPTY_PAGE_RESULT = '(empty page)\n\nnextOffset: null';
export const LIST_DIRECTORY_EMPTY_RESULT = '(empty page)\n\nnextOffset: null';

const ARCHIVE_NOTICE =
  '[Full output saved to: /tmp/tool-results/result.txt — archive=tool_result:fixture; sha256=0123456789ab; bytes=42; use Read/Grep on this file to inspect the full output.]';

export const GLOB_PAGED_RESULT = `src/a.ts
src/b.ts

nextOffset: 2
${ARCHIVE_NOTICE}
[next-read] Before Edit or overwrite Write on any search result path, call Read on that exact file first.`;

export const LIST_DIRECTORY_PAGED_RESULT = `📁 src/
📄 README.md (42B)

nextOffset: 2
${ARCHIVE_NOTICE}
[next-read] Before Edit or overwrite Write on any listed file path, call Read on that exact file first.`;

export const GREP_NO_MATCH_RESULT = 'No matches found';
export const GREP_COMPLETE_RESULT = `src/a.ts:1:alpha

nextOffset: null`;
export const GREP_PAGED_RESULT = `src/a.ts:1:alpha

(showing 1-1 of 2 matches)
nextOffset: 1
${ARCHIVE_NOTICE}
[next-read] Before Edit or overwrite Write on any grep result file, call Read on that exact file first.`;

export const GREP_ARCHIVED_COMPLETE_RESULT = `src/a.ts:1:alpha

nextOffset: null
${ARCHIVE_NOTICE}
[next-read] Before Edit or overwrite Write on any grep result file, call Read on that exact file first.`;

export const PDF_SOURCE_TEXT = `家庭保洁服务合同
甲方：陈小雨
乙方：晴好家政服务有限公司
费用：每次 260 元，每月 1040 元，全年 12480 元。
\f`;

// Same header as finishPdfResult writes for the model, with the metadata it records beside it.
const PDF_TEXT_HEADER = `📄 PDF 分析结果
文件: 合同.pdf (0.07 MB)
页数: 1
处理方式: 本地文本抽取
说明: 以下是全部 1 页中可选中的所有文字，再次提取也不会多出内容，无需核对页数；图片（如扫描件）里的文字不在其中。

`;

export const READ_PDF_TEXT_RESULT = {
  output: PDF_TEXT_HEADER + PDF_SOURCE_TEXT,
  metadata: { processingMethod: 'text', fileSizeMB: 0.07, fileName: '合同.pdf', pageCount: 1, allPagesHaveText: true, sourceTextOffset: PDF_TEXT_HEADER.length },
};

// Built by the same host functions that feed tool_call_end, so the preview shape cannot drift from production.
export function longReadObservation() {
  const output = Array.from({ length: 123 }, (_, i) => `${String(i + 1).padStart(6)}\t- 第 ${i + 1} 条：每周一次上门保洁，每次 260 元。`).join('\n');
  const call = { name: 'Read', arguments: { file_path: '合同要点.md' } };
  return summarizeArtifactRepairFileEvidenceForObservation(
    markFileEvidenceResult(call, { toolCallId: 'read-long', success: true, output }),
    call,
  );
}
