import type { Context } from './execute';
import type { Command } from './ear';

export async function neo(ctx: Context, goal: Command, captured: number, ready: number) {
  const base = ctx.neo ?? 'http://127.0.0.1:8181';
  const post = (route: string, body: unknown, signal = ctx.signal) => fetch(new URL(route, base), {
    method: 'POST', redirect: 'error', signal, body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream',
      ...(ctx.keys.neo ? { Authorization: 'Bearer ' + ctx.keys.neo } : {}) },
  });
  const response = await post('/api/run', {
    prompt: 'Use only computer_use within ' + ctx.targetApp + '. ' + JSON.stringify(goal),
    project: process.cwd(),
  });
  if (!response.ok || !response.body) throw Error('Neo run failed');
  const calls = new Map<string, { start: number; target: unknown; action: string; elements: unknown[]; at: number }>();
  let sessionId: string | undefined;
  let runId: string | undefined;
  let complete = false;
  let failed = false;
  let acted = false;
  let elements: unknown[] = [];
  let observationAt: number | undefined;
  let buffer = '';
  try {
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += chunk.value;
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop()!;
      for (const frame of frames) {
        const event = /^event: *(.*)$/m.exec(frame)?.[1];
        const line = /^data: *(.*)$/m.exec(frame)?.[1];
        if (!line) continue;
        const data = JSON.parse(line);
        const at = Date.now();
        if (event === 'task_start') {
          sessionId = data.sessionId;
          runId = data.runId;
        } else if (event === 'permission_request' && !data.resolved) {
          if (!sessionId || data.sessionId !== sessionId || !data.id) throw Error('unbound request');
          const allow = ctx.permit(data.tool, data.details?.targetApp?.name, data.forceConfirm, data.id);
          const reply = await post('/api/agent/permission-response', [data.id, allow ? 'allow' : 'deny', sessionId]);
          const result = await reply.json();
          if (!reply.ok || !result.success || result.data?.closed) throw Error('permission undelivered');
          failed ||= !allow;
        } else if (event === 'tool_call_start' && data.name === 'computer_use') {
          const args = data.arguments ?? data.input ?? {};
          if (args.operation !== 'observe' && args.operation !== 'list_roots') {
            calls.set(data.id, { start: at, action: args.mutation?.kind ?? goal.action,
              target: args.mutation?.elementRef ?? args.mutation?.point ?? goal.target_description, elements, at: acted ? (observationAt ?? captured) : captured });
          }
        } else if (event === 'tool_call_end') {
          const call = calls.get(data.toolCallId);
          if (call) {
            ctx.steps.push({ action: call.action, target: call.target, elements: call.elements,
              frameCapturedAt: call.at, commandReadyAt: acted ? call.start : ready, execStartAt: call.start, execEndAt: at });
            calls.delete(data.toolCallId);
            failed ||= !data.success;
            acted = true;
          }
          const state = data.metadata?.computerUseStateV1;
          if (state?.elements) { elements = state.elements; observationAt = at; }
        } else if (event === 'agent_complete') complete = true;
        else if (event === 'error' || event === 'agent_cancelled') failed = true;
      }
    }
    if (!complete || !acted || calls.size || failed) throw Error('Neo incomplete');
  } finally {
    if (!complete && sessionId && runId) {
      await post('/api/cancel', { runId, sessionId }, AbortSignal.timeout(2000)).catch(() => undefined);
    }
  }
}
