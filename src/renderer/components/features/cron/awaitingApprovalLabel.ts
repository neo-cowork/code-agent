import type { AwaitingApprovalRun } from '@shared/contract/sessionAutomation';
import type { Translations } from '../../../i18n';
import { approvalPreviewBasename } from '../../../utils/approvalPreviewBasename';
import { usableBashDescription } from '../../../utils/humanizeToolStep';

const PREVIEW_MAX_CHARS = 28;

type ApprovalCopy = {
  awaitingApprovalWithPreview: string;
  parkedVoided: { tools: { bash: string } };
};

/** Summary only: raw arguments remain in the approval card's deliberate disclosure. */
export function awaitingApprovalLabel(
  copy: ApprovalCopy,
  run: Pick<AwaitingApprovalRun, 'tool' | 'commandPreview' | 'displayAction'> | undefined,
  t: Translations,
): string | null {
  const tool = run?.tool?.toLowerCase();
  if (tool === 'browser_action.demo_send' && run?.displayAction) return run.displayAction;
  if (tool === 'bash') {
    const desc = usableBashDescription('Bash', { description: run?.displayAction, command: run?.commandPreview }, t);
    const clippedDesc = desc && desc.length > PREVIEW_MAX_CHARS ? `${desc.slice(0, PREVIEW_MAX_CHARS - 1)}…` : desc;
    return copy.awaitingApprovalWithPreview.replace('{preview}', clippedDesc ?? copy.parkedVoided.tools.bash);
  }
  if (tool !== 'write' && tool !== 'edit' && tool !== 'append') return null;
  const name = approvalPreviewBasename(run?.commandPreview)?.replace(/\s+/g, ' ').trim();
  if (!name) return null;
  const clipped = name.length > PREVIEW_MAX_CHARS ? `${name.slice(0, PREVIEW_MAX_CHARS - 1)}…` : name;
  return copy.awaitingApprovalWithPreview.replace('{preview}', clipped);
}
