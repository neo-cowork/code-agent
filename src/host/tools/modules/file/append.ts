import { spreadsheetWriteFailure } from '../../excel/spreadsheetGuard';
import * as fs from 'fs/promises';
import * as path from 'path';
import { resolveWrittenFileArtifactRole } from '../../../../shared/contract/artifactRoleRegistry';
import type {
  ToolHandler,
  ToolModule,
  ToolContext,
  CanUseToolFn,
  ToolProgressFn,
  ToolResult,
} from '../../../protocol/tools';
import { getResourceLockManager } from '../../../services/infra/resourceLockManager';
import { createFileArtifact } from '../../artifacts/artifactMeta';
import { computeContentDigest, fileReadTracker } from '../../fileReadTracker';
import { confineEvalPath } from '../../file/pathUtils';
import { appendSchema as schema } from './append.schema';
import { getFileMutationActorId } from './fileMutationIdentity';
import { guardSkillOfficialSections } from '../../../security/skillOfficialSectionGuard';
import { existingPathWriteRefusal } from '../../utils/textEncodingGuard';
import { resolveInputPath } from '../../utils/resolveInputPath';

const LOCK_HOLD_TIMEOUT_MS = 60_000;
const LOCK_WAIT_TIMEOUT_MS = 10_000;

class AppendHandler implements ToolHandler<Record<string, unknown>, string> {
  readonly schema = schema;

  async execute(
    args: Record<string, unknown>,
    ctx: ToolContext,
    canUseTool: CanUseToolFn,
    onProgress?: ToolProgressFn,
  ): Promise<ToolResult<string>> {
    const rawPath = args.file_path;
    const content = args.content;
    const final = args.final === true;

    if (typeof rawPath !== 'string' || !rawPath) {
      return {
        ok: false,
        error: 'file_path is required and must be a string',
        code: 'INVALID_ARGS',
      };
    }
    if (typeof content !== 'string') {
      return {
        ok: false,
        error: 'content is required and must be a string',
        code: 'INVALID_ARGS',
      };
    }

    const permit = await canUseTool(schema.name, args);
    if (!permit.allow) {
      return {
        ok: false,
        error: `permission denied: ${permit.reason}`,
        code: 'PERMISSION_DENIED',
      };
    }
    if (ctx.abortSignal.aborted) {
      return { ok: false, error: 'aborted', code: 'ABORTED' };
    }

    const filePath = resolveInputPath(rawPath, ctx.workingDir);
    const resolvedPath = confineEvalPath(path.resolve(filePath), ctx.workingDir);
    const actorId = getFileMutationActorId(ctx);
    if (!actorId) {
      return {
        ok: false,
        error: 'Append requires a non-empty agentId to isolate concurrent file mutations.',
        code: 'MISSING_AGENT_IDENTITY',
      };
    }

    onProgress?.({ stage: 'starting', detail: `append ${path.basename(filePath)}` });

    const lockManager = getResourceLockManager();
    const holderId = actorId;

    const lockResult = await lockManager.acquire(holderId, resolvedPath, 'exclusive', {
      type: 'file',
      timeout: LOCK_HOLD_TIMEOUT_MS,
      wait: true,
      waitTimeout: LOCK_WAIT_TIMEOUT_MS,
    });

    if (!lockResult.acquired) {
      return {
        ok: false,
        error: `Cannot acquire lock for ${filePath}: ${lockResult.reason}. File may be in use by another operation.`,
        code: 'FS_ERROR',
      };
    }

    try {
      await fs.mkdir(path.dirname(resolvedPath), { recursive: true });
      const refusal = await existingPathWriteRefusal(resolvedPath);
      if (refusal) {
        return { ok: false, error: refusal, code: 'INVALID_ARGS', meta: { outputPath: resolvedPath } };
      }
      let originalSkillContent: string | undefined;
      if (path.basename(resolvedPath) === 'SKILL.md') {
        try {
          originalSkillContent = await fs.readFile(resolvedPath, 'utf-8');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
      const officialSectionGuard = guardSkillOfficialSections(
        resolvedPath,
        originalSkillContent,
        originalSkillContent === undefined ? content : originalSkillContent + content,
      );
      if (!officialSectionGuard.allowed) {
        return {
          ok: false,
          error: officialSectionGuard.error ?? 'SKILL.md official section is protected.',
          code: officialSectionGuard.code,
          meta: { outputPath: resolvedPath },
        };
      }
      const blocked = await spreadsheetWriteFailure(resolvedPath);
      if (blocked) return blocked;
      await fs.appendFile(resolvedPath, content, 'utf-8');
      const stat = await fs.stat(resolvedPath);
      // Advance only this actor's known prefix, one verified chunk at a time.
      const prior = fileReadTracker.getReadRecord(resolvedPath, actorId);
      if (prior?.digest && stat.isFile() && stat.size === prior.size + Buffer.byteLength(content, 'utf-8')) {
        const bytes = await fs.readFile(resolvedPath).catch(() => {
          ctx.logger.warn('Could not verify file after Append', { filePath: resolvedPath });
          return undefined;
        });
        if (bytes && bytes.subarray(prior.size).equals(Buffer.from(content)) &&
            computeContentDigest(bytes.subarray(0, prior.size)) === prior.digest) {
          fileReadTracker.updateAfterEdit(resolvedPath, stat.mtimeMs, stat.size, computeContentDigest(bytes), actorId);
        }
      }
      onProgress?.({ stage: 'completing', percent: 100 });
      ctx.logger.info('Append done', {
        filePath: resolvedPath,
        appendedBytes: Buffer.byteLength(content, 'utf-8'),
        size: stat.size,
        final,
      });
      return {
        ok: true,
        output:
          `Appended file: ${resolvedPath} (${content.length} chars appended, ${stat.size} bytes total` +
          `${final ? ', final chunk' : ''})`,
        meta: {
          artifact: await createFileArtifact(resolvedPath, schema.name, ctx, {
            role: resolveWrittenFileArtifactRole(resolvedPath),
            metadata: {
              final,
              appendedChars: content.length,
              appendedBytes: Buffer.byteLength(content, 'utf-8'),
            },
          }),
          outputPath: resolvedPath,
          final,
          contentLength: content.length,
          fileSize: stat.size,
        },
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        error: message || 'Failed to append file',
        code: 'FS_ERROR',
      };
    } finally {
      lockManager.release(holderId, resolvedPath);
    }
  }
}

export const appendModule: ToolModule<Record<string, unknown>, string> = {
  schema,
  createHandler() {
    return new AppendHandler();
  },
};
