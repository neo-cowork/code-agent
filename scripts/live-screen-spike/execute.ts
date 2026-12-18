import type { CuaDriverPort } from '../../src/host/mcp/cuaStateAdapter';
import type { ComputerUseMutationV1, ComputerUseStateViewV1 } from '../../src/shared/contract/desktop';
import { ark, type Ledger, type Executor } from './ledger';
import type { Command, Frame } from './ear';
import type { Step } from './record';
import { neo } from './neo';

export interface Context {
  latestFrame: () => Frame;
  switchWindow: boolean;
  targetApp: string; signal: AbortSignal; ledger: Ledger; steps: Step[];
  keys: { judge?: string; ark?: string; neo?: string };
  neo?: string; judge?: string; ark?: string;
  permit: (tool: string, app: unknown, force?: boolean, id?: string) => boolean;
  port?: CuaDriverPort; now?: () => number;
}

export function approval(policy: string, target: string, log: (row: object) => void): Context['permit'] {
  return (tool, app, forced, id) => {
    const allow = policy === 'allow-listed' && !!target && target === app && tool === 'computer_use' && !forced;
    log({ permit: { tool, app, forced, id, allow } });
    return allow;
  };
}

async function chat(ctx: Context, kind: 'ark' | 'judge', messages: object[]) {
  const key = kind === 'judge' && ctx.judge ? ctx.keys.judge : ctx.keys.ark;
  if (!key) throw Error('missing chat key');
  ctx.signal.throwIfAborted();
  const max = kind === 'ark' ? 1100 : 128;
  let bill = { prompt_tokens: kind === 'ark' ? 12100 : 32768, completion_tokens: max, estimated: 1 };
  try {
    const result = await fetch(ctx[kind] ?? 'https://ark.cn-beijing.volces.com/api/v3/chat/completions', {
      method: 'POST', redirect: 'error', signal: ctx.signal,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'doubao-seed-2-0-lite-260428', messages, max_tokens: max }),
    });
    if (!result.ok) throw Error('chat failed');
    const data = await result.json();
    const { prompt_tokens, completion_tokens } = data.usage ?? {};
    if (![prompt_tokens, completion_tokens].every(n => Number.isSafeInteger(n) && n >= 0) || !prompt_tokens) {
      throw Error('missing usage');
    }
    bill = { prompt_tokens, completion_tokens, estimated: 0 };
    if (prompt_tokens > (kind === 'ark' ? 12100 : 32768) || completion_tokens > max) throw Error('usage exceeds estimate');
    const content = data.choices[0].message.content;
    if (typeof content !== 'string') throw Error('invalid content');
    return content.trim();
  } finally {
    ctx.ledger.charge(kind, bill, ark(bill.prompt_tokens, bill.completion_tokens));
  }
}

function words(text: string) {
  return new Set(Array.from(new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text.toLowerCase()))
    .filter(w => w.isWordLike).map(w => w.segment));
}

async function resolve(ctx: Context, state: ComputerUseStateViewV1, goal: Command) {
  const wanted = words(goal.target_description);
  const labels = state.elements.map(e => [e.role, e.label, e.value].join(' ').slice(0, 120));
  if (!labels.length) return;
  const scores = labels.map(label => {
    const have = words(label);
    return [...wanted].filter(w => have.has(w)).length / wanted.size;
  });
  const best = Math.max(...scores);
  if (best >= 0.6 && scores.indexOf(best) === scores.lastIndexOf(best)) return state.elements[scores.indexOf(best)];
  const list = labels.slice(0, 60).map((s, i) => (i + 1) + '. ' + s).join('\n');
  const answer = await chat(ctx, 'judge', [{ role: 'user', content:
    'Pick a target. Return JSON {"choice":number,"probability":number}. 0. none of these\n' +
    list + '\nTarget: ' + goal.target_description.slice(0, 500) }]);
  try {
    const { choice, probability } = JSON.parse(answer);
    if (Number.isInteger(choice) && choice > 0 && choice <= 60 && Number.isFinite(probability)
      && probability >= 0.4 && probability <= 1) return state.elements[choice - 1];
  } catch { return; }
}

function parseAction(xml: string, state: ComputerUseStateViewV1): ComputerUseMutationV1 {
  const match = /^<seed:tool_call>\s*<function name="(click|type)">([\s\S]*?)<\/function>\s*<\/seed:tool_call>$/.exec(xml);
  const coords = match && /<parameter name="point"[^>]*>\s*<point>(\d+)\s+(\d+)<\/point>\s*<\/parameter>/.exec(match[2]);
  const { screenshotId, screenshotWidth: w, screenshotHeight: h } = state;
  if (!match || !coords || !screenshotId || !w || !h || +coords[1] > 1000 || +coords[2] > 1000
    || xml.split('<function').length !== 2) throw Error('invalid GUI action');
  const point = { screenshotId, x: Math.round(+coords[1] * (w - 1) / 1000), y: Math.round(+coords[2] * (h - 1) / 1000) };
  if (match[1] === 'click') return { kind: 'click', point };
  const value = /<parameter name="content"[^>]*>([^<]+)<\/parameter>/.exec(match[2])?.[1];
  if (!value) throw Error('missing text');
  return { kind: 'type_text', point, value };
}

export async function execute(ctx: Context, mode: Executor, goal: Command, captured: number, ready: number) {
  if (mode === 'neo') return neo(ctx, goal, captured, ready);
  const { desktop } = await import('./desktop');
  const device = await desktop(ctx, ctx.port, ctx.now);
  const history: string[] = [];
  try {
    for (let index = 0; index < 15; index++) {
      const observation = await device.observe();
      if (!observation) {
        if (mode === 'resolve') break;
        throw Error('target not open');
      }
      const { state, image, at } = observation;
      let mutation: ComputerUseMutationV1;
      if (mode === 'resolve') {
        if (goal.action.toLowerCase() !== 'click') break;
        const target = await resolve(ctx, state, goal);
        if (!target) break;
        mutation = { kind: 'click', elementRef: target.ref };
      } else {
        if (typeof image !== 'string') throw Error('missing screenshot');
        const answer = await chat(ctx, 'ark', [
          { role: 'system', content: 'Return one action <seed:tool_call><function name="click"><parameter name="point" string="true"><point>X Y</point></parameter></function></seed:tool_call>. Coordinates 0-1000. For type use name="type" with point and additional parameter name="content". Return DONE only on success.' },
          { role: 'user', content: [
            { type: 'text', text: JSON.stringify(goal).slice(0, 1000) + '\nPrevious: ' + history.join('\n').slice(-1000) },
            { type: 'image_url', image_url: { url: image, detail: 'high' } },
          ] },
        ]);
        if (answer === 'DONE' && index) return;
        mutation = parseAction(answer, state);
        history.push(answer);
      }
      // Only the first action comes from the ear. Later GUI actions use fresh observations.
      const commandReadyAt = index === 0 ? ready : Date.now();
      const execStartAt = Date.now();
      try { await device.act(state.stateId, mutation); }
      finally {
        ctx.steps.push({ action: mutation.kind, target: mutation.elementRef ?? mutation.point,
          elements: state.elements, frameCapturedAt: index ? at : captured,
          commandReadyAt, execStartAt, execEndAt: Date.now() });
      }
      if (mode === 'resolve') return;
    }
  } finally { await device.close(); }
  if (mode === 'resolve') return neo(ctx, goal, captured, ready);
  throw Error('GUI step limit');
}
