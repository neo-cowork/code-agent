import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseService } from '../../../src/host/services/core/databaseService';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants/defaults';
import { PROVIDER_REGISTRY } from '../../../src/shared/constants/providers';
import type { Message, Session } from '../../../src/shared/contract';

interface SeededMessageSpec {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
}

interface ScenarioSpecFile {
  seededConversation: {
    sessionId: string;
    title: string;
    knownPhrase: string;
    createdAt: number;
    updatedAt: number;
    messages: SeededMessageSpec[];
  };
}

interface ParsedSeedArgs {
  stopResume: boolean;
  dataDir: string;
  loopbackBaseUrl: string;
}

const DUMMY_LOOPBACK_API_KEY = 'local-windows-realrun-dummy';

function parseSeedArgs(argv: string[]): ParsedSeedArgs {
  let dataDir = '';
  let loopbackBaseUrl = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1] ?? '';
    if (arg === '--stop-resume') continue;
    if (arg === '--data-dir') {
      dataDir = next;
      i += 1;
    } else if (arg === '--loopback-base-url') {
      loopbackBaseUrl = next;
      i += 1;
    } else {
      throw new Error(`Unknown option for seed-meeting-notes-session: ${arg}`);
    }
  }
  if (!dataDir.trim() || dataDir.startsWith('--')) {
    throw new Error(
      'Usage: seed-meeting-notes-session.ts --data-dir <isolatedDataDir> [--loopback-base-url <http://127.0.0.1:port>]',
    );
  }
  if (loopbackBaseUrl) {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(loopbackBaseUrl);
    } catch {
      throw new Error(`Invalid --loopback-base-url "${loopbackBaseUrl}"`);
    }
    if (parsedUrl.protocol !== 'http:' || parsedUrl.hostname !== '127.0.0.1') {
      throw new Error(`--loopback-base-url must target http://127.0.0.1:<port> (got "${loopbackBaseUrl}")`);
    }
  }
  return {
    stopResume: argv.includes('--stop-resume'),
    dataDir: path.resolve(dataDir),
    loopbackBaseUrl: loopbackBaseUrl.trim(),
  };
}

function writeIsolatedLoopbackConfig(dataDir: string, loopbackBaseUrl: string): {
  provider: 'zhipu';
  model: string;
  baseUrl: string;
} {
  const model = PROVIDER_REGISTRY.zhipu.defaultModel;
  const route = { provider: 'zhipu' as const, model };
  // Write dataDir/.env first so webServer loadDotenv stops here and never falls through to ~/.code-agent/.env.
  fs.writeFileSync(
    path.join(dataDir, '.env'),
    `ZHIPU_API_KEY=${DUMMY_LOOPBACK_API_KEY}\n`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(dataDir, 'config.json'),
    `${JSON.stringify(
      {
        ui: { language: 'zh' },
        models: {
          default: 'zhipu',
          defaultProvider: 'zhipu',
          providers: {
            zhipu: {
              enabled: true,
              apiKey: DUMMY_LOOPBACK_API_KEY,
              model,
              baseUrl: loopbackBaseUrl,
            },
          },
          routing: {
            code: route,
            fast: route,
            chat: route,
            vision: route,
          },
          taskStrategy: {
            mode: 'manual',
            defaultProfile: 'main',
            profiles: { main: route },
            fallback: { enabled: false, allowCrossProvider: false },
          },
        },
        cloud: { enabled: false, warmupOnInit: false },
        connectors: { enabledNative: [] },
        mcp: { servers: [] },
      },
      null,
      2,
    )}\n`,
    'utf8',
  );
  return { provider: 'zhipu', model, baseUrl: loopbackBaseUrl };
}

async function main(): Promise<void> {
  const { dataDir, loopbackBaseUrl, stopResume } = parseSeedArgs(process.argv.slice(2));
  fs.mkdirSync(dataDir, { recursive: true });
  process.env.CODE_AGENT_DATA_DIR = dataDir;

  const loopbackConfig = loopbackBaseUrl
    ? writeIsolatedLoopbackConfig(dataDir, loopbackBaseUrl)
    : null;

  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const spec = JSON.parse(
    fs.readFileSync(path.join(moduleDir, 'scenario-spec.json'), 'utf8'),
  ) as ScenarioSpecFile;
  const seed = spec.seededConversation;
  const workingDirectory = path.join(dataDir, 'checklist-workspace');
  if (stopResume) {
    fs.mkdirSync(workingDirectory);
    const writer = 'verify-release-checklist.cjs';
    fs.copyFileSync(path.join(moduleDir, writer), path.join(workingDirectory, writer), fs.constants.COPYFILE_EXCL);
  }

  const sessionModelConfig = loopbackConfig
    ? { provider: loopbackConfig.provider, model: loopbackConfig.model }
    : { provider: DEFAULT_PROVIDER, model: DEFAULT_MODEL };

  const db = new DatabaseService(dataDir);
  try {
    await db.initialize();
    const existing = db.getSession(seed.sessionId);
    if (existing && stopResume) throw new Error('Expected a fresh isolated notes session');
    if (!existing) {
      const session: Session = {
        id: seed.sessionId,
        ...(stopResume ? { workingDirectory } : {}),
        userId: null,
        title: seed.title,
        modelConfig: sessionModelConfig,
        createdAt: seed.createdAt,
        updatedAt: seed.updatedAt,
        status: 'idle',
      };
      db.createSession(session);
      for (const msgSpec of seed.messages) {
        const message: Message = {
          id: msgSpec.id,
          role: msgSpec.role,
          content: msgSpec.content,
          timestamp: msgSpec.timestamp,
        };
        db.addMessage(seed.sessionId, message);
      }
      db.updateSession(seed.sessionId, { updatedAt: seed.updatedAt });
    } else if (loopbackConfig) {
      db.updateSession(seed.sessionId, {
        modelConfig: sessionModelConfig,
        updatedAt: seed.updatedAt,
      });
    }

    const sessions = db.listSessions(10, 0, false, null);
    const messages = db.getMessages(seed.sessionId);
    const seededSession = sessions.find((candidate) => candidate.id === seed.sessionId);
    if (!seededSession) {
      throw new Error(`Seeded session ${seed.sessionId} was not visible to unauthenticated listSessions`);
    }
    if (!messages.some((message) => message.content.includes(seed.knownPhrase))) {
      throw new Error(`Seeded session ${seed.sessionId} is missing known phrase "${seed.knownPhrase}"`);
    }

    process.stdout.write(`${JSON.stringify({
      ok: true,
      dataDir,
      dbPath: path.join(dataDir, 'code-agent.db'),
      sessionId: seed.sessionId,
      title: seed.title,
      knownPhrase: seed.knownPhrase,
      messageCount: messages.length,
      loopbackConfigured: Boolean(loopbackConfig),
      loopbackBaseUrl: loopbackConfig?.baseUrl ?? null,
    })}\n`);
  } finally {
    db.close();
  }
}

void main()
  .then(() => {
    process.exit(0);
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`[seed-meeting-notes-session] ${message}\n`);
    process.exit(1);
  });
