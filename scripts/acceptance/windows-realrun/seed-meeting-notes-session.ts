import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseService } from '../../../src/host/services/core/databaseService';
import { DEFAULT_MODEL, DEFAULT_PROVIDER } from '../../../src/shared/constants/defaults';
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

function parseDataDirArg(argv: string[]): string {
  let dataDir = '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--data-dir') {
      dataDir = argv[i + 1] ?? '';
      i += 1;
    } else {
      throw new Error(`Unknown option for seed-meeting-notes-session: ${arg}`);
    }
  }
  if (!dataDir.trim()) {
    throw new Error('Usage: seed-meeting-notes-session.ts --data-dir <isolatedDataDir>');
  }
  return path.resolve(dataDir);
}

async function main(): Promise<void> {
  const dataDir = parseDataDirArg(process.argv.slice(2));
  fs.mkdirSync(dataDir, { recursive: true });
  process.env.CODE_AGENT_DATA_DIR = dataDir;

  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const spec = JSON.parse(
    fs.readFileSync(path.join(moduleDir, 'scenario-spec.json'), 'utf8'),
  ) as ScenarioSpecFile;
  const seed = spec.seededConversation;

  const db = new DatabaseService(dataDir);
  try {
    await db.initialize();
    const existing = db.getSession(seed.sessionId);
    if (!existing) {
      const session: Session = {
        id: seed.sessionId,
        userId: null,
        title: seed.title,
        modelConfig: {
          provider: DEFAULT_PROVIDER,
          model: DEFAULT_MODEL,
        },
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
