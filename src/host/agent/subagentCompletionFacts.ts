import { statSync } from 'node:fs';
import path from 'node:path';
import { SUBAGENT_COMPLETION_NOTIFICATIONS } from '../../shared/constants';

// Shared only within one spawn. Cancellation can notify the guard before execute()
// returns, and a rejected execution has no result to attach the paths to.
export class SubagentCompletionFacts {
  readonly changed = new Set<string>();
  deniedStep?: string;
  private settled?: string[];

  constructor(readonly cwd: string) {}

  recordDenial(details: Record<string, unknown>): void {
    const step = [details.description, details.path, details.file_path, details.command]
      .find((value): value is string => typeof value === 'string' && !!value.trim());
    this.deniedStep = step?.trim().slice(0, SUBAGENT_COMPLETION_NOTIFICATIONS.DENIED_STEP_LIMIT);
  }

  // Freeze existence before cleanup, including when the guard cancels a live worktree.
  settle(paths?: string[]): string[] {
    if (!this.settled) {
      const absolute = new Set([...this.changed, ...(paths ?? [])].map(file => path.resolve(this.cwd, file)));
      this.settled = [...absolute].filter(file => {
        try { return statSync(file, { throwIfNoEntry: false })?.isFile(); }
        catch { return false; }
      });
    }
    return this.settled;
  }
}
