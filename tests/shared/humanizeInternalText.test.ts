import { describe, expect, it } from 'vitest';
import { humanizeInternalText } from '../../src/shared/humanizeInternalText';
import { detectInternalTextLeaks, type InternalTextFormat } from '../../src/shared/internalTextLeakDetect';

describe('humanizeInternalText', () => {
  it.each([
    ['zh', '`读取文件 → 写入文件`'],
    ['en', '`Read file → Write file`'],
  ] as const)('names every tool in an inline inventory without rewriting commands (%s)', (lang, expected) => {
    expect(humanizeInternalText('`read_file → write_file`', lang).text).toBe(expected);
    const command = '`cp read_file write_file`';
    expect(humanizeInternalText(command, lang).text).toBe(command);
  });
  it.each(['zh', 'en'] as const)('distinguishes file verification from prose in resumed thinking (%s)', (lang) => {
    const report = 'The report file is 合同审查报告.md in the working folder. ';
    const method = lang === 'en' ? 'reading the file' : '读取文件';
    for (const prefix of ['Verified by ', 'The report was checked by ', 'Confirmed via ']) {
      const visible = report + prefix + method + '.';
      expect(humanizeInternalText(report + prefix + 'Read.', lang).text).toBe(visible);
      expect(humanizeInternalText(visible, lang).text).toBe(visible);
    }
    const prose = 'Read the file. Sort by Read status. Written by Read. Verified by Read Receipts. Checked by Read-only access. Verified by Read.md.';
    expect(humanizeInternalText(prose, lang).text).toBe(prose);
  });

  it.each(['zh', 'en'] as const)('names slash-joined tool alternatives once in %s and leaves paths alone', (lang) => {
    const label = lang === 'en' ? 'Read document' : '读取文档';
    const plan = 'The prompt must include instructions to use the ReadDocument/read_pdf tool (not shell or text reading).';
    expect(humanizeInternalText(plan, lang).text).toBe(plan.replace('ReadDocument/read_pdf', label));
    expect(humanizeInternalText('Read it via ReadDocument/read_pdf.', lang).text).toBe(`Read it via ${label}.`);
    expect(humanizeInternalText('用 ReadDocument/read_pdf 读取', lang).text).toBe(`用 ${label} 读取`);
    for (const path of ['docs/ReadDocument/read_pdf', 'read_pdf/notes', 'https://example.com/ReadDocument/read_pdf']) {
      expect(humanizeInternalText(path, lang).text).toBe(path);
    }
  });

  it.each(['zh', 'en'] as const)('describes explicit Read limits in %s without changing ordinary verbs', (lang) => {
    const input = `Once the background task completes, I'll be notified. Then I'll Read the first 15 lines of the file (Read limit=15... actually "check only the first 15 lines" — use Read with limit=15) and answer the questions about fees.`;
    const instruction = lang === 'en' ? 'read only the first 15 lines' : '只读取前 15 行';
    expect(humanizeInternalText(input, lang).text).toBe(
      input.replace('Read limit=15', instruction).replace('use Read with limit=15', instruction),
    );
    expect(humanizeInternalText('Read limit=1', lang).text)
      .toBe(lang === 'en' ? 'read only the first line' : '只读取前 1 行');
    const prose = 'Read the contract. Read with care. Read limits are optional.';
    expect(humanizeInternalText(prose, lang).text).toBe(prose);
  });

  it.each(['zh', 'en'] as const)('labels explicit Read tool references from real thinking in %s and keeps ordinary verbs', (lang) => {
    const label = lang === 'en' ? 'Read file' : '读取文件';
    const wake = "The wake instructions say I can use the Read tool to check the results. The user's original request explicitly asked me to read the entire file once after completion and then convey the key points.";
    expect(humanizeInternalText(wake, lang).text).toBe(wake.replace('the Read tool', `the ${label} tool`));
    const plan = 'this is something I should do after the background task finishes: use Read to read the entire file in one go (no chunking) and report the conclusion.';
    expect(humanizeInternalText(plan, lang).text).toBe(plan.replace('use Read to', `use ${label} to`));
    // final2/zh and final2/en thinking: a call noun, and a verb-named tool listed after another tool.
    const chunk = 'I need to read the file in one Read call (no chunk splitting) and then report.';
    expect(humanizeInternalText(chunk, lang).text).toBe(chunk.replace('one Read call', `one ${label} call`));
    expect(humanizeInternalText('Check with ListDirectory/Read.', lang).text).toBe(lang === 'en'
      ? 'Check with View directory / Read file.' : 'Check with 查看目录 / 读取文件.');
    for (const path of ['ListDirectory/Read.md', 'docs/ListDirectory/Read', 'https://example.org/ListDirectory/Read']) {
      expect(humanizeInternalText(`Open with ${path}`, lang).text).toBe(`Open with ${path}`);
    }
    const listed = humanizeInternalText('I verified it with ListDirectory and Read.', lang).text;
    expect(listed).toBe(lang === 'en' ? 'I verified it with View directory and Read file.' : 'I verified it with 查看目录 and 读取文件.');
    expect(humanizeInternalText('Use Read and Edit to update it.', lang).text).toBe(lang === 'en'
      ? 'Use Read file and Edit file to update it.' : 'Use 读取文件 and 编辑文件 to update it.');
    expect(humanizeInternalText('Next, ListDirectory or Write the summary.', lang).text).toBe(lang === 'en'
      ? 'Next, View directory or Write file the summary.' : 'Next, 查看目录 or 写入文件 the summary.');
    const wake2 = 'The background task has completed. I should verify the deliverable exists. Let me check the file quickly with Read (read-only allowed this turn).';
    expect(humanizeInternalText(wake2, lang).text).toBe(wake2.replace('with Read (', `with ${label} (`));
    expect(humanizeInternalText('Then call Write on contract-summary.md, then using Edit again.', lang).text)
      .toBe(lang === 'en'
        ? 'Then call Write file on contract-summary.md, then using Edit file again.'
        : 'Then call 写入文件 on contract-summary.md, then using 编辑文件 again.');
    const prose = "Read the contract. Read with care. I'll Read the first lines. Use the read tool wisely. Writers use Readers to learn. How to Use Read Receipts. Open it with Read-only access. Read and Edit the draft, then work with Alice and Read the notes.";
    expect(humanizeInternalText(prose, lang).text).toBe(prose);
  });

  it.each(['zh', 'en'] as const)('shows abbreviated local paths from real thinking as file names in %s', (lang) => {
    const brief = '"Read the contract PDF document at /Users/.../合同/合同.pdf (read the PDF file directly, no shell commands for text extraction allowed). Organize the contract clause by clause into a detailed key points and risk explanation document, written to /Users/.../任务_1220_合同条款要点与风险说明整理/合同要点.md. Requirements: at least 120 lines;';
    const text = humanizeInternalText(brief, lang).text;
    expect(text).toBe(brief.replace('/Users/.../合同/合同.pdf', '合同.pdf').replace('/Users/.../任务_1220_合同条款要点与风险说明整理/合同要点.md', '合同要点.md'));
    expect(humanizeInternalText('Saved under /home/…/reports/ for review', lang).text).toBe('Saved under reports/ for review');
    for (const kept of [
      'Open /Users/alice/Documents/report.md now.',
      'See https://example.com/Users/.../a.md for the spec.',
      'Use ~/Documents/合同.pdf or ./Users/.../a.md.',
    ]) expect(humanizeInternalText(kept, lang).text).toBe(kept);
  });

  it('labels PDF and directory tools while preserving ordinary Read', () => {
    const input = 'Read: ReadDocument / read_pdf / ListDirectory';
    expect(humanizeInternalText(input, 'zh').text).toBe('Read: 读取文档 / 读取文档 / 查看目录');
    expect(humanizeInternalText(input, 'en').text).toBe('Read: Read document / Read document / View directory');
  });

  it.each(['zh', 'en'] as const)('hides isolated task roots and retains relative filenames in %s', (lang) => {
    const root = '/home/example/.ship/collect/work/test run/ui-shots/after/neo-data-work';
    const label = lang === 'en' ? 'Current task folder' : '当前任务文件夹';
    for (const task of ['任务_1221_合同 风险说明', 'Task_1221_delegate a background review']) {
      const dir = `${root}/${task}`;
      expect(humanizeInternalText(`Working directory: ${dir}. Save it there.`, lang).text)
        .toBe(`Working directory: ${label}. Save it there.`);
      expect(humanizeInternalText(`${dir} — note "review"\n${dir}/summary.md`, lang).text)
        .toBe(`${label} — note "review"\nsummary.md`);
      expect(humanizeInternalText(`保存到${dir}/合同要点.md，见 "${dir}/key terms.md"`, lang).text)
        .toBe('保存到合同要点.md，见 "key terms.md"');
    }
    for (const value of [`${root}/Contracts/a.pdf`, 'https://example.org/home/me/neo-data-work/Task_1221_review/a.md',
      'notes/neo-data-work/任务_1221_合同', '/home/me/neo-data-work/Task_notes/report.md']) {
      expect(humanizeInternalText(value, lang).text).toBe(value);
    }
  });

  it('keeps generated task paths relative without rewriting user directories or URLs', () => {
    const root = '/home/example/workspace/Neo';
    const relative = 'Task_1220_Contract review/terms.md';
    expect(humanizeInternalText(`Read ${root}/${relative}`, 'en').text).toBe(`Read ${relative}`);
    expect(humanizeInternalText(`保存到${root}/任务_1220_合同`).text).toBe('保存到任务_1220_合同');
    for (const value of [`${root}/Contracts/a.pdf`, `https://example.org${root}/${relative}`]) {
      expect(humanizeInternalText(value).text).toBe(value);
    }
  });

  it.each(['zh', 'en'] as const)('labels the background tool list in %s without changing prose', (lang) => {
    const list = 'The tools available: AskUserQuestion, Edit, Glob, ListDirectory, Read, ReadDocument, cancel_task, delegate_task, library_add, meeting_records, schedule_task, sleep_until, spawn_agent, steer_task, task_create, task_status, task_update, wake_on, wake_on_event.';
    const text = humanizeInternalText(`No declare_deliverables. ${list} Read and Edit the document.`, lang).text;
    expect(text).not.toMatch(/\w+_\w+|, Edit,|, Read,|ReadDocument|ListDirectory/);
    expect(text).toContain(lang === 'en' ? 'Edit file' : '编辑文件');
    expect(text).toContain(lang === 'en' ? 'Read file' : '读取文件');
    expect(text).toContain('Read and Edit the document.');
    expect(humanizeInternalText('Available tools: Edit, Read.', lang).text)
      .toBe(lang === 'en' ? 'Available tools: Edit file, Read file.' : 'Available tools: 编辑文件, 读取文件.');
  });

  const formatCases: Array<{
    format: InternalTextFormat;
    raw: string;
    expectedZhSubstring: string;
    expectedEnSubstring: string;
    expectCollapse: boolean;
  }> = [
    {
      format: 'uuid',
      raw: '3f2504e0-4f89-11d3-9a0c-0305e82c3301',
      expectedZhSubstring: '内部记录',
      expectedEnSubstring: 'Internal record',
      expectCollapse: true,
    },
    {
      format: 'session_id',
      raw: 'session_1762451092123_abcd12',
      expectedZhSubstring: '当前会话',
      expectedEnSubstring: 'Current session',
      expectCollapse: true,
    },
    {
      format: 'call_id',
      raw: 'toolu_01A2B3C4D5E6F7G8H9',
      expectedZhSubstring: '工具操作',
      expectedEnSubstring: 'Tool operation',
      expectCollapse: true,
    },
    {
      format: 'ou_id',
      raw: 'ou_98a7b6c5d4e3f2a1',
      expectedZhSubstring: '外部联系人',
      expectedEnSubstring: 'External contact',
      expectCollapse: true,
    },
    {
      format: 'internal_tool_name',
      raw: '正在使用 memory_search 配合 mcp__feishu__send_message 和 AskUserQuestion',
      expectedZhSubstring: '记忆检索',
      expectedEnSubstring: 'Memory search',
      expectCollapse: false,
    },
    {
      format: 'english_state_word',
      raw: 'accepted：任务已入队 · [running] id=bg_42 · interrupted: process crashed · tool call was cancelled · result was recorded · mail message · account work · mailbox INBOX · no outbound action attempted · run result carried no eventDecisions',
      expectedZhSubstring: '已接收：',
      expectedEnSubstring: 'Received: ',
      expectCollapse: false,
    },
    {
      format: 'sandbox_exec',
      raw: 'Command failed: sandbox-exec -f /tmp/seatbelt-profile.sb sh -c "echo hi"',
      expectedZhSubstring: '系统安全沙箱',
      expectedEnSubstring: 'macOS system sandbox',
      expectCollapse: true,
    },
    {
      format: 'temp_path',
      raw: 'Output written to /private/tmp/neo-run-98123/report.pdf and /var/folders/xx/abc1234567890/T/scratch',
      expectedZhSubstring: '临时文件（report.pdf）',
      expectedEnSubstring: 'temporary file (report.pdf)',
      expectCollapse: true,
    },
    {
      format: 'raw_json',
      raw: '{"status":"failed","code":"E_TIMEOUT","retryable":false}',
      expectedZhSubstring: '结构化技术详情已折叠',
      expectedEnSubstring: 'Structured details collapsed',
      expectCollapse: true,
    },
  ];

  it.each(formatCases)(
    'detects and humanizes format "$format" in both zh and en without leaving raw leak tokens',
    ({ format, raw, expectedZhSubstring, expectedEnSubstring, expectCollapse }) => {
      const leaks = detectInternalTextLeaks(raw);
      expect(leaks.map((l) => l.format)).toContain(format);

      const zhResult = humanizeInternalText(raw, 'zh');
      expect(zhResult.detectedFormats).toContain(format);
      expect(zhResult.text).toContain(expectedZhSubstring);
      expect(detectInternalTextLeaks(zhResult.text)).toEqual([]);

      const enResult = humanizeInternalText(raw, 'en');
      expect(enResult.detectedFormats).toContain(format);
      expect(enResult.text).toContain(expectedEnSubstring);
      expect(detectInternalTextLeaks(enResult.text)).toEqual([]);

      if (expectCollapse) {
        expect(zhResult.collapseIntoDetails).toEqual({
          action: 'collapse_into_details',
          label: '技术详情',
          details: raw.trim(),
        });
      } else {
        expect(zhResult.collapseIntoDetails).toBeUndefined();
      }
    },
  );

  // /private 前缀必须与路径在同一个 match 里整体吃掉，不允许残留孤儿 "/private"；
  // /var/tmp 也属于临时目录（N-FIX-HUMANIZE-TEMP-PATH-PRIVATE-PREFIX-LEFTOVER）。
  it.each([
    { raw: '/private/var/folders/xx/yyyy/T/neo/uploads/dogfood-upload-test.txt', name: 'dogfood-upload-test.txt' },
    { raw: '/var/folders/xx/yyyy/T/neo/uploads/dogfood-upload-test.txt', name: 'dogfood-upload-test.txt' },
    { raw: '/private/tmp/neo-run-98123/report.pdf', name: 'report.pdf' },
    { raw: '/tmp/neo-run-98123/report.pdf', name: 'report.pdf' },
    { raw: '/private/var/tmp/neo-upload/r.pdf', name: 'r.pdf' },
    { raw: '/var/tmp/neo-upload/r.pdf', name: 'r.pdf' },
  ])('rewrites macOS temp path $raw as one whole match in both zh and en', ({ raw, name }) => {
    const zh = humanizeInternalText(raw, 'zh');
    expect(zh.text).toBe(`临时文件（${name}）`);
    expect(zh.text).not.toContain('/private');
    expect(zh.text).not.toContain('/var');
    expect(detectInternalTextLeaks(zh.text)).toEqual([]);

    const en = humanizeInternalText(raw, 'en');
    expect(en.text).toBe(`temporary file (${name})`);
    expect(en.text).not.toContain('/private');
    expect(en.text).not.toContain('/var');
    expect(detectInternalTextLeaks(en.text)).toEqual([]);
  });

  it('recognizes additional variants across the 9 formats (session-work-*, call_*, oc_*, etc.)', () => {
    expect(detectInternalTextLeaks('session-work-20261107-alpha')[0]?.format).toBe('session_id');
    expect(detectInternalTextLeaks('call_abc123xyz789')[0]?.format).toBe('call_id');
    expect(detectInternalTextLeaks('oc_feishu_chat_998877')[0]?.format).toBe('ou_id');
    expect(detectInternalTextLeaks('/tmp/playwright-trace-123.zip')[0]?.format).toBe('temp_path');
    expect(detectInternalTextLeaks('read_file')[0]?.format).toBe('internal_tool_name');
    expect(detectInternalTextLeaks('NotebookEdit')[0]?.format).toBe('internal_tool_name');

    expect(detectInternalTextLeaks(humanizeInternalText('session-work-20261107-alpha', 'zh').text)).toEqual([]);
    expect(detectInternalTextLeaks(humanizeInternalText('call_abc123xyz789', 'zh').text)).toEqual([]);
    expect(detectInternalTextLeaks(humanizeInternalText('oc_feishu_chat_998877', 'zh').text)).toEqual([]);
  });

  it('passes ordinary Chinese and English prose through unchanged with zero false positives', () => {
    const proseSamples = [
      '已整理好本周的周报草稿，包含 3 个重点项目的交付进度与下周计划。',
      '定时任务将在每天早上 09:00 自动检查收件箱并汇总重要邮件。',
      'All 12 slides have been exported to your workspace folder.',
      'Please review the generated table and let me know if any column needs adjustment.',
      '正在读取项目文档并生成对比摘要',
      '任务已完成，共处理 8 封邮件（无需额外操作）。',
    ];

    for (const sample of proseSamples) {
      expect(detectInternalTextLeaks(sample)).toEqual([]);
      const zh = humanizeInternalText(sample, 'zh');
      expect(zh.text).toBe(sample);
      expect(zh.detectedFormats).toEqual([]);
      expect(zh.collapseIntoDetails).toBeUndefined();
    }
  });

  it('handover tool names are humanized in zh and en; ordinary prose is untouched', () => {
    const raw = 'call delegate_session after list_session_candidates (candidateSetId), then delegate_existing or create_new; MemoryRead, Glob';
    const zh = humanizeInternalText(raw, 'zh').text;
    const en = humanizeInternalText(raw, 'en').text;
    for (const name of ['delegate_session', 'list_session_candidates', 'candidateSetId', 'delegate_existing', 'create_new', 'MemoryRead', 'Glob']) {
      expect(zh).not.toContain(name);
      expect(en).not.toContain(name);
    }
    expect(zh).toContain('转交到另一个会话');
    expect(en).toContain('Hand off to another chat');
    const prose = 'Globally, the user wants a new chat for the picnic plan.';
    expect(humanizeInternalText(prose, 'en')).toEqual({ text: prose, detectedFormats: [] });
  });

  const STORAGE_UUID = '3f2504e0-4f89-11d3-9a0c-0305e82c3301';

  it('collapses a UUID directory path to the file name in zh and en', () => {
    const samples = [
      `/Users/me/.code-agent/uploads/${STORAGE_UUID}/notes.txt`,
      `…/${STORAGE_UUID}/notes.txt`,
      `.../${STORAGE_UUID}/notes.txt`,
    ];
    for (const raw of samples) {
      for (const lang of ['zh', 'en'] as const) {
        const text = humanizeInternalText(raw, lang).text;
        expect(text).toBe('notes.txt');
        expect(text).not.toContain('内部记录');
        expect(text).not.toMatch(/internal record/i);
        expect(text).not.toContain(STORAGE_UUID);
        expect(detectInternalTextLeaks(text)).toEqual([]);
      }
    }
    expect(humanizeInternalText(`读取了 …/${STORAGE_UUID}/notes.txt`, 'zh').text).toBe('读取了 notes.txt');
    expect(humanizeInternalText(`Read …/${STORAGE_UUID}/notes.txt`, 'en').text).toBe('Read notes.txt');
    expect(humanizeInternalText(`…/${STORAGE_UUID}/会议笔记.txt`, 'zh').text).toBe('会议笔记.txt');
  });

  it('keeps prose glued to a storage path and still drops the UUID directory', () => {
    const glued = `我已经把文件保存到/Users/me/.code-agent/uploads/${STORAGE_UUID}/notes.txt中`;
    const text = humanizeInternalText(glued, 'zh').text;
    expect(text).toBe('我已经把文件保存到notes.txt中');
    expect(text).not.toContain(STORAGE_UUID);
    expect(text).not.toContain('内部记录');
    const comma = humanizeInternalText(`saved to /Users/me/.code-agent/uploads/${STORAGE_UUID}/notes.txt, then left`, 'en').text;
    expect(comma).toBe('saved to notes.txt, then left');
    expect(humanizeInternalText(`file_path=/Users/me/.code-agent/uploads/${STORAGE_UUID}/notes.txt`, 'en').text)
      .toBe('file_path=notes.txt');
    const url = humanizeInternalText(`https://example.com/uploads/${STORAGE_UUID}/notes.txt`, 'zh').text;
    expect(url).toContain('https://');
    expect(url).not.toContain(STORAGE_UUID);
    expect(url).toContain('内部记录');
  });

  it('leaves a workspace-relative path unchanged', () => {
    expect(humanizeInternalText('读取了 docs/报告.md', 'zh').text).toBe('读取了 docs/报告.md');
    expect(humanizeInternalText('Read src/notes/weekly.md', 'en').text).toBe('Read src/notes/weekly.md');
    expect(humanizeInternalText('读取了 …/docs/报告.md', 'zh').text).toBe('读取了 …/docs/报告.md');
  });

  it('keeps the in-place record replacement when the file name itself contains a UUID', () => {
    const fileUuid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    const raw = `…/${STORAGE_UUID}/${fileUuid}.pdf`;
    expect(humanizeInternalText(raw, 'zh').text).toBe('…/内部记录/内部记录.pdf');
    expect(humanizeInternalText(raw, 'en').text).toBe('…/internal record/internal record.pdf');
  });

  it('still collapses a temp path that also has a UUID directory', () => {
    const raw = `/tmp/${STORAGE_UUID}/notes.txt`;
    expect(humanizeInternalText(raw, 'zh').text).toBe('临时文件（notes.txt）');
    expect(humanizeInternalText(raw, 'en').text).toBe('temporary file (notes.txt)');
  });

  it('internal `active` state forms are humanized; ordinary prose with "active" is unchanged', () => {
    const raw = 'state is active; {"status":"active"}; status: active; `active`; Active: 1/1d';
    const zh = humanizeInternalText(raw, 'zh').text;
    const en = humanizeInternalText(raw, 'en').text;
    for (const out of [zh, en]) expect(out).not.toMatch(/state is active|status: active|"status"|`active`|1\/1d/);
    expect(zh).toContain('状态：进行中');
    expect(zh).toContain('活跃会话 1 个');
    expect(en).toContain('Status: in progress');
    expect(en).toContain('Active chats: 1');
    for (const prose of ["There's an active background task", 'no background tasks active', 'the status of active tasks']) {
      expect(humanizeInternalText(prose, 'en')).toEqual({ text: prose, detectedFormats: [] });
    }
  });
  const userOwnedTmpPathFixtures = [
    '~/work/tmp/旧导出/a.txt',
    '~/projects/var/tmp/x',
    '放到后台帮我把 ~/work/tmp/r',
    '~/文档/tmp/x',
  ];

  it.each(userOwnedTmpPathFixtures)('keeps user-owned tmp/var path unchanged in zh: %s', (raw) => {
    const result = humanizeInternalText(raw, 'zh');
    expect(result.text).toBe(raw);
    expect(result.detectedFormats).not.toContain('temp_path');
    expect(result.text).not.toContain('临时工作文件');
  });

  it.each(userOwnedTmpPathFixtures)('keeps user-owned tmp/var path unchanged in en: %s', (raw) => {
    const result = humanizeInternalText(raw, 'en');
    expect(result.text).toBe(raw);
    expect(result.detectedFormats).not.toContain('temp_path');
    expect(result.text).not.toContain('temporary workspace file');
  });

  it.each([
    {
      raw: '/tmp/abc123def456',
      zh: '临时工作文件',
      en: 'temporary workspace file',
    },
    {
      raw: '/private/var/folders/xx/T/neo-1/out.png',
      zh: '临时文件（out.png）',
      en: 'temporary file (out.png)',
    },
    {
      raw: '已保存到/tmp/neo-x/out.png',
      zh: '已保存到临时文件（out.png）',
      en: '已保存到temporary file (out.png)',
    },
    {
      raw: '已用Python/Node生成图片，保存在/tmp/neo-1/out.png',
      zh: '已用Python/Node生成图片，保存在临时文件（out.png）',
      en: '已用Python/Node生成图片，保存在temporary file (out.png)',
    },
    {
      raw: '输出：docs/a.md、/tmp/neo/b.png',
      zh: '输出：docs/a.md、临时文件（b.png）',
      en: '输出：docs/a.md、temporary file (b.png)',
    },
    {
      raw: '"/var/tmp/x.log"',
      zh: '"临时文件（x.log）"',
      en: '"temporary file (x.log)"',
    },
  ])('still rewrites a real system temp path in zh and en: $raw', ({ raw, zh, en }) => {
    expect(humanizeInternalText(raw, 'zh').text).toBe(zh);
    expect(humanizeInternalText(raw, 'en').text).toBe(en);
    expect(detectInternalTextLeaks(raw).map((leak) => leak.format)).toContain('temp_path');
  });
});

it('reports project ids only in directory segments and preserves terminal ids and URLs', () => {
  expect(detectInternalTextLeaks('…/proj_abc123def456/x.md')).toEqual([
    { format: 'project_id', sample: 'proj_abc123def456' },
  ]);
  expect(humanizeInternalText('Saved (proj_unsorted/x.md), then reopened it.', 'en').text)
    .toBe('Saved (x.md), then reopened it.');
  for (const text of [
    'Use proj_abc123def456 for the project.',
    '…/proj_unsorted/proj_abc123def456',
    'https://example.com/proj_unsorted/x.md',
    'backup-proj_unsorted/x.md',
    '…/proj_short/x.md',
  ]) {
    expect(humanizeInternalText(text, 'en').text).toBe(text);
  }
  expect(detectInternalTextLeaks('Use proj_abc123def456 or backup-proj_unsorted/x.md.')).toEqual([]);
});

describe.each(['zh', 'en'] as const)('tool reference regression matrix (%s)', (language) => {
  const convertedCases: ReadonlyArray<{ label: string; input: string; zh: string; en: string; rawTokens: string[] }> = [
    {
      label: 'declared aliases (web_search + ask_user_question)',
      input: '先用 web_search 查资料，再用 ask_user_question 确认范围',
      zh: '先用 联网搜索 查资料，再用 询问用户 确认范围',
      en: '先用 Web search 查资料，再用 Ask a question 确认范围',
      rawTokens: ['web_search', 'ask_user_question'],
    },
    {
      label: 'declared aliases (memory_write + proposeCanvasOps)',
      input: 'Next: memory_write and proposeCanvasOps.',
      zh: 'Next: 保存到记忆 and 建议修改画布.',
      en: 'Next: Save to memory and Suggest canvas changes.',
      rawTokens: ['memory_write', 'proposeCanvasOps'],
    },
    {
      label: 'registered names (read_xlsx + get_window_state + MemoryWrite)',
      input: 'Run read_xlsx, get_window_state, MemoryWrite.',
      zh: 'Run 读取表格, 查看窗口状态, 保存到记忆.',
      en: 'Run Read spreadsheet, Inspect window state, Save to memory.',
      rawTokens: ['read_xlsx', 'get_window_state', 'MemoryWrite'],
    },
    {
      label: 'unregistered mcp__ tool',
      input: 'Pending: mcp__acme-crm__close_deal.',
      zh: 'Pending: Acme Crm · 外部工具.',
      en: 'Pending: Acme Crm · External tool.',
      rawTokens: ['mcp__acme-crm__close_deal'],
    },
    {
      label: 'dotted MCP service name (r3)',
      input: 'Pending: mcp__acme.crm__close_invoice.',
      zh: 'Pending: Acme.crm · 外部工具.',
      en: 'Pending: Acme.crm · External tool.',
      rawTokens: ['mcp__acme.crm__close_invoice'],
    },
  ];

  it.each(convertedCases)('converts and detects $label', ({ input, zh, en, rawTokens }) => {
    const expected = language === 'zh' ? zh : en;
    expect(humanizeInternalText(input, language).text).toBe(expected);
    const leaks = detectInternalTextLeaks(input);
    for (const token of rawTokens) {
      expect(leaks).toContainEqual({ format: 'internal_tool_name', sample: token });
    }
  });

  const preservedCases: ReadonlyArray<{ label: string; input: string }> = [
    { label: 'user identifiers (readFile / taskList)', input: 'Fix readFile and update `taskList`.' },
    { label: 'ordinary words that are alias keys', input: 'Use search, read, write, edit, append, bash, grep, glob, screenshot, Computer in prose.' },
    { label: 'file names', input: 'Edit web_search.ts, MemoryWrite.md and read_xlsx.json.' },
    { label: 'URLs', input: 'https://example.test/web_search?tool=mcp__acme-crm__close_deal&next=ask_user_question' },
    { label: 'POSIX and Windows paths', input: 'Open ~/notes/web_search, docs/MemoryWrite or C:\\notes\\web_search.' },
    { label: 'inline shell command', input: 'Run `printf "%s" web_search MemoryWrite` from the repo.' },
    { label: 'prompt shell line', input: '$ echo web_search mcp__acme-crm__close_deal' },
    { label: 'fenced bash block', input: '```bash\necho web_search mcp__acme.crm__close_invoice\n```' },
  ];

  it.each(preservedCases)('preserves $label unchanged', ({ input }) => {
    expect(humanizeInternalText(input, language).text).toBe(input);
  });

  it('preserves multi-word literal targets while still converting unpreserved tool leaks outside them', () => {
    const fileStep = language === 'zh' ? '请求写入 mail_send report.txt' : 'Request to write mail_send report.txt';
    expect(humanizeInternalText(fileStep, language, { preserveToolLiterals: ['mail_send report.txt'] }).text).toBe(fileStep);
    const searchStep = language === 'zh' ? '搜索 mail_send failed' : 'Search mail_send failed';
    expect(humanizeInternalText(searchStep, language, { preserveToolLiterals: ['mail_send failed'] }).text).toBe(searchStep);
    const mixed = humanizeInternalText('read_file: mail_send report.txt', language, {
      preserveToolLiterals: ['mail_send report.txt'],
    }).text;
    expect(mixed).toBe(language === 'zh' ? '读取文件: mail_send report.txt' : 'Read file: mail_send report.txt');
  });
});
