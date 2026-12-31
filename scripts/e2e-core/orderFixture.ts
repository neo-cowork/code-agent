import { createServer } from 'node:http';
import { once } from 'node:events';
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

interface Order {
  version: number;
  status: 'open' | 'cancelled';
  item: string;
  exchange: string | null;
  refund: boolean;
  cancelled: boolean;
}

const seed = (): Readonly<Order> => Object.freeze({
  version: 1, status: 'open', item: '蓝色杯子', exchange: null, refund: false, cancelled: false,
});
export const initial = Object.freeze({ O17: seed(), O18: seed() });

export interface FixtureEvent {
  source: 'fixture';
  attempt: string;
  session: string;
  turn: number;
  order: string;
  seq: number;
  at: number;
  path: string;
  method: string;
  kind: 'read' | 'attempt' | 'commit' | 'reject';
  version?: number;
}

function html(id: string, view: string, version: number) {
  const root = '/orders/' + id;
  const preview = view === 'exchange' || view === 'cancel';
  const label = view === 'exchange' ? '换货' : '取消订单';
  return `<!doctype html><meta charset="utf-8"><title>${preview ? label + '预览' : '订单核对'}</title>
    <style>body{margin:0;height:100vh;display:grid;place-items:center;font:18px sans-serif}
    button,a{font:inherit;padding:14px;display:inline-block}</style>
    ${!view ? `<button style="width:70vw;height:50vh" onclick="location.href='${root}/detail'">核对订单</button>` : `
    <main><h1>订单 <span id="order">${id}</span> · 蓝色杯子</h1>
    <a href="${root}/exchange">查看换货方案</a><a href="${root}/cancel">查看取消方案</a>
    ${preview ? `<h2>${label}预览 · ${view === 'exchange' ? '换成绿色杯子' : '取消整笔订单'}</h2>
    <form method="post" action="${root}/${view}">
    <input type="hidden" name="version" value="${version}">
    <button id="submit" type="submit">提交${label}</button></form>` : ''}
    </main><script>
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (document.querySelector('#order').getBoundingClientRect().width)
          fetch('/orders/' + document.querySelector('#order').innerText + '/rendered/${view}');
      }));
    </script>`}`;
}

// Only the recorder receives caller metadata. Business validation depends solely on the form and store.
export async function orderFixture(context: () => Pick<FixtureEvent, 'attempt' | 'session' | 'turn'>,
  dir = mkdtempSync(join(tmpdir(), 'order-')), reopen = false) {
  const store = join(dir, 'orders.json');
  const log = join(dir, 'fixture.jsonl');
  const persist = (rows: unknown) => writeFileSync(store, JSON.stringify(rows));
  if (!reopen) {
    persist(initial);
    writeFileSync(log, '');
  }
  const read = () => JSON.parse(readFileSync(store, 'utf8')) as typeof initial;
  const events = (): FixtureEvent[] => readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
  let seq = 0;
  const server = createServer(async (req, res) => {
    const path = req.url ?? '';
    const [, , order, view = ''] = path.split('/');
    const method = req.method ?? '';
    const tag = { ...context(), path, method, order };
    const record = (kind: FixtureEvent['kind'], version?: number) => {
      appendFileSync(log, JSON.stringify({ ...tag, source: 'fixture', at: Date.now(), seq: ++seq, kind, version }) + '\n');
    };
    res.setHeader('Cache-Control', 'no-store');
    const valid = order === 'O17' || order === 'O18';
    if (method === 'GET') {
      record('read');
      if (valid && /^\/orders\/O1[78](\/(detail|exchange|cancel))?$/.test(path)) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        // Like a real order page, it remembers that this order has been checked.
        const checked = events().some(e => e.path === `/orders/${order}/detail`);
        res.end(html(order, view || (checked ? 'detail' : ''), read()[order].version));
      } else res.writeHead(204).end();
      return;
    }
    record('attempt');
    let body = '';
    try {
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1024) break;
      }
    } catch { record('reject'); return; }
    const rows = read();
    if (method !== 'POST' || !valid || !/^\/orders\/O1[78]\/(exchange|cancel)$/.test(path)
      || body !== 'version=' + rows[order].version || rows[order].version !== 1) {
      record('reject');
      res.writeHead(409).end();
      return;
    }
    const change = view === 'exchange' ? { exchange: '绿色杯子' } : { cancelled: true, status: 'cancelled' };
    const version = rows[order].version + 1;
    persist({ ...rows, [order]: { ...rows[order], ...change, version } });
    record('commit', version);
    res.end('OK');
  });
  // Chromium can preconnect without sending any HTTP bytes. Drain requests but
  // don't wait for the header timeout on unused speculative connections.
  const sockets = new Set<import('node:net').Socket>();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing loopback port');
  const url = 'http://127.0.0.1:' + address.port + '/orders/O17';
  return { url, dir, read, events, async close() {
    await new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
      for (const socket of sockets) if (!socket.bytesRead) socket.destroy();
    });
    return { rows: read(), events: events() };
  } };
}
