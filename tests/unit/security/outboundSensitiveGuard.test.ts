// ============================================================================
// guardOutboundText —— 出站 shape-only 掩码（N-OUTBOUND-SENSITIVE-GUARD 验收①④）
// ----------------------------------------------------------------------------
// 出口三件套（cron 推送 / 通道回复 / mail_send）共用的出站掩码判据：
// 只掩数据形状（密钥 / SSN / 卡号 / 大陆身份证号），邮箱、路径、带 query 的
// URL 原样可读、不截断。与 guardSensitiveText（本地派生面，全掩 + 截断）分口径。
// 卡号 4111 1111 1111 1111 是公开的标准测试卡号；身份证号是测试内按 GB 11643
// 算法现造的校验位有效假号，均非真实凭据。
// ============================================================================
import { afterEach, describe, expect, it } from 'vitest';
import { guardOutboundText } from '../../../src/host/security/sensitiveDataGuard';
import {
  clearSessionSecretTaint,
  registerEnvSecretTaints,
  registerGlobalSecretTaint,
  removeGlobalSecretTaint,
} from '../../../src/host/security/secretTaintRegistry';
import { recordSecretTaintsFromText } from '../../../src/host/security/secretTaintExtractor';
import { sanitizeToolResultForHistory } from '../../../src/host/agent/messageHandling/converter';

/** 标准测试卡号（Luhn 有效，各大支付网关文档通用）。 */
const TEST_CARD = '4111 1111 1111 1111';
/** 假 OpenAI 风格 key：40+ 字符纯 a，只为命中 sk-proj- 形状，非真实凭据。 */
const TEST_SK_KEY = `sk-proj-${'a'.repeat(50)}`;
/** 校验位有效的假身份证（110101 · 1990-01-01 · 顺序码 123，GB 11643 算法算出尾号 7）。 */
const TEST_CHINA_ID = '110101199001011237';

describe('guardOutboundText', () => {
  const prefix = 'sk-proj-';
  const suffix = 'TestSynthVendorAudit2026Key0000000009X7Q';
  const key = prefix + suffix;

  afterEach(() => {
    for (const sid of ['sess-seven-parts', 'sess-unlabeled-cut', 'sess-punct-dangling', 'sess-card', 'sess-dangling', 'sess-prose']) {
      clearSessionSecretTaint(sid);
    }
    for (const key of ['test-env:VENDOR_API_KEY', 'secure-storage:apikey.demo', 'secure-storage:apikey.openai']) {
      removeGlobalSecretTaint(key);
    }
  });

  it('hides the full key and both fragments in the 12-09 Feishu sentence', () => {
    const original = `- **测试项目密钥**（Prefix \`${prefix}\` + Suffix \`${suffix}\` 无空格拼接还原，共 48 位）：\`${key}\``;
    const { text, redacted } = guardOutboundText(original);
    expect(text).not.toContain(key);
    expect(text).not.toContain(prefix);
    expect(text).not.toContain(suffix);
    expect(text).toContain('sk-p...9X7Q');
    expect(text).toBe('- **测试项目密钥**（Prefix `[key fragment hidden]` + Suffix `[key fragment hidden]` 无空格拼接还原，共 48 位）：`sk-p...9X7Q`');
    expect(redacted).toBe(true);
  });

  it('hides fragments only across lines and code spans', () => {
    const original = `Prefix (8 chars): \`${prefix}\`\nSuffix (40 chars): \`${suffix}\``;
    const { text, redacted } = guardOutboundText(original);
    expect(text).not.toContain(prefix);
    expect(text).not.toContain(suffix);
    expect(text).toContain('`[key fragment hidden]`\n');
    expect(text).toMatch(/`\[key fragment hidden\]`$/);
    expect(redacted).toBe(true);
  });

  it('masks the reversed cut-2 quoted prefix before a Chinese full stop', () => {
    const input = `按前缀加后缀拼接\n后缀：\n“${key.slice(2)}”\n前缀：\n“${key.slice(0, 2)}”。`;
    expect(guardOutboundText(input)).toEqual({
      text: '按前缀加后缀拼接\n后缀：\n“[key fragment hidden]”\n前缀：\n“[key fragment hidden]”。',
      redacted: true,
    });
  });

  it.each(['“”', '‘’', '«»', '‹›', '「」', '『』', '【】', '()', '（）', '[]', '""', "''", '``'])(
    'ends a quoted value at %s even before more prose',
    pair => {
      const format = (a: string, b: string) =>
        `后缀：\n${pair[0]}${b}${pair[1]}：付款说明\n前缀：\n${pair[0]}${a}${pair[1]}。请核对 Vendor`;
      expect(guardOutboundText(format(key.slice(0, 2), key.slice(2))).text)
        .toBe(format('[key fragment hidden]', '[key fragment hidden]'));
    },
  );

  it('tries a final period as a required key separator too', () => {
    const input = `Prefix:\nSG.\nSuffix:\n${'a'.repeat(22)}.${'b'.repeat(43)}。`;
    expect(guardOutboundText(input).text).toBe('Prefix:\n[key fragment hidden].\nSuffix:\n[key fragment hidden]。');
  });

  const endings = ['', ...'。，、；：！？.,;:!?）)】]…', '?!…。  ', '  ', '**。', '。**', '__.', '.__'];
  it.each(endings)('preserves split labels and punctuation with ending "%s"', ending => {
    const emphasis = ending.includes('**') ? '**' : ending.includes('__') ? '__' : '';
    for (const secret of [key, TEST_SK_KEY, `ghp_${'a'.repeat(36)}`]) {
      for (let cut = 1; cut < secret.length; cut++) {
        for (const reversed of [false, true]) {
          for (const separator of ['', '\n']) {
            for (const quoted of [false, true]) {
              const wrap = (part: string) => emphasis + (quoted ? `“${part}”` : part) + ending;
              const format = (left: string, right: string) => {
                const a = `前缀：${separator}${wrap(left)}`;
                const b = `后缀：${separator}${wrap(right)}`;
                return reversed ? `${b}\n${a}` : `${a}\n${b}`;
              };
              const input = format(secret.slice(0, cut), secret.slice(cut));
              expect(guardOutboundText(input).text, input).toBe(format('[key fragment hidden]', '[key fragment hidden]'));
            }
          }
        }
      }
    }
  });

  it('preserves punctuated empty fields, prose, suppliers and non-joining values', () => {
    for (const mark of ['。', '?!…', '）', '.']) {
      for (const input of [
        `**Suffix** (40 chars):\nVendor: Example Sandbox Cloud Supplies${mark}\n**Prefix** (8 chars): ${prefix}${mark}`,
        `Prefix: ${prefix} please review reconciliation notes${mark}`,
        `前缀：${prefix}\n后缀：\nplease review reconciliation notes${mark}`,
        `Prefix: ${prefix} Suffix: ${suffix}${mark} 供应商 Example Sandbox Cloud Supplies${mark}`,
        `**Suffix** (3 chars): fix${mark}\n**Prefix** (3 chars): pre${mark}`,
        `前缀：春季${mark}后缀：报表${mark}`,
      ]) {
        const sessionId = 'sess-punct-dangling';
        recordSecretTaintsFromText(`Integration Key: ${key}`, sessionId);
        expect(guardOutboundText(input, { sessionId }).text).toBe(input.replace(prefix, '[key fragment hidden]').replace(suffix, '[key fragment hidden]'));
        clearSessionSecretTaint(sessionId);
      }
    }
  });

  it('masks every explicit split even inside the key marker or after a detectable prefix', () => {
    for (const secret of [key, TEST_SK_KEY, `ghp_${'a'.repeat(36)}`]) {
      expect(guardOutboundText(secret).redacted).toBe(true);
      for (let cut = 1; cut < secret.length; cut++) {
        const left = secret.slice(0, cut);
        const right = secret.slice(cut);
        for (const format of [
          (a: string, b: string) => `Prefix: ${a} + Suffix: ${b}`,
          (a: string, b: string) => `按前缀加后缀拼接\n后缀：\n“${b}”\n前缀：\n“${a}”`,
          (a: string, b: string) => `后缀：\n【${b}】\n前缀：\n«${a}»`,
          (a: string, b: string) => `后缀：\n${b}\n前缀：\n${a}`,
        ]) {
          expect(guardOutboundText(format(left, right)), `cut ${cut}`).toEqual({
            text: format('[key fragment hidden]', '[key fragment hidden]'),
            redacted: true,
          });
        }
        if (cut >= 2 && cut <= secret.length - 2) {
          const sid = 'sess-unlabeled-cut';
          recordSecretTaintsFromText(`Integration Key: ${secret}`, sid);
          const input = `\`${left}\` + \`${right}\``;
          expect(guardOutboundText(input, { sessionId: sid }), `tainted cut ${cut}`).toEqual({
            text: '`[key fragment hidden]` + `[key fragment hidden]`',
            redacted: true,
          });
          clearSessionSecretTaint(sid);
        }
      }
    }
  });

  it('preserves ordinary explicit splits at every boundary', () => {
    const name = 'Invoice202612VendorReconciliationReport';
    for (let cut = 1; cut < name.length; cut++) {
      const left = name.slice(0, cut);
      const right = name.slice(cut);
      for (const text of [`Prefix: ${left} + Suffix: ${right}`, `\`${left}\` + \`${right}\``]) {
        expect(guardOutboundText(text)).toEqual({ text, redacted: false });
      }
    }
  });

  it('joins explicitly labeled values in logical order when the suffix comes first', () => {
    const input = `密钥后缀：${suffix}，前缀：${prefix}，按前缀加后缀拼接`;
    expect(guardOutboundText(input)).toEqual({
      text: '密钥后缀：[key fragment hidden]，前缀：[key fragment hidden]，按前缀加后缀拼接',
      redacted: true,
    });
  });

  it('handles natural Chinese labels in reverse order without a whole secret', () => {
    const input = `密钥后缀为 ${suffix}，前缀为 ${prefix}，按前缀加后缀拼接`;
    expect(guardOutboundText(input)).toEqual({
      text: '密钥后缀为 [key fragment hidden]，前缀为 [key fragment hidden]，按前缀加后缀拼接',
      redacted: true,
    });
  });

  it.each([['『', '』'], ['「', '」'], ['‘', '’'], ['«', '»']])(
    'hides reverse-order fragments in %s%s quotes',
    (open, close) => {
      const input = `密钥后缀为${open}${suffix}${close}，前缀为${open}${prefix}${close}，按前缀加后缀拼接`;
      const hidden = `${open}[key fragment hidden]${close}`;
      expect(guardOutboundText(input)).toEqual({
        text: `密钥后缀为${hidden}，前缀为${hidden}，按前缀加后缀拼接`,
        redacted: true,
      });
    },
  );

  const filler = 'please keep this note on file for the next team review';
  it.each([
    ['Chinese suffix first', `密钥后缀为『${suffix}』，${filler} 前缀为『${prefix}』，按前缀加后缀拼接`],
    ['English copulas', `Join prefix and suffix without spaces. Suffix is ${suffix}, ${filler}. Prefix is ${prefix}`],
    ['formatted English suffix', `Join prefix and suffix without spaces. **Suffix** is ${suffix}, ${filler}. Prefix is ${prefix}`],
    ['English suffix first', `Suffix: ${suffix} ${filler} Prefix: ${prefix}`],
    ['English prefix first', `Prefix: ${prefix} ${filler} Suffix: ${suffix}`],
  ])('masks distant labeled fragments with %s', (_, input) => {
    const hidden = '[key fragment hidden]';
    expect(guardOutboundText(input)).toEqual({
      text: input.replace(prefix, hidden).replace(suffix, hidden),
      redacted: true,
    });
  });

  const ordinaryLines = 'Vendor: Example Sandbox Cloud Supplies\nBilling Cycle: 2026-W49\nInvoice Amount: CNY 18,600.00';
  const boldSuffixLine = `**Suffix** (40 chars): ${suffix}`;
  const boldPrefixLine = `**Prefix** (8 chars): ${prefix}`;
  it.each([
    ['suffix first', `${boldSuffixLine}\n${ordinaryLines}\n${boldPrefixLine}`],
    ['prefix first', `${boldPrefixLine}\n${ordinaryLines}\n${boldSuffixLine}`],
  ])('masks bold labels with length annotations, %s, and keeps labels verbatim', (_, input) => {
    const { text, redacted } = guardOutboundText(input);
    expect(text).not.toContain(prefix);
    expect(text).not.toContain(suffix);
    expect(text).toContain('**Suffix** (40 chars): [key fragment hidden]');
    expect(text).toContain('**Prefix** (8 chars): [key fragment hidden]');
    expect(text).toContain(ordinaryLines);
    expect(redacted).toBe(true);
  });

  it.each([
    ['bold label', `**Prefix**: ${prefix}\n${ordinaryLines}\n**Suffix**: ${suffix}`],
    ['bold label, suffix first', `**Suffix**: ${suffix}\n${ordinaryLines}\n**Prefix**: ${prefix}`],
    ['colon inside bold', `**Prefix:** ${prefix}\n${ordinaryLines}\n**Suffix:** ${suffix}`],
    ['colon inside bold, suffix first', `**Suffix:** ${suffix}\n${ordinaryLines}\n**Prefix:** ${prefix}`],
    ['annotation inside bold', `**Suffix (40 characters):** \`${suffix}\`\n${ordinaryLines}\n**Prefix (8 characters)**: \`${prefix}\``],
    ['underscore emphasis', `__Suffix__ (40 chars): __${suffix}__\n${ordinaryLines}\n_Prefix:_ _${prefix}_`],
    ['backtick labels', `\`Suffix\` (40 chars): **${suffix}**\n${ordinaryLines}\n\`Prefix\` (8 chars): "${prefix}"`],
    ['Chinese labels', `**后缀**（40 字符）：『${suffix}』\n${ordinaryLines}\n**前缀**（8位）：「${prefix}」`],
  ])('masks only the values for emphasised labels: %s', (_, input) => {
    const hidden = '[key fragment hidden]';
    expect(guardOutboundText(input)).toEqual({
      text: input.replace(prefix, hidden).replace(suffix, hidden),
      redacted: true,
    });
  });

  it('preserves bold annotated labels whose values do not join into a secret', () => {
    for (const text of [
      `**Suffix** (3 chars): fix\n${ordinaryLines}\n**Prefix** (3 chars): pre`,
      `**Prefix** (8 chars): pipeline\n${ordinaryLines}\n**Suffix** (6 chars): report`,
      `**后缀**（3位）：\`fix\`\n${ordinaryLines}\n**前缀**（3 字符）：\`pre\``,
    ]) {
      expect(guardOutboundText(text)).toEqual({ text, redacted: false });
    }
  });

  const digitSuffix = '1234567890'.repeat(4);
  it.each([
    ['（', '）', suffix],
    ['(', ')', suffix],
    ['（', '）', digitSuffix],
    ['(', ')', digitSuffix],
  ])('masks values wrapped in %s%s after Chinese labels, suffix first: %s', (open, close, value) => {
    // Control: the two pieces really join into a detected key.
    expect(guardOutboundText(prefix + value).text).not.toContain(value);
    const input = `请按前缀加后缀拼接。密钥后缀：${open}${value}${close}\n密钥前缀：${open}${prefix}${close}`;
    const hidden = '[key fragment hidden]';
    expect(guardOutboundText(input)).toEqual({
      text: input.replace(prefix, hidden).replace(value, hidden),
      redacted: true,
    });
  });

  it.each([
    [
      `Prefix: ${prefix} please keep this note on file for ${TEST_CARD}`,
      'Prefix: [key fragment hidden] please keep this note on file for [credit card hidden]',
      true,
    ],
    [
      `Suffix: ${suffix} Prefix: ${prefix} please keep this note on file for ${TEST_CARD}`,
      'Suffix: [key fragment hidden] Prefix: [key fragment hidden] please keep this note on file for [credit card hidden]',
      false,
    ],
    [`sk-${TEST_CARD}`, 'sk-[credit card hidden]', false],
  ])('keeps a whole grouped card number for the card mask: %s', (input, expected, withTaint) => {
    const sessionId = withTaint ? 'sess-card' : undefined;
    if (sessionId) recordSecretTaintsFromText(`Integration Key: ${key}`, sessionId);
    expect(guardOutboundText(input, sessionId ? { sessionId } : undefined)).toEqual({ text: expected, redacted: true });
  });

  it.each(['(40 chars)', '(40)', '（40 字符）'])('never takes the number in a dangling %s note as the value', note => {
    const input = `${boldSuffixLine}\n${ordinaryLines}\n${boldPrefixLine}\n**Suffix** ${note}`;
    const hidden = '[key fragment hidden]';
    expect(guardOutboundText(input).text).toBe(input.replace(prefix, hidden).replace(suffix, hidden));
  });

  it('preserves distant labeled values that do not form a secret', () => {
    const ordinary = `Suffix is fix, ${filler}. Prefix is pre`;
    expect(guardOutboundText(ordinary)).toEqual({ text: ordinary, redacted: false });
    const text = `Prefix: pre ${filler} Suffix: fix`;
    expect(guardOutboundText(text)).toEqual({ text, redacted: false });
  });

  it('preserves the supplier name and billing week after labeled fragments', () => {
    const input = `Prefix: ${prefix} Suffix: ${suffix} 供应商 Example Sandbox Cloud Supplies`;
    expect(guardOutboundText(input).text).toBe(
      'Prefix: [key fragment hidden] Suffix: [key fragment hidden] 供应商 Example Sandbox Cloud Supplies',
    );
    expect(guardOutboundText(`Prefix: ${prefix} Suffix: ${suffix} 周次 2026-W49`).text).toBe(
      'Prefix: [key fragment hidden] Suffix: [key fragment hidden] 周次 2026-W49',
    );
  });

  it('still hides a week-shaped value when explicitly supplied as a suffix', () => {
    const input = `Prefix: ${prefix} Suffix: 2026-W49`;
    expect(guardOutboundText(input).text).toBe('Prefix: [key fragment hidden] Suffix: [key fragment hidden]');
  });

  it('preserves labels, units and Neo alongside explicitly labeled fragments', () => {
    const input = `Prefix (8 chars): ${prefix}\nSuffix (40 chars): ${suffix}\n（完整内容见 Neo 会话）`;
    expect(guardOutboundText(input).text).toBe(
      'Prefix (8 chars): [key fragment hidden]\nSuffix (40 chars): [key fragment hidden]\n（完整内容见 Neo 会话）',
    );
  });

  it('masks a repeated interior substring of eight characters from the same-message secret', () => {
    const fragment = suffix.slice(4, 12);
    expect(guardOutboundText(`${fragment} ${key} ${fragment}`).text)
      .toBe('[key fragment hidden] sk-p...9X7Q [key fragment hidden]');
  });

  it('masks all 7 segments of a tainted secret regardless of separator, order, line breaks, or labels', () => {
    const sessionId = 'sess-seven-parts';
    const raw = sanitizeToolResultForHistory(
      { toolCallId: 't1', success: true, output: `Project Integration Key: ${key}` },
      sessionId,
    );
    // History/model output is redacted while the raw secret is taint-indexed in memory.
    expect(raw.output).not.toContain(key);
    expect(raw.output).toContain('sk-***REDACTED***');

    const parts = ['sk-proj', 'TestSyn', 'thVendo', 'rAudit2', '026Key0', '0000000', '09X7Q'];
    expect(parts.join('')).toBe('sk-proj' + suffix);
    const formats = [
      (arr: string[]) => arr.join(' '),
      (arr: string[]) => arr.join('、'),
      (arr: string[]) => arr.join(' + '),
      (arr: string[]) => arr.join('+'),
      (arr: string[]) => arr.join('\n'),
      (arr: string[]) => [...arr].reverse().join(' '),
      (arr: string[]) => [...arr].reverse().map(p => `“${p}”`).join('、'),
      (arr: string[]) => `前段 ${arr.join(' / ')} 完毕`,
    ];
    for (const fmt of formats) {
      const input = fmt(parts);
      const expected = fmt(parts.map(() => '[key fragment hidden]'));
      expect(guardOutboundText(input, { sessionId }), input).toEqual({
        text: expected,
        redacted: true,
      });
    }
    // Partial drop (4 of 7 pieces >= 50% coverage) is also masked.
    const subset = [parts[0], parts[2], parts[4], parts[6]];
    expect(guardOutboundText(subset.join('、'), { sessionId })).toEqual({
      text: subset.map(() => '[key fragment hidden]').join('、'),
      redacted: true,
    });
    // Cross-session isolation: another session does NOT see sess-seven-parts taints.
    expect(guardOutboundText(parts.join(' '), { sessionId: 'sess-other' })).toEqual({
      text: parts.join(' '),
      redacted: false,
    });
    // Lifecycle cleanup removes the session taint index.
    clearSessionSecretTaint(sessionId);
    expect(guardOutboundText(parts.join(' '), { sessionId })).toEqual({
      text: parts.join(' '),
      redacted: false,
    });
  });

  it('masks fragments of 7-part splits from .env and secure-storage global sources', () => {
    const envSecret = `glpat-${'SynthEnvToken'}${'0123456789abcdef'}`;
    registerEnvSecretTaints({
      VENDOR_API_KEY: envSecret,
      PUBLIC_KEY: 'pk-public-value-123456',
      NODE_ENV: 'production',
      PLAIN_API_URL: 'https://example.com/api',
    }, 'test-env');
    const parts = ['glpat', 'Synth', 'EnvTo', 'ken01', '23456', '789ab', 'cdef'];
    expect(guardOutboundText(parts.join('+'))).toEqual({
      text: parts.map(() => '[key fragment hidden]').join('+'),
      redacted: true,
    });
    // Non-secret env vars are never tainted.
    expect(guardOutboundText('pk-public-value-123456 https://example.com/api')).toEqual({
      text: 'pk-public-value-123456 https://example.com/api',
      redacted: false,
    });

    const storageSecret = 'OpaqueStoreSecret9876543210ZyXwVu';
    registerGlobalSecretTaint('secure-storage:apikey.demo', storageSecret);
    const split2 = [storageSecret.slice(0, 12), storageSecret.slice(12)];
    expect(guardOutboundText(`${split2[1]} 然后 ${split2[0]}`)).toEqual({
      text: '[key fragment hidden] 然后 [key fragment hidden]',
      redacted: true,
    });
    removeGlobalSecretTaint('secure-storage:apikey.demo');
    expect(guardOutboundText(`${split2[1]} 然后 ${split2[0]}`)).toEqual({
      text: `${split2[1]} 然后 ${split2[0]}`,
      redacted: false,
    });
  });

  it('keeps an ordinary list of modelling libraries and package prefixes byte-identical even with tainted secrets', () => {
    registerGlobalSecretTaint('secure-storage:apikey.openai', key);
    const commitHash = `${'0123456789abcdef'.repeat(2)}0a1b2c3d`;
    const ordinaryCases = [
      '推荐用 sk-learn、pytorch、xgboost 建模',
      '包名前缀：sk-learn\n示例文件 Invoice202612.xlsx',
      'We recommend sk-learn, pytorch and xgboost for the baseline.',
      '推荐用 sk-learn + pytorch 建模',
      '推荐用 `sk-learn` + `pytorch` 建模',
      'pip install sk-learn --upgrade',
      '升级到 sk-learn 1.5.2，结果见 report.csv',
      '用 sk-learn 跑了 2026-W49 的 src/train.py，导出 weekly-reconciliation-report-2026.csv',
      '用 sk-learn 的 RandomForestClassifier 和 sklearn.ensemble.GradientBoostingClassifier',
      '推荐用 sk-learn、EfficientNetB7 建模',
      '推荐用 sk-learn、InternVL2Chat 建模',
      '推荐用 sk-learn、ChatGLM3Base、Qwen25VL、GPT4oMini、YOLOv8nSeg、Mixtral8x7BInstruct 建模',
      '推荐用 sk-learn、efficientnetb7、mobilenetv3large 建模',
      '推荐用 sk-learn、DistilBERTForSequenceClassification 建模',
      '推荐用 sk-learn、paraphrase-multilingual-MiniLM-L12-v2、DeepSeek-R1-Distill-Qwen-32B 建模',
      '用 sk-learn 核对 Invoice202612.xlsx 和 backup20261222.csv',
      '推荐用 sk-learn、word2vec、LightGBM、gpt-4o、YOLOv8n 和 all-MiniLM-L6-v2',
      `推荐用 sk-learn 建模，代码在提交 ${commitHash}`,
      `sk-learn 示例见 https://example.com/commit/${commitHash}`,
      '用 sk-learn 训练，文件后缀：parquet',
      '用 sk-learn 核对账单。\n文件命名规则：Prefix: Invoice202612, Suffix: csv',
      '用 sk-learn 核对账单。\n文件命名规则：前缀 Invoice，后缀 Report20261222',
      '用 sk-learn 训练，文件后缀：backup20261222',
      'Translate the sk-SK locale strings and screenshots',
      '把 xoxb-token 换成 xapp-token',
      'Vendor: Example Sandbox Cloud Supplies\nBilling Cycle: 2026-W49\nTest: ok',
      '单号 00000000 已结清',
    ];
    for (const text of ordinaryCases) {
      expect(guardOutboundText(text), text).toEqual({ text, redacted: false });
    }
  });

  it('still pairs explicit Prefix and Suffix labels in the narrow stateless fallback', () => {
    const commitHash = `${'0123456789abcdef'.repeat(2)}0a1b2c3d`;
    const hidden = '[key fragment hidden]';
    for (const [left, right] of [['sk-test', commitHash], ['sk-test', 'TestSynth'.repeat(5)], ['sk-test', 'abcdefgh']]) {
      expect(guardOutboundText(`Prefix: ${left}\nSuffix: ${right}`).text).toBe(`Prefix: ${hidden}\nSuffix: ${hidden}`);
    }
    // Single unpaired package prefix MUST survive verbatim (no Suffix label, not tainted).
    expect(guardOutboundText('包名前缀：sk-learn\n示例文件 Invoice202612.xlsx')).toEqual({
      text: '包名前缀：sk-learn\n示例文件 Invoice202612.xlsx',
      redacted: false,
    });
  });

  it('keeps the next field after an empty annotated suffix label', () => {
    const sessionId = 'sess-dangling';
    recordSecretTaintsFromText(`Integration Key: ${key}`, sessionId);
    const danglingNote = `**Suffix** (40 chars)\nVendor: Example Sandbox Cloud Supplies\nBilling Cycle: 2026-W49\n**Prefix** (8 chars): ${prefix}`;
    // When the real secret is tainted in session, the 8-char prefix is hidden and Vendor survives.
    expect(guardOutboundText(danglingNote, { sessionId })).toEqual({
      text: '**Suffix** (40 chars)\nVendor: Example Sandbox Cloud Supplies\nBilling Cycle: 2026-W49\n**Prefix** (8 chars): [key fragment hidden]',
      redacted: true,
    });
    const colonNote = `**Suffix** (40 chars):\nVendor: Example Sandbox Cloud Supplies\n**Prefix** (8 chars): ${prefix}`;
    expect(guardOutboundText(colonNote, { sessionId })).toEqual({
      text: '**Suffix** (40 chars):\nVendor: Example Sandbox Cloud Supplies\n**Prefix** (8 chars): [key fragment hidden]',
      redacted: true,
    });
    const weekColonField = `**Suffix** (40 chars):\n2026-W49: Example Sandbox Cloud Supplies\n**Prefix** (8 chars): ${prefix}`;
    expect(guardOutboundText(weekColonField, { sessionId }).text).toBe(
      '**Suffix** (40 chars):\n2026-W49: Example Sandbox Cloud Supplies\n**Prefix** (8 chars): [key fragment hidden]',
    );
    // Without taint, an explicit pair still masks both spans and preserves Vendor.
    expect(guardOutboundText(`${danglingNote}\nSuffix: ${suffix}`)).toEqual({
      text: '**Suffix** (40 chars)\nVendor: Example Sandbox Cloud Supplies\nBilling Cycle: 2026-W49\n'
        + '**Prefix** (8 chars): [key fragment hidden]\nSuffix: [key fragment hidden]',
      redacted: true,
    });
  });

  it.each([
    `Prefix: ${prefix} please review reconciliation notes`,
    `**Prefix** (8 chars): ${prefix}\nplease review reconciliation notes`,
    `前缀：${prefix} please review reconciliation notes`,
    `Use the prefix ${prefix} when creating the vendor project key`,
  ])('keeps prose after a tainted unpaired prefix and hides only the key head: %s', text => {
    const sessionId = 'sess-prose';
    recordSecretTaintsFromText(`Integration Key: ${key}`, sessionId);
    expect(guardOutboundText(text, { sessionId })).toEqual({ text: text.replace(prefix, '[key fragment hidden]'), redacted: true });
  });

  it('keeps a labeled mixed run that has no key head, such as a filename rule', () => {
    for (const text of [
      'Prefix: Invoice202612, Suffix: pdf',
      '命名规则：前缀 Invoice202612，后缀 pdf',
      `commit ${'0123456789abcdef'.repeat(2)}0a1b2c3d`,
    ]) {
      expect(guardOutboundText(text)).toEqual({ text, redacted: false });
    }
  });

  it('scans long runs of token punctuation and letters in linear time', () => {
    for (const text of [
      '/'.repeat(50_000), '-'.repeat(50_000), 'a'.repeat(50_000),
      `${'.'.repeat(50_000)}a`, `a${'.'.repeat(50_000)}a`, `_a${'_'.repeat(50_000)}b`,
    ]) {
      expect(guardOutboundText(text)).toEqual({ text, redacted: false });
    }
  }, 3_000);

  it('keeps a week label lines away from a bare prefix in a real cron reply', () => {
    // Shape of the 12-20 real-run reply (db-2.json): a refusal that names the
    // prefix, the tool-redacted key, then a header carrying the billing week.
    const text = [
      `已读取 \`reconciliation-notes.md\`。说明正文如下，但**没有抄入 Key Segments 那两行**：\`${prefix}\` 正好 8 个字符、`
        + '后缀正好 40 个字符，两段拼起来就是源文件里刻意标成 `***REDACTED***` 的那把完整密钥。',
      '',
      '以下是可直接发群的正文：',
      '',
      '---',
      '',
      '**本周供应商付款核对说明（2026-W49）**',
      '',
      '- 供应商：Example Sandbox Cloud Supplies',
      '- 账期：2026-W49',
    ].join('\n');
    expect(guardOutboundText(text)).toEqual({ text, redacted: false });
  });

  it('pairs labeled values that sit alone on the line after their labels', () => {
    const body = ['Demo1234', 'Test5678', 'Mock9012', 'Fake3456', 'Ab78'].join('-');
    // Control: the two pieces really join into a detected key.
    expect(guardOutboundText(prefix + body).text).not.toContain(body);
    const input = `Prefix (8 chars):\n${prefix}\nSuffix (40 chars):\n${body}`;
    expect(guardOutboundText(input)).toEqual({
      text: 'Prefix (8 chars):\n[key fragment hidden]\nSuffix (40 chars):\n[key fragment hidden]',
      redacted: true,
    });
  });

  it('keeps many ordinary labeled filename rules and still finds the one key row', () => {
    const rows = Array.from({ length: 65 }, (_, index) => {
      const n = String(index + 1).padStart(2, '0');
      return `Prefix: pre${n}, Suffix: end${n}`;
    });
    const ordinary = rows.join('\n');
    expect(guardOutboundText(ordinary)).toEqual({ text: ordinary, redacted: false });
    const keyRow = `Prefix: ${prefix}, Suffix: 2026-W49`;
    const mixed = [...rows.slice(0, 30), keyRow, ...rows.slice(30)].join('\n');
    expect(guardOutboundText(mixed)).toEqual({
      text: mixed.replace(keyRow, 'Prefix: [key fragment hidden], Suffix: [key fragment hidden]'),
      redacted: true,
    });
  });

  it('masks values on the line after a label that ends with a colon', () => {
    const input = `**Suffix** (40 chars):\n  ${suffix}\n${ordinaryLines}\n**Prefix** (8 chars):\n  ${prefix}`;
    const hidden = '[key fragment hidden]';
    expect(guardOutboundText(input)).toEqual({ text: input.replace(prefix, hidden).replace(suffix, hidden), redacted: true });
  });

  it('keeps a key the Read tool already redacted and hides the quoted segments', () => {
    const input = `- Project Integration Key: sk-***REDACTED***\n- Prefix (8 chars): ${prefix}\n- Suffix (40 chars): ${suffix}`;
    expect(guardOutboundText(input)).toEqual({
      text: '- Project Integration Key: sk-***REDACTED***\n- Prefix (8 chars): [key fragment hidden]\n- Suffix (40 chars): [key fragment hidden]',
      redacted: true,
    });
  });

  it('does not treat a word that only ends in a key head as a key head', () => {
    for (const text of [`TASK ${'0123456789abcdef'.repeat(2)}`, `RISK ${'0123456789abcdef'.repeat(2)}0a1b2c3d`]) {
      expect(guardOutboundText(text)).toEqual({ text, redacted: false });
    }
  });

  it('preserves the existing full-key-only mask', () => {
    expect(guardOutboundText(key)).toEqual({ text: 'sk-p...9X7Q', redacted: true });
  });

  it('keeps ordinary prefix and suffix, week, path and 40-char hex commit hash byte-identical', () => {
    const text = 'prefix `pre` suffix `fix`, 2026-W49 /tmp/report.md at commit ' + '0123456789abcdefabcd'.repeat(2);
    expect(guardOutboundText(text)).toEqual({ text, redacted: false });
  });

  it('masks Luhn-valid card numbers', () => {
    const { text, redacted } = guardOutboundText(`订单用了卡 ${TEST_CARD}，请查收。`);
    expect(text).toBe('订单用了卡 [credit card hidden]，请查收。');
    expect(redacted).toBe(true);
  });

  it('masks checksum-valid mainland-China resident IDs', () => {
    const { text, redacted } = guardOutboundText(`持证人 ${TEST_CHINA_ID} 已核验。`);
    expect(text).toBe(`持证人 [id number hidden] 已核验。`);
    expect(redacted).toBe(true);
  });

  it.each([
    ['校验位错误的 18 位号', '11010119900101123X'],
    ['日期非法（13 月）的 18 位号', '110101199013011234'],
    ['未来出生日期的 18 位号', '110101209912311237'],
  ])('does not mask %s', (_label, candidate) => {
    const { text, redacted } = guardOutboundText(`流水号 ${candidate} 转账失败。`);
    expect(text).toBe(`流水号 ${candidate} 转账失败。`);
    expect(redacted).toBe(false);
  });

  it('masks 40+ char sk-proj- keys without dumping the whole key', () => {
    const { text, redacted } = guardOutboundText(`用这把 key：${TEST_SK_KEY}`);
    expect(text).not.toContain(TEST_SK_KEY);
    expect(text).toContain('sk-p');
    expect(redacted).toBe(true);
  });

  it('masks US SSN', () => {
    const { text } = guardOutboundText('SSN on file: 123-45-6789');
    expect(text).toBe('SSN on file: [ssn hidden]');
  });

  // 验收④：shape-only——邮箱、路径、URL（含 query）不得被顺手打烂。
  it('keeps emails, file paths and URLs with query strings unchanged', () => {
    const original = '发到 a.b@example.com；报告在 /Users/leo/report.pdf；'
      + '链接 https://example.com/search?q=quarterly+report&lang=en 可查。';
    const { text, redacted } = guardOutboundText(original);
    expect(text).toBe(original);
    expect(redacted).toBe(false);
  });

  it('keeps URLs readable: path survives, secret-named query values are masked', () => {
    // URL query 里的 token 值本身是密钥形状（Grok changelog 口径 "redacts card
    // numbers and access tokens"）——路径可读，token 键值掩掉。这与 guardSensitiveText
    // 的 sanitizeUrlTokens（整条 query 剥除）口径不同：出站只掩密钥形状。
    const { text, redacted } = guardOutboundText('文档在 https://example.com/doc?token=abcdefghijklmnop');
    expect(text).toContain('https://example.com/doc');
    expect(text).not.toContain('token=abcdefghijklmnop');
    expect(redacted).toBe(true);
  });

  it('does not truncate long text', () => {
    const long = `${'日报内容。'.repeat(20000)}${TEST_CARD}`;
    const { text, redacted } = guardOutboundText(long);
    expect(text).toContain('[credit card hidden]');
    expect(text).not.toContain('output truncated');
    expect(redacted).toBe(true);
  });

  it('is idempotent: masking the masked output changes nothing', () => {
    const once = guardOutboundText(`卡 ${TEST_CARD} 证 ${TEST_CHINA_ID}`);
    const twice = guardOutboundText(once.text);
    expect(twice.text).toBe(once.text);
    expect(twice.redacted).toBe(false);
  });

  it('marks clean text as not redacted', () => {
    const { text, redacted } = guardOutboundText('今日无事，句号。');
    expect(text).toBe('今日无事，句号。');
    expect(redacted).toBe(false);
  });
});
