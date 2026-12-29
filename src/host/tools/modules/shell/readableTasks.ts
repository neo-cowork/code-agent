import { getAllBackgroundTasks, getBackgroundTask, isTaskId } from '../../shell/backgroundTasks';
import { getAllPtySessions, isPtySessionId } from '../../shell/ptyExecutor';
import { mayReadRoleTask } from '../../../security/roleTaskAccess';

/**
 * Background work as the chat that calls a tool may see it. The tools use these and not the unfiltered lists, which
 * serve the user's own panels and the shutdown.
 */
type Reader = { sessionId: string };

export const readableTasks = (reader: Reader) =>
  getAllBackgroundTasks().filter((task) => mayReadRoleTask(task.roleOwner, reader.sessionId));

export const readablePtySessions = (reader: Reader) =>
  getAllPtySessions().filter((session) => mayReadRoleTask(session.roleOwner, reader.sessionId));

export const isReadableTask = (id: string, reader: Reader) =>
  isTaskId(id) && mayReadRoleTask(getBackgroundTask(id)?.roleOwner, reader.sessionId);

export const isReadablePtySession = (id: string, reader: Reader) =>
  isPtySessionId(id) && mayReadRoleTask(getAllPtySessions().find((session) => session.sessionId === id)?.roleOwner, reader.sessionId);
