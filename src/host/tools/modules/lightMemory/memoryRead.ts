// ============================================================================
// MemoryRead (P0-6.3 Batch 3: native ToolModule rewrite)
//
// 旧版: src/host/lightMemory/memoryReadTool.ts (legacy Tool 接口 + wrapLegacyTool)
// 改造点：
// - 4 参数签名 (args, ctx, canUseTool, onProgress)
// - inline canUseTool 闸门 + onProgress 事件
// - 走 ctx.logger (不 import services/infra/logger)
// - 行为保真：filename 必须 .md / 禁路径穿越 / ENOENT 明确错误 / 读 getMemoryDir()
// ============================================================================

import * as fs from 'fs/promises';
import * as path from 'path';
import type {
  ToolHandler,
  ToolModule,
  ToolContext,
  CanUseToolFn,
  ToolProgressFn,
  ToolResult,
  ToolSchema,
} from '../../../protocol/tools';
import { getMemoryDir } from '../../../lightMemory/indexLoader';
import { parseMemoryFileStatus } from '../../../lightMemory/lightMemoryIpc';
import { formatMemoryAgeLine } from '../../../memory/memoryAge';
import { recordMemoryReadUsage } from '../../../memory/memoryUsageWriteback';
import { createFileArtifact } from '../../artifacts/artifactMeta';
import { guardSensitiveText, guardSensitiveTextAsync } from '../../../security/sensitiveDataGuard';
import { getRoleMemoriesDir, getProjectMemoriesDir } from '../../../services/roleAssets/roleAssetPaths';
import { resolveAgent } from '../../../agent/agentRegistry';
import { resolveToolAlias } from '../../../services/toolSearch/deferredTools';
import { markMaterialRead } from '../../../services/roleAssets/roleMaterialPrivacy';
import { materialReferenceId } from '../../../services/roleAssets/roleMaterialPaths';
import { listRoleMaterials, readRoleMaterial } from '../../../services/roleAssets/roleMaterials';
import type { MemoryEntryStatus } from '../../../../shared/contract/memory';
import type { RoleMaterial } from '../../../../shared/contract/roleMaterials';

// Schema lives in memoryRead.schema.ts (P0-7 single source of truth)
import { memoryReadSchema } from './memoryRead.schema';
const schema: ToolSchema = memoryReadSchema;

/**
 * candidate/stale 记忆的文末提示行（模型可见）：这类记忆未经确认或可能已过时，
 * 与 MEMORY_BACKGROUND_GUIDANCE 的「重新验证后才能当事实」条款呼应。
 */
const MEMORY_UNVERIFIED_HINT =
  '⚠️ 此记忆状态为 candidate/stale：未经确认或可能已过时，作为事实使用前请先核对当前状态。';

/** candidate/stale 时在脱敏后的正文末尾追加一行提示；其余状态原样返回。 */
function withUnverifiedHint(safeContent: string, status: MemoryEntryStatus | undefined): string {
  if (status !== 'candidate' && status !== 'stale') return safeContent;
  const base = safeContent.endsWith('\n') ? safeContent : `${safeContent}\n`;
  return `${base}${MEMORY_UNVERIFIED_HINT}\n`;
}

/**
 * 每条记忆都在脱敏后追加年龄行（无阈值），换行规则与 withUnverifiedHint 相同。
 * candidate/stale 再追加未验证提示：先年龄行，后提示行。
 */
function withAgeThenUnverifiedHint(
  safeContent: string,
  status: MemoryEntryStatus | undefined,
  writtenAtMs: number,
  nowMs: number,
): string {
  const base = safeContent.endsWith('\n') ? safeContent : `${safeContent}\n`;
  return withUnverifiedHint(`${base}${formatMemoryAgeLine(writtenAtMs, nowMs)}\n`, status);
}

/**
 * 按 scope 解析记忆目录（持久化角色资产三层记忆，设计 §3）：
 * - global（默认）：~/.code-agent/memory/（现有 Light Memory）
 * - role：roles/<roleId>/memories/，roleId 来自 ctx.subagent.agentRole
 * - project：projects/<hash>/memory/memories/，key 来自 ctx.workingDir
 * 返回 null 表示该 scope 在当前上下文不可用（如非持久角色请求 role scope）。
 */
function resolveScopedMemoryDir(scope: string | undefined, ctx: ToolContext): { dir: string } | { error: string } {
  if (!scope || scope === 'global') {
    return { dir: getMemoryDir() };
  }
  if (scope === 'role') {
    const roleId = ctx.subagent?.agentRole;
    if (!roleId) {
      return { error: 'scope "role" is only available when running as a persistent role agent' };
    }
    try {
      return { dir: getRoleMemoriesDir(roleId) };
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }
  if (scope === 'project') {
    if (!ctx.workingDir) {
      return { error: 'scope "project" requires a working directory' };
    }
    return { dir: getProjectMemoriesDir(ctx.workingDir) };
  }
  return { error: `Unknown scope: "${scope}". Use "global", "role" or "project".` };
}

/** The request named no current item of this role. Any other failure belongs to a listed item. */
const UNKNOWN_MATERIAL_CODES = new Set(['ROLE_MATERIAL_INVALID_ID', 'ROLE_MATERIAL_NOT_FOUND']);

/** The active role's own index as the model may see it: IDs, kinds and guarded titles, never contents. */
async function currentMaterialIndex(roleId: string): Promise<RoleMaterial[]> {
  const materials = await listRoleMaterials(roleId);
  if (materials.length) markMaterialRead();
  return materials.map((item) => ({
    ...item,
    title: guardSensitiveText(item.title, { surface: 'memory', mode: 'model-context' }),
  }));
}

/**
 * Models mix up long IDs. The read stays denied; the current index lets the same task pick the exact entry.
 * It travels as model guidance, not as the error: errors are copied into audit files, logs and traces.
 */
function unknownMaterialGuidance(materials: RoleMaterial[]): string {
  return 'Role material unavailable: no current item has this ID, and nothing was read. '
    + `Current items: ${JSON.stringify(materials)}\n`
    + 'If the needed item is listed, call MemoryRead again now with scope="materials" and its exact ID, copied character by character. '
    + 'If it is not listed, treat it as removed.';
}

class MemoryReadHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;

  async execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    const filename = args.filename as string | undefined;

    if (typeof filename !== 'string' || !filename) {
      return { ok: false, error: 'filename is required', code: 'INVALID_ARGS' };
    }

    const roleId = ctx.subagent?.agentRole;
    const referenceId = args.scope === 'role' ? materialReferenceId(filename) : undefined;
    if (args.scope === 'materials' || referenceId) {
      if (!roleId) return { ok: false, error: 'Materials require a persistent role.', code: 'PERMISSION_DENIED' };
      const permit = await canUseTool(schema.name, args);
      if (!permit.allow) return { ok: false, error: 'Permission denied.', code: 'PERMISSION_DENIED' };
      if (ctx.abortSignal.aborted) return { ok: false, error: 'aborted', code: 'ABORTED' };
      try {
        if (filename === 'index') {
          return { ok: true, meta: { memoryTainted: true }, output: JSON.stringify(await currentMaterialIndex(roleId)) };
        }
        const content = await readRoleMaterial(roleId, referenceId ?? filename, ctx.abortSignal, Boolean(referenceId));
        markMaterialRead();
        const output = await guardSensitiveTextAsync(content, {
          surface: 'memory', mode: 'model-context', maxLength: 50_000,
        });
        return { ok: true, output, meta: { memoryTainted: true } };
      } catch (error) {
        const code = error instanceof Error && /^ROLE_MATERIAL_[A-Z_]+$/.test(error.message) ? error.message : undefined;
        ctx.logger.warn('Material read rejected', { code, aborted: ctx.abortSignal.aborted });
        const denied = { ok: false, error: 'Role material unavailable.', code: 'ROLE_MATERIAL_UNAVAILABLE' } as const;
        if (ctx.abortSignal.aborted || !code || !UNKNOWN_MATERIAL_CODES.has(code)) return denied;
        const materials = await currentMaterialIndex(roleId).catch((indexError: unknown) => {
          ctx.logger.warn('Material index unavailable after a rejected read', { error: indexError });
          return [];
        });
        if (!materials.length) return denied;
        return { ...denied, meta: { memoryTainted: true, modelGuidance: unknownMaterialGuidance(materials) } };
      }
    }

    // Re-check the actual declaration, never model-supplied role/tool names.
    // A material-only grant must not unlock default, global, project or ordinary role memories.
    const declared = roleId ? resolveAgent(roleId)?.tools : undefined;
    if (declared?.length && !declared.some(name => resolveToolAlias(name).toLowerCase() === schema.name.toLowerCase())) {
      return { ok: false, error: 'This role can only read its attached materials.', code: 'PERMISSION_DENIED' };
    }
    if (!filename.endsWith('.md')) {
      return { ok: false, error: 'Filename must end with .md', code: 'INVALID_ARGS' };
    }

    // Sanitize — no path traversal
    const sanitized = path.basename(filename);
    if (sanitized !== filename || /[\\/\0]/.test(filename)) {
      return { ok: false, error: 'Filename must not contain path separators.', code: 'INVALID_ARGS' };
    }

    const permit = await canUseTool(schema.name, args);
    if (!permit.allow) {
      return { ok: false, error: `permission denied: ${permit.reason}`, code: 'PERMISSION_DENIED' };
    }
    if (ctx.abortSignal.aborted) {
      return { ok: false, error: 'aborted', code: 'ABORTED' };
    }

    onProgress?.({ stage: 'starting', detail: `read ${sanitized}` });

    // scope 路由（global / role / project 三层记忆）
    const scope = args.scope as string | undefined;
    const resolved = resolveScopedMemoryDir(scope, ctx);
    if ('error' in resolved) {
      return { ok: false, error: resolved.error, code: 'INVALID_ARGS' };
    }
    const filePath = path.join(resolved.dir, sanitized);

    try {
      const actual = await fs.realpath(filePath);
      const localFile = await fs.lstat(filePath);
      if (materialReferenceId(path.basename(actual)) || localFile.isSymbolicLink() || localFile.nlink !== 1) {
        return { ok: false, error: 'Memory alias unavailable.', code: 'PERMISSION_DENIED' };
      }
      const [content, stat] = await Promise.all([
        fs.readFile(filePath, 'utf-8'),
        fs.stat(filePath),
      ]);
      const safeContent = await guardSensitiveTextAsync(content, {
        surface: 'memory',
        mode: 'model-context',
        maxLength: 50_000,
      });
      // 脱敏后再追加年龄行与提示；status 解析用原始 content（frontmatter 在文件头，脱敏前最真）。
      // 年龄只看文件 mtime：light memory 没有 created/updated frontmatter。
      const output = withAgeThenUnverifiedHint(
        safeContent,
        parseMemoryFileStatus(content),
        stat.mtime.getTime(),
        Date.now(),
      );
      onProgress?.({ stage: 'completing', percent: 100 });
      ctx.logger.debug('MemoryRead done', { filename: sanitized, bytes: content.length });
      const artifact = await createFileArtifact(filePath, schema.name, ctx, {
        kind: 'text',
        mimeType: 'text/markdown',
        metadata: {
          filename: sanitized,
          memoryDir: resolved.dir,
          scope: scope || 'global',
          bytes: Buffer.byteLength(content, 'utf8'),
        },
      });
      if (!scope || scope === 'global') {
        try {
          const usage = recordMemoryReadUsage({
            runKey: ctx.runId ?? ctx.sessionId,
            filename: sanitized,
          });
          if (!usage.recorded && usage.reason !== 'duplicate') {
            ctx.logger.debug('MemoryRead usage writeback skipped', {
              filename: sanitized,
              reason: usage.reason,
            });
          }
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : String(error);
          ctx.logger.debug('MemoryRead usage writeback skipped', {
            filename: sanitized,
            error: message,
          });
        }
      }
      return {
        ok: true,
        output,
        meta: {
          filename: sanitized,
          path: filePath,
          scope: scope || 'global',
          bytes: Buffer.byteLength(content, 'utf8'),
          artifact,
        },
      };
    } catch (err: unknown) {
      const e = err as NodeJS.ErrnoException;
      if (e.code === 'ENOENT') {
        return { ok: false, error: `Memory file not found: ${sanitized}`, code: 'ENOENT' };
      }
      return {
        ok: false,
        error: `Failed to read memory: ${e.message ?? 'Unknown error'}`,
        code: 'FS_ERROR',
      };
    }
  }
}

export const memoryReadModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new MemoryReadHandler();
  },
};
