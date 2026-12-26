// ============================================================================
// User Question Types (for Gen 3+ ask_user_question)
// ============================================================================

import type { UserQuestionOption } from './askUserQuestion';

export type { UserQuestionOption } from './askUserQuestion';

export interface UserQuestion {
  question: string;
  header: string;
  options: UserQuestionOption[];
  multiSelect?: boolean;
}

export interface UserQuestionRequest {
  id: string;
  sessionId?: string;
  agentId?: string;
  requesterName?: string;
  requesterTaskId?: string;
  backgroundTaskOverflow?: true;
  helperStopped?: true;
  questions: UserQuestion[];
  timestamp: number;
}

export type UserQuestionResponse =
  | {
      requestId: string;
      answers: Record<string, string | string[]>; // question header -> selected option(s)
      declined?: false;
      delegated?: false;
    }
  | {
      requestId: string;
      declined: true;
      /** 用户取消回答时可选填写的原因，透传给模型 */
      reason?: string;
      answers?: never;
      delegated?: false;
    }
  | {
      requestId: string;
      delegated: true;
      declined?: never;
      answers?: never;
    };
