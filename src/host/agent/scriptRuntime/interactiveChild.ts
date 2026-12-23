import { INTERACTIVE_SCRIPT as limits } from '../../../shared/constants/interactiveScript';

// Only realm-local functions and values are visible to the script. The
// outer callback is lexical, accepts strings and never returns a host object
// or throws a host exception into the realm.
const setup = String.raw`
(send, names) => {
  'use strict';
  const root = globalThis;
  for (const key of ['console','Date','Intl','Temporal','WebAssembly','Atomics',
    'SharedArrayBuffer','WeakRef','FinalizationRegistry','eval','Function','globalThis']) {
    Object.defineProperty(root, key, { value: undefined, configurable: false, writable: false });
  }
  Object.defineProperty(Math, 'random', { value: undefined, configurable: false, writable: false });
  const parse = JSON.parse, stringify = JSON.stringify;
  const create = Object.create, freeze = Object.freeze;
  const PromiseCtor = Promise;
  const waiters = create(null);
  const tools = create(null);
  let next = 0;
  for (const name of parse(names)) {
    tools[name] = freeze((args = {}) => new PromiseCtor((resolve, reject) => {
      const input = stringify(args, (_, v) => {
        if (typeof v === 'number' && (!Number.isFinite(v) || Object.is(v, -0))
            || ['undefined','function','symbol','bigint'].includes(typeof v)) throw Error();
        return v;
      });
      const id = ++next;
      waiters[id] = { resolve, reject };
      send('call', id, name, input);
    }));
  }
  return {
    tools: freeze(tools),
    async receive(line) {
      await 0;
      const { id, result } = parse(line);
      const waiter = waiters[id];
      delete waiters[id];
      waiter.resolve(result);
    },
    async execute(fn) {
      await 0;
      try {
        const value = await fn(tools);
        send('done', 0, '', stringify(value));
      } catch {
        send('failed');
      }
    }
  };
}`;

// Never put program text, data or secrets in argv. Probe the actual process
// before the host sends the init frame. Node permissions complement the OS.
export const interactiveChild = String.raw`
'use strict';
const vm = require('node:vm');
const readline = require('node:readline');
if (!process.permission || ['fs.read','fs.write','child','worker','addons'].some(
    scope => process.permission.has(scope))) process.exit(1);
// Only run guest code while draining this private microtask queue under
// a VM deadline. Even a host crash during a busy loop cannot strand Node
// forever waiting for an event-loop turn to observe stdin EOF.
const context = vm.createContext(Object.create(null), {
  codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate',
});
const drain = new vm.Script('void 0');
const setup = vm.runInContext(${JSON.stringify(setup)}, context);
let realm, sliceMs, finished = false, buffered = 0;
const pending = new Set();
function write(frame) {
  const line = JSON.stringify(frame) + '\n';
  const size = Buffer.byteLength(line);
  if (size - 1 > ${limits.frameBytes}) return fail('FRAME_LIMIT');
  if (buffered + size > ${limits.backlogBytes}) return fail('BACKLOG_LIMIT');
  buffered += size;
  process.stdout.write(line, () => { buffered -= size; });
}
function fail(error) {
  finished = true;
  process.stdout.end(JSON.stringify({ type: 'failed', error }) + '\n', () => process.exit(1));
}
function send(type, id, name, text) {
  if (finished) return;
  try {
    if (type === 'failed' || typeof text !== 'string') return fail('SCRIPT_FAILED');
    if (Buffer.byteLength(text) > ${limits.frameBytes}) return fail('FRAME_LIMIT');
    if (type === 'call') {
      if (id > ${limits.calls}) return fail('CALL_LIMIT');
      pending.add(id);
      write({ type, id, name, args: JSON.parse(text) });
    } else {
      if (pending.size) return fail('UNFINISHED');
      finished = true;
      write({ type, result: JSON.parse(text) });
    }
  } catch { process.exit(1); }
}
readline.createInterface({ input: process.stdin }).on('line', line => {
  if (finished) return;
  const message = JSON.parse(line);
  if (!realm) {
    sliceMs = Math.min(message.activeMs, ${limits.activeMs});
    realm = setup(send, JSON.stringify(message.names));
    write({ type: 'ack', id: 0 });
    const fn = vm.runInContext('(async function(tools){"use strict";\n' + message.code + '\n})', context);
    realm.execute(fn);
  } else {
    if (!pending.delete(message.id)) return fail('INVALID_FRAME');
    realm.receive(line);
    write({ type: 'ack', id: message.id });
  }
  try {
    drain.runInContext(context, { timeout: sliceMs });
  } catch {
    fail('TIME_LIMIT');
  }
});
process.stdin.on('end', () => process.exit(1));
write({ type: 'ready' });
`;
