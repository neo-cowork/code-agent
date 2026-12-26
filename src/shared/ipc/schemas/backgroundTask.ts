import type { ItemReceipt, SessionItem } from '../../contract/sessionItem';
import { z } from 'zod';
import type {
  Task,
  TaskEvent,
  TaskFailure,
  TaskNotification,
  TaskLogReadResult,
  TaskOutputRef,
  TaskProgress,
} from '../../contract/backgroundTask';
import { IPC_DOMAINS } from '../domains';
import { IPCResponseSchema, channelSchema } from './core';

const TaskStatusSchema = z.enum([
  'queued',
  'running',
  'waiting_input',
  'stalled',
  'completed',
  'failed',
  'cancelled',
  'paused',
  'expired',
  'orphaned',
]);

const TaskNotificationTypeSchema = z.enum([
  'task_created',
  'task_updated',
  'task_completed',
  'task_failed',
  'task_cancelled',
  'output_added',
  'custom',
]);

const TaskOutputRefTypeSchema = z.enum([
  'artifact',
  'file',
  'log',
  'report',
  'preview',
  'replay',
  'session',
  'url',
  'trace',
  'text',
  'other',
]);

const TaskMetadataSchema = z.record(z.string(), z.unknown());

export const TaskProgressSchema: z.ZodType<TaskProgress> = z.object({
  current: z.number().optional(),
  total: z.number().optional(),
  percent: z.number().optional(),
  label: z.string().optional(),
  guiDisclosures: z.array(z.object({ app: z.string(), callId: z.string() })).optional(),
  lastToolStep: z.object({
    tool: z.string(),
    toolIndex: z.number().optional(),
    toolTotal: z.number().optional(),
    target: z.string().optional(),
    action: z.string().optional(),
    description: z.string().optional(),
    callId: z.string().optional(),
    notRun: z.boolean().optional(),
    failed: z.boolean().optional(),
    succeeded: z.boolean().optional(),
    at: z.number(),
  }).optional(),
  bashSteps: z.array(z.object({
    description: z.string().optional(),
    command: z.string(),
    callId: z.string().optional(),
    notRun: z.boolean().optional(),
    failed: z.boolean().optional(),
    succeeded: z.boolean().optional(),
  })).optional(),
  lastToolFailure: z.object({
    tool: z.string(),
    code: z.string(),
    alternatives: z.string().optional(),
    at: z.number(),
  }).optional(),
  failedToolCalls: z.number().optional(),
  toolSteps: z.number().optional(),
});

export const TaskFailureSchema: z.ZodType<TaskFailure> = z.object({
  message: z.string(),
  reason: z.string().optional(),
  exitCode: z.number().optional(),
  category: z.string().optional(),
});

export const TaskEventSchema: z.ZodType<TaskEvent> = z.object({
  id: z.string(),
  taskId: z.string(),
  type: z.string(),
  status: TaskStatusSchema.optional(),
  message: z.string().optional(),
  timestamp: z.number(),
  data: z.unknown().optional(),
  metadata: TaskMetadataSchema.optional(),
});

export const TaskOutputRefSchema: z.ZodType<TaskOutputRef> = z.object({
  id: z.string(),
  taskId: z.string(),
  type: TaskOutputRefTypeSchema,
  label: z.string().optional(),
  uri: z.string().optional(),
  path: z.string().optional(),
  mimeType: z.string().optional(),
  size: z.number().optional(),
  createdAt: z.number(),
  metadata: TaskMetadataSchema.optional(),
});

export const TaskNotificationSchema: z.ZodType<TaskNotification> = z.object({
  id: z.string(),
  taskId: z.string(),
  sessionId: z.string(),
  type: TaskNotificationTypeSchema,
  title: z.string().optional(),
  message: z.string(),
  createdAt: z.number(),
  deliveredAt: z.number().optional(),
  payload: z.unknown().optional(),
  metadata: TaskMetadataSchema.optional(),
});

export const TaskSchema: z.ZodType<Task> = z.object({
  id: z.string(),
  kind: z.string().optional(),
  sessionId: z.string().optional(),
  parentTurnId: z.string().optional(),
  toolCallId: z.string().optional(),
  runId: z.string().optional(),
  source: z.string(),
  title: z.string(),
  summary: z.string().optional(),
  command: z.string().optional(),
  cwd: z.string().optional(),
  status: TaskStatusSchema,
  createdAt: z.number(),
  updatedAt: z.number(),
  startedAt: z.number().optional(),
  completedAt: z.number().optional(),
  durationMs: z.number().optional(),
  progress: TaskProgressSchema.optional(),
  failure: TaskFailureSchema.optional(),
  metadata: TaskMetadataSchema.optional(),
  events: z.array(TaskEventSchema),
  outputRefs: z.array(TaskOutputRefSchema),
});

const ListTasksFilterSchema = z.object({
  sessionId: z.string().optional(),
  status: z.union([TaskStatusSchema, z.array(TaskStatusSchema)]).optional(),
  source: z.union([z.string(), z.array(z.string())]).optional(),
});

const ListTasksRequestSchema = z.object({
  action: z.literal('listTasks'),
  payload: ListTasksFilterSchema.optional(),
  requestId: z.string().optional(),
});

const GetTaskRequestSchema = z.object({
  action: z.literal('getTask'),
  payload: z.object({ taskId: z.string() }),
  requestId: z.string().optional(),
});

const ReadTaskLogRequestSchema = z.object({
  action: z.literal('readTaskLog'),
  payload: z.object({
    taskId: z.string().min(1),
    refId: z.string().min(1),
  }).strict(),
  requestId: z.string().optional(),
});

const DrainNotificationsRequestSchema = z.object({
  action: z.literal('drainNotifications'),
  payload: z.object({ sessionId: z.string() }),
  requestId: z.string().optional(),
});

const MarkNotificationDeliveredRequestSchema = z.object({
  action: z.literal('markNotificationDelivered'),
  payload: z.object({ notificationId: z.string() }),
  requestId: z.string().optional(),
});

const DismissTerminalTasksRequestSchema = z.object({
  action: z.literal('dismissTerminalTasks'),
  payload: z.object({ sessionId: z.string().min(1) }).strict(),
  requestId: z.string().optional(),
});

const ItemScope = z.object({ sessionId: z.string().min(1) });
const ItemDecisionPayload = ItemScope.extend({
  itemId: z.string().min(1), expectedVersion: z.number().int().positive(), confirm: z.boolean().optional(),
}).strict();
const ListItemsRequest = z.object({ action: z.literal('listItems'), payload: ItemScope.strict() });
const DoneItemRequest = z.object({ action: z.literal('markItemDone'), payload: ItemDecisionPayload });
const CancelItemRequest = z.object({ action: z.literal('cancelItem'), payload: ItemDecisionPayload });
const ItemListResponse = IPCResponseSchema(z.array(z.custom<SessionItem>(value =>
  typeof value === 'object' && value !== null && 'versions' in value && Array.isArray(value.versions))));
const ItemDecisionResponse = IPCResponseSchema(z.object({
  code: z.enum(['ok', 'item_changed', 'not_found', 'item_has_open_work']), work: z.array(z.string()).optional(),
}) satisfies z.ZodType<ItemReceipt>);

const BackgroundTaskRequestSchema = z.discriminatedUnion('action', [
  ListItemsRequest,
  DoneItemRequest,
  CancelItemRequest,
  DismissTerminalTasksRequestSchema,
  ListTasksRequestSchema,
  GetTaskRequestSchema,
  ReadTaskLogRequestSchema,
  DrainNotificationsRequestSchema,
  MarkNotificationDeliveredRequestSchema,
]);

const ListTasksResponseSchema = IPCResponseSchema(z.array(TaskSchema));
const GetTaskResponseSchema = IPCResponseSchema(TaskSchema.nullable());
const TaskLogReadResultSchema: z.ZodType<TaskLogReadResult> = z.object({
  content: z.string(),
  truncated: z.boolean(),
  size: z.number().nonnegative(),
});
const ReadTaskLogResponseSchema = IPCResponseSchema(TaskLogReadResultSchema);
const DrainNotificationsResponseSchema = IPCResponseSchema(z.array(TaskNotificationSchema));
const MarkNotificationDeliveredResponseSchema = IPCResponseSchema(TaskNotificationSchema.nullable());

const DismissTerminalTasksResponseSchema = IPCResponseSchema(z.array(z.string()));

const BackgroundTaskResponseSchema = z.union([
  ItemListResponse,
  ItemDecisionResponse,
  DismissTerminalTasksResponseSchema,
  ListTasksResponseSchema,
  GetTaskResponseSchema,
  ReadTaskLogResponseSchema,
  DrainNotificationsResponseSchema,
  MarkNotificationDeliveredResponseSchema,
]);

export const BackgroundTaskSchemas = {
  REQUEST: channelSchema({
    channel: IPC_DOMAINS.BACKGROUND_TASKS,
    payload: BackgroundTaskRequestSchema,
    response: BackgroundTaskResponseSchema,
  }),
  LIST_ITEMS: channelSchema({
    channel: IPC_DOMAINS.BACKGROUND_TASKS, payload: ListItemsRequest, response: ItemListResponse,
  }),
  DECIDE_ITEM: channelSchema({
    channel: IPC_DOMAINS.BACKGROUND_TASKS, payload: z.union([DoneItemRequest, CancelItemRequest]), response: ItemDecisionResponse,
  }),
  LIST_TASKS: channelSchema({
    channel: IPC_DOMAINS.BACKGROUND_TASKS,
    payload: ListTasksRequestSchema,
    response: ListTasksResponseSchema,
  }),
  GET_TASK: channelSchema({
    channel: IPC_DOMAINS.BACKGROUND_TASKS,
    payload: GetTaskRequestSchema,
    response: GetTaskResponseSchema,
  }),
  READ_TASK_LOG: channelSchema({
    channel: IPC_DOMAINS.BACKGROUND_TASKS,
    payload: ReadTaskLogRequestSchema,
    response: ReadTaskLogResponseSchema,
  }),
  DISMISS_TERMINAL_TASKS: channelSchema({
    channel: IPC_DOMAINS.BACKGROUND_TASKS,
    payload: DismissTerminalTasksRequestSchema,
    response: DismissTerminalTasksResponseSchema,
  }),
  DRAIN_NOTIFICATIONS: channelSchema({
    channel: IPC_DOMAINS.BACKGROUND_TASKS,
    payload: DrainNotificationsRequestSchema,
    response: DrainNotificationsResponseSchema,
  }),
  MARK_NOTIFICATION_DELIVERED: channelSchema({
    channel: IPC_DOMAINS.BACKGROUND_TASKS,
    payload: MarkNotificationDeliveredRequestSchema,
    response: MarkNotificationDeliveredResponseSchema,
  }),
} as const;

export type BackgroundTaskRequest = z.infer<typeof BackgroundTaskRequestSchema>;
