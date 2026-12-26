import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { SUBAGENT_COMPLETION_NOTIFICATIONS } from '../../shared/constants';
import type { SentActions } from '../../shared/i18n/backgroundTaskStop';
import { describeMutatingDesktopAction, selectSentActions, type ExecutedTaskAction } from '../services/commandCenter/executedTaskActions';
import { resolveSessionTaskResultLocale } from '../services/commandCenter/sessionTaskResultLocale';
import { createLogger } from '../services/infra/logger';
import { expandTilde } from '../tools/utils/resolveInputPath';

export interface SubagentWrittenFiles {
  /** Every surviving file, relative to the helper's directory where possible. */
  files: string[];
  /** Set when the relative paths belong to an isolated worktree instead of the parent folder. */
  scope?: string;
  /** Set together with scope: whether that worktree is gone, and the files with relative paths with it. */
  scopeRemoved?: boolean;
}

// Shared only within one spawn. Cancellation can notify the guard before execute()
// returns, and a rejected execution has no result to attach the paths to.
export class SubagentCompletionFacts {
  readonly changed = new Set<string>();
  deniedStep?: string;
  private readonly actions: ExecutedTaskAction[] = [];
  private settled?: Map<string, string>;
  private physicalRoot?: string;

  constructor(readonly cwd: string, readonly isolated = false) {}

  /** Clicks, key presses and typing that went through, labelled the same way as delegated tasks. */
  get sentActions(): SentActions | undefined {
    return selectSentActions(this.actions, resolveSessionTaskResultLocale());
  }

  recordAction(toolName: string, args: Record<string, unknown>): void {
    const action = describeMutatingDesktopAction(toolName, args);
    if (action) this.actions.push(action);
  }

  recordDenial(details: Record<string, unknown>): void {
    const step = [details.description, details.path, details.file_path, details.command]
      .find((value): value is string => typeof value === 'string' && !!value.trim());
    this.deniedStep = step?.trim().slice(0, SUBAGENT_COMPLETION_NOTIFICATIONS.DENIED_STEP_LIMIT);
  }

  // Freeze existence before cleanup, including when the guard cancels a live worktree.
  settle(paths?: string[]): ReadonlyMap<string, string> {
    if (!this.settled) {
      const files = new Map<string, string>();
      for (const raw of new Set([...this.changed, ...(paths ?? [])])) {
        const file = path.resolve(this.cwd, expandTilde(raw));
        try {
          if (!statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
          // Git reports physical paths, while a tool can use the logical cwd
          // (e.g. /var vs /private/var). Preserve the tool's final filename.
          this.physicalRoot ??= realpathSync(this.cwd);
          const physical = path.join(realpathSync(path.dirname(file)), path.basename(file));
          if (!files.has(physical)) files.set(physical, file);
        } catch (error) {
          createLogger('SubagentCompletion').warn('Could not inspect changed file', {
            code: (error as NodeJS.ErrnoException).code,
          });
        }
      }
      this.settled = files;
    }
    return this.settled;
  }

  /** The complete list as the parent may see it. Undefined when the run left no file. */
  writtenFiles(paths?: string[]): SubagentWrittenFiles | undefined {
    let hasRelativeFiles = false;
    const files: string[] = [];
    for (const [physical, file] of this.settle(paths)) {
      const relative = path.relative(this.physicalRoot ?? this.cwd, physical);
      if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
        hasRelativeFiles = true;
        files.push(relative);
      } else {
        const home = homedir();
        files.push(file.startsWith(home + path.sep) ? '~' + file.slice(home.length) : file);
      }
    }
    if (!files.length) return undefined;
    if (!this.isolated || !hasRelativeFiles) return { files };
    const scopeRemoved = !existsSync(this.cwd);
    return {
      files,
      scopeRemoved,
      scope: scopeRemoved
        ? 'The isolated worktree was removed. Explicitly say the relative files were written there and then removed. They are no longer available.'
        : 'Relative paths were written only in an isolated worktree. They are separate from the parent folder. If a branch was preserved, explain that merging is required.',
    };
  }
}
