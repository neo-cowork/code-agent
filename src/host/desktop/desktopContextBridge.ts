import type { PlanningService } from '../planning';
import { buildRecoveredWorkOrchestrationHint } from '../planning/recoveredWorkOrchestrator';
import { advanceTodoStatus, mergeTodos } from '../agent/todoParser';
import { createLogger } from '../services/infra/logger';
import type { TodoItem } from '../../shared/contract';
import { getDesktopActivityUnderstandingService } from './desktopActivityUnderstandingService';
import { buildWorkspaceActivityContextBlock } from './workspaceActivitySearchService';

const logger = createLogger('DesktopContextBridge');

const DESKTOP_DATA_FRESHNESS_MS = 2 * 60 * 1000;

export interface DesktopTurnBootstrapInput {
  userMessage: string | undefined;
  planningService: PlanningService | undefined;
  existingTodos: TodoItem[];
  persistedTodos: TodoItem[];
  workspaceContextBudget: { maxTokens: number; maxItems: number };
}

export interface DesktopTurnBootstrapOutput {
  advancedTodos: TodoItem[] | null;
  workspaceContextBlock: string | null;
  recoveredWorkHint: string | null;
}

export async function bootstrapDesktopTurnContext(
  input: DesktopTurnBootstrapInput,
): Promise<DesktopTurnBootstrapOutput> {
  const {
    userMessage,
    planningService,
    existingTodos,
    persistedTodos,
    workspaceContextBudget,
  } = input;

  const merged = mergeTodos(persistedTodos, existingTodos);
  const advanced = advanceTodoStatus(merged).todos;
  const advancedTodos = advanced.length > 0 && JSON.stringify(existingTodos) !== JSON.stringify(advanced)
    ? advanced : null;
  let workspaceContextBlock: string | null = null;
  let recoveredWorkHint: string | null = null;

  try {
    await getDesktopActivityUnderstandingService().ensureFreshData(DESKTOP_DATA_FRESHNESS_MS);
    if (userMessage) {
      workspaceContextBlock = await buildWorkspaceActivityContextBlock(userMessage, {
        sinceHours: 24,
        limit: 5,
        refreshDesktop: false,
        minScore: 0.52,
        contextMaxTokens: workspaceContextBudget.maxTokens,
        contextMaxItems: workspaceContextBudget.maxItems,
      });

      recoveredWorkHint = await buildRecoveredWorkOrchestrationHint({
        userMessage,
        planningService,
        hasWorkspaceContext: Boolean(workspaceContextBlock),
      });
    }
  } catch (error) {
    logger.warn('Desktop-derived context bootstrap failed, continuing without it', {
      error: String(error),
    });
  }

  return { advancedTodos, workspaceContextBlock, recoveredWorkHint };
}
