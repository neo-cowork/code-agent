// ============================================================================
// N-FIX-DISTILL-PATTERN-KEY-SCHEDULE-DRAFT-BLOCK-RESIDUE — 脚手架标签登记静态门
// 扫描 src/host、src/web、src/shared 下所有装配 turnSystemContext 脚手架的源文件及显式块构造器：
// 任何形如 '<snake_tag>' 的完整字符串字面量都必须在 TURN_SCAFFOLD_BLOCK_TAGS 登记（或在本测试
// ALLOWLIST 写明单行豁免理由），且登记表里的每个标签在残留态下都能被共享入口真正剥除。
// ============================================================================

import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { stripTelemetryRecoveryNoticeOrResidue } from '../../../src/shared/telemetryRecovery';
import { TURN_SCAFFOLD_BLOCK_TAGS } from '../../../src/shared/utils/turnScaffold';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const SCAN_ROOTS = ['src/host', 'src/web', 'src/shared'] as const;

const SCAFFOLD_REFERENCE_RE =
  /\b(?:turnSystemContext|wrapWithTurnSystemContext|mergeTurnSystemContext|capabilityContextLines)\b/;

const EXPLICIT_SCAFFOLD_BUILDERS = [
  'src/host/agent/capabilityCandidateNotice.ts',
  'src/host/app/sessionCommandCenterBrain.ts',
  'src/host/app/workbenchTurnContext.ts',
  'src/host/app/missingAttachmentTurnContext.ts',
  'src/host/prompts/selfCritique.ts',
  'src/host/agent/orchestratorTurnContext.ts',
  'src/host/services/commandCenter/foregroundWake.ts',
  'src/host/services/roleAssets/roleAssetService.ts',
] as const;

/** 非系统规则块的 '<snake_tag>' 字面量豁免（单行说明理由）。 */
const ALLOWLIST: Readonly<Record<string, string>> = {
  '<user_request>': '包裹用户原话本身的外层信封标签，由 extractUserRequest 拆壳保留正文，不能当系统块整段删掉',
};

const SNAKE_OPEN_TAG_LITERAL_RE = /^<[a-z][a-z0-9]*(?:_[a-z0-9]+)+>$/;

const REGISTERED_TAG_SET = new Set<string>(TURN_SCAFFOLD_BLOCK_TAGS);

function listTsFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      listTsFiles(full, acc);
    } else if (/\.(?:ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      acc.push(full);
    }
  }
  return acc;
}

function collectTurnScaffoldFiles(): string[] {
  const matched = new Set<string>(EXPLICIT_SCAFFOLD_BUILDERS);
  for (const root of SCAN_ROOTS) {
    for (const full of listTsFiles(path.join(repoRoot, root))) {
      const text = fs.readFileSync(full, 'utf8');
      if (SCAFFOLD_REFERENCE_RE.test(text)) {
        matched.add(path.relative(repoRoot, full).split(path.sep).join('/'));
      }
    }
  }
  return [...matched].sort();
}

function findUnregisteredTurnScaffoldTags(relFile: string, sourceText: string): string[] {
  const sf = ts.createSourceFile(relFile, sourceText, ts.ScriptTarget.Latest, true);
  const violations: string[] = [];

  function visit(node: ts.Node): void {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      const value = node.text;
      if (
        SNAKE_OPEN_TAG_LITERAL_RE.test(value)
        && !REGISTERED_TAG_SET.has(value)
        && !Object.prototype.hasOwnProperty.call(ALLOWLIST, value)
      ) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        violations.push(`${relFile}:${line + 1}: ${value}`);
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sf);
  return violations;
}

describe('turn-scaffold block tag registry gate', () => {
  it('all explicit scaffold builder files exist and allowlist reasons are single-line non-empty', () => {
    for (const rel of EXPLICIT_SCAFFOLD_BUILDERS) {
      expect(fs.existsSync(path.join(repoRoot, rel)), `Missing explicit builder ${rel}`).toBe(true);
    }
    for (const [tag, reason] of Object.entries(ALLOWLIST)) {
      expect(reason.trim().length, `Empty allowlist reason for ${tag}`).toBeGreaterThan(0);
      expect(reason.includes('\n'), `Allowlist reason for ${tag} must be one line`).toBe(false);
    }
  });

  it('every <snake_tag> string literal in turn-scaffold builders is registered in TURN_SCAFFOLD_BLOCK_TAGS or allowlisted', () => {
    const files = collectTurnScaffoldFiles();
    expect(files.length).toBeGreaterThanOrEqual(EXPLICIT_SCAFFOLD_BUILDERS.length);

    const violations: string[] = [];
    for (const rel of files) {
      const text = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      violations.push(...findUnregisteredTurnScaffoldTags(rel, text));
    }

    expect(
      violations,
      `Unregistered turn-scaffold <snake_tag> literals found (register in TURN_SCAFFOLD_BLOCK_TAGS in src/shared/utils/turnScaffold.ts):\n${violations.join('\n')}`,
    ).toEqual([]);
  });

  it('flags an unregistered <new_turn_rule> literal in an inline turn-scaffold builder sample', () => {
    const inlineSample = [
      'export function buildExperimentalRule(): string {',
      "  return ['<new_turn_rule>', 'internal guidance only', '</new_turn_rule>'].join('\\n');",
      '}',
    ].join('\n');

    expect(findUnregisteredTurnScaffoldTags('inline-sample.ts', inlineSample)).toEqual([
      'inline-sample.ts:2: <new_turn_rule>',
    ]);
  });

  it('every registered tag in TURN_SCAFFOLD_BLOCK_TAGS is stripped when residual after </user_request>', () => {
    for (const openTag of TURN_SCAFFOLD_BLOCK_TAGS) {
      const tagName = openTag.slice(1, -1);
      const closeTag = `</${tagName}>`;
      const residualEnvelope = [
        openTag,
        'internal scaffold guidance text',
        closeTag,
        '',
        '<user_request>',
        '用户的真实诉求',
        '</user_request>',
        '尾部附言',
      ].join('\n');

      const cleaned = stripTelemetryRecoveryNoticeOrResidue(residualEnvelope);
      expect(cleaned, `Failed to strip ${openTag}`).not.toContain(openTag);
      expect(cleaned, `Failed to strip ${closeTag}`).not.toContain(closeTag);
      expect(cleaned, `Failed to unwrap <user_request> for ${openTag}`).not.toContain('<user_request>');
      expect(cleaned).toContain('用户的真实诉求');
      expect(cleaned).toContain('尾部附言');
    }
  });
});
