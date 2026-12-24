import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { SUBAGENT_COMPLETION_NOTIFICATIONS } from '../../shared/constants';
import { createLogger } from '../services/infra/logger';
import { expandTilde } from '../tools/utils/resolveInputPath';

// Shared only within one spawn. Cancellation can notify the guard before execute()
// returns, and a rejected execution has no result to attach the paths to.
export class SubagentCompletionFacts {
  readonly changed = new Set<string>();
  deniedStep?: string;
  private settled?: Map<string, string>;
  private physicalRoot?: string;

  get displayRoot(): string { return this.physicalRoot ?? this.cwd; }

  constructor(readonly cwd: string, readonly isolated = false) {}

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
}
