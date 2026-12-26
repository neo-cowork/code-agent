// Only full-agent calls registered by a live workflow can affect its clock.
type ApprovalEdge = (requestId: string, pending: boolean) => void;

const children = new Map<string, { token: symbol; edge: ApprovalEdge; pending: Set<string> }>();

export function observeWorkflowChildApprovals(
  sessionId: string | undefined,
  agentId: string,
  edge: ApprovalEdge,
): () => void {
  if (!sessionId) return () => {};
  const key = JSON.stringify([sessionId, agentId]);
  const observer = { token: Symbol(), edge, pending: new Set<string>() };
  children.set(key, observer);
  return () => {
    if (children.get(key) === observer) children.delete(key);
  };
}

/** True while a running workflow still owns this agent call. */
export function isLiveWorkflowChild(sessionId: string | undefined, agentId: string): boolean {
  return Boolean(sessionId) && children.has(JSON.stringify([sessionId, agentId]));
}

export function beginWorkflowChildApproval(
  { sessionId, agentId, id }: { sessionId?: string; agentId?: string; id: string },
): () => void {
  if (!sessionId || !agentId) return () => {};
  const key = JSON.stringify([sessionId, agentId]);
  const observer = children.get(key);
  // An attended request can move into the parked lane with the same ID.
  if (!observer || observer.pending.has(id)) return () => {};
  const { token } = observer;
  observer.pending.add(id);
  observer.edge(id, true);
  return () => {
    const current = children.get(key);
    if (current?.token === token && current.pending.delete(id)) current.edge(id, false);
  };
}
