import { once } from 'node:events';
import { rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { makeFreshDirs, startServer, stopServer } from './recoveryMatrixHost';

type Completion = {
  messages: { role: string; content: unknown }[];
  tools?: { function: { name: string } }[];
  stream: boolean;
  model: string;
};

type Turn = { tools: string[]; results: string[]; input: string };
export type L1Reply = string | { name: string; args: Record<string, string> };

// Only model completions are scripted. The web host owns the session, invokes
// tools and parks actual pending requests for /api/agent/permission-response.
export function l1WebHost(reply: (turn: Turn) => L1Reply | Promise<L1Reply>) {
  return async function baseURL({ browserName }: { browserName: string }, use: (url: string) => Promise<void>) {
    const dirs = await makeFreshDirs(`l1-${browserName}`);
    const model = createServer(async (req, res) => {
      if (!req.url?.endsWith('/chat/completions')) {
        res.writeHead(404).end();
        return;
      }
      let body = '';
      for await (const chunk of req) body += chunk;
      const { messages, tools, stream, model } = JSON.parse(body) as Completion;
      const results = messages.filter(m => m.role === 'tool').map(m => JSON.stringify(m.content));
      const answer = tools?.length ? await reply({
        tools: tools.map(t => t.function.name), results, input: JSON.stringify(messages),
      }) : '本轮检查已结束。';
      const message = typeof answer === 'string' ? { role: 'assistant', content: answer } : {
        role: 'assistant',
        tool_calls: [{
          id: `l1-${answer.name}-${results.length}`, type: 'function',
          function: { name: answer.name, arguments: JSON.stringify(answer.args) },
        }],
      };
      const finish = message.tool_calls ? 'tool_calls' : 'stop';
      const meta = { id: 'l1-completion', created: 1, model };
      if (!stream) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ...meta, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish }] }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (delta: object, reason: string | null) => {
        const choices = [{ index: 0, delta, finish_reason: reason }];
        res.write(`data: ${JSON.stringify({ ...meta, object: 'chat.completion.chunk', choices })}\n\n`);
      };
      send(message.tool_calls ? { role: 'assistant', tool_calls: [{ index: 0, ...message.tool_calls[0] }] } : message, null);
      send({}, finish);
      res.end('data: [DONE]\n\n');
    });
    try {
      model.listen(0, '127.0.0.1');
      await once(model, 'listening');
      const address = model.address();
      if (!address || typeof address === 'string') throw new Error('Missing loopback model port');
      await writeFile(join(dirs.dataDir, '.env'), '');
      // The recovery fixture pins all providers to this loopback port and disables fallback.
      const host = await startServer({
        dirs, localModel: false, closedBaseUrlPort: address.port,
        extraEnv: {
          OPENROUTER_API_KEY: '',
          CODE_AGENT_KEYCHAIN_DISABLED: '1', CODE_AGENT_SKIP_CLOUD_SESSION_LIST: '1',
          npm_config_offline: 'true', npm_config_cache: join(dirs.root, 'npm'),
        },
      });
      try {
        await use(host.baseUrl);
      } finally {
        await stopServer(host);
      }
    } finally {
      model.close();
      model.closeAllConnections();
      await rm(dirs.root, { recursive: true, force: true, maxRetries: 3 });
    }
  };
}
