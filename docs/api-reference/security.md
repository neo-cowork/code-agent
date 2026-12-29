# Security Module API Reference

> **Status**: SCAFFOLD - Will be completed when Session A finishes A1-A5

This document describes the security module APIs for Code Agent.

## Overview

The security module provides runtime security monitoring, sensitive information detection, and audit logging.

## Modules

### Command Monitor (`src/host/security/commandMonitor.ts`)

Monitors bash command execution for security concerns.

```typescript
// TODO: Document when A1 is complete
interface CommandMonitor {
  preExecute(command: string): Promise<ValidationResult>;
  monitor(pid: number): void;
  postExecute(result: ExecutionResult): Promise<void>;
}

interface ValidationResult {
  allowed: boolean;
  reason?: string;
  securityFlags?: string[];
}
```

#### Methods

##### `preExecute(command: string): Promise<ValidationResult>`

Validates a command before execution.

**Parameters:**
- `command` - The shell command to validate

**Returns:**
- `ValidationResult` with `allowed` boolean and optional `reason`

**Example:**
```typescript
// TODO: Add example when implemented
const result = await commandMonitor.preExecute('rm -rf node_modules');
if (!result.allowed) {
  console.log('Blocked:', result.reason);
}
```

##### `postExecute(result: ExecutionResult): Promise<void>`

Records execution result for audit logging.

---

### Sensitive Detector (`src/host/security/sensitiveDetector.ts`)

Detects sensitive information patterns in text content.

```typescript
// TODO: Document when A2 is complete
interface SensitiveDetector {
  detect(text: string): SensitiveMatch[];
  mask(text: string): string;
}

interface SensitiveMatch {
  type: SensitiveType;
  start: number;
  end: number;
  masked: string;
}

type SensitiveType =
  | 'apiKey'
  | 'awsSecret'
  | 'awsAccessKey'
  | 'githubToken'
  | 'privateKey'
  | 'password'
  | 'databaseUrl'
  | 'jwtToken'
  | 'oauth'
  | 'basicAuth';
```

#### Supported Patterns

| Type | Pattern Description | Example |
|------|---------------------|---------|
| `apiKey` | Generic API keys | `api_key=sk-123...` |
| `awsSecret` | AWS Secret Access Key | 40-char base64 |
| `awsAccessKey` | AWS Access Key ID | `AKIA...` |
| `githubToken` | GitHub Personal Access Token | `ghp_...` |
| `privateKey` | SSH/PGP private keys | `-----BEGIN ... PRIVATE KEY-----` |
| `password` | Password patterns in URLs/configs | `password=...` |
| `databaseUrl` | Database connection strings | `postgres://user:pass@...` |

---

### Audit Logger (`src/host/security/auditLogger.ts`)

Records all tool executions to JSONL audit logs.

```typescript
// TODO: Document when A3 is complete
interface AuditLogger {
  log(entry: AuditEntry): Promise<void>;
  query(options: QueryOptions): Promise<AuditEntry[]>;
  getLogPath(date: Date): string;
}

interface AuditEntry {
  timestamp: number;
  eventType: 'tool_usage' | 'permission_check' | 'file_access' | 'security_incident';
  sessionId: string;
  toolName: string;
  input: Record<string, unknown>;
  output?: string;
  duration: number;
  success: boolean;
  securityFlags?: string[];
}

interface QueryOptions {
  startTime?: number;
  endTime?: number;
  sessionId?: string;
  eventType?: AuditEntry['eventType'];
  toolName?: string;
}
```

#### Log File Location

Logs are stored at `~/.code-agent/audit/YYYY-MM-DD.jsonl`

#### Example Log Entry

```json
{
  "timestamp": 1705968000000,
  "eventType": "tool_usage",
  "sessionId": "sess_abc123",
  "toolName": "bash",
  "input": { "command": "git status" },
  "output": "On branch main...",
  "duration": 150,
  "success": true
}
```

Entries written during a persistent role's work, or around a call that made a role read its background materials, record
what happened without the words. They keep the tool, session, decision, rule, flags, outcome, duration, text sizes, the
programs a command runs and the paths that exist. Commands, search patterns, links, other text, output and error text
become a size note, because a role may quote its materials in any of them and the file is shared by every chat and
outlives a deleted material. The full call stays in the role's own conversation.

`AuditLogger.log()` applies this itself (`roleTextScope.ts`, `roleAuditEntry.ts`), so a new caller needs no extra step.
The two log files, `completion-summaries.jsonl`, the run traces in `traces/` and a policy file's own audit log follow the
same rule at their own writers. In a log line the host's sentence stops at the first value it repeats, such as a link, a
quoted text or an error message, and its data keeps identifiers, codes, numbers and existing paths only.

Files that a run leaves behind follow it too: `capability-candidates.json`, `subagent-context-store.json`,
`background-tasks.json`, the steps of a stopped helper and the page proof ledger under `sessions/`, and
`logs/cua-failures.jsonl`. A role's helper keeps its conversation in memory, and after a restart only the facts of its run
are left. A persistent role here means an expert with its own asset directory. Ordinary helpers such as `explore` have a
role name as well, and their records stay whole unless an expert started them.

Work that outlives its call has an owner instead (`security/roleTaskAccess.ts`). A background command, a terminal
session or a right-rail terminal that an expert used belongs to the chat it ran in, and inside that chat to that expert.
`Process`, `task_output`, `kill_shell` and the `terminal_*` tools list and open it for that chat only. Every other caller
gets the answer for an unknown ID, also after the material was deleted and after a restart. The chat keeps the command,
the output and the log. The logs lie in `role-task-logs/`. An expert can open the log of its own command there with
`Read`, because its tool list may have `Bash` without `Process`. File tools refuse everything else in that folder,
commands may not name it and the command sandbox hides it like the database. Ordinary work stays in `tasks/` and `pty/`
and visible to every chat. The user's own panels and commands are not filtered. Two limits remain. While a command runs,
the operating system shows its arguments to other programs of the same user. Where commands run without a sandbox, a
recursive search of the data folder can reach these logs as it can reach the database.

---

### Log Masker (`src/host/security/logMasker.ts`)

Automatically masks sensitive information in log output.

```typescript
// TODO: Document when A5 is complete
interface LogMasker {
  mask(text: string): string;
  maskObject(obj: Record<string, unknown>): Record<string, unknown>;
}
```

#### Masking Format

Sensitive values are replaced with `***REDACTED***`.

**Example:**
```typescript
const masked = logMasker.mask('api_key=sk-secret123');
// Result: 'api_key=***REDACTED***'
```

---

## Integration

### Tool Executor Integration

The security module integrates with `toolExecutor.ts`:

```typescript
// Simplified integration flow
async function executeToolSecurely(tool: string, args: unknown) {
  // 1. Pre-execution validation
  if (tool === 'bash') {
    const validation = await commandMonitor.preExecute(args.command);
    if (!validation.allowed) {
      return { error: validation.reason };
    }
  }

  // 2. Execute tool
  const startTime = Date.now();
  const result = await executeTool(tool, args);
  const duration = Date.now() - startTime;

  // 3. Audit logging with masking
  await auditLogger.log({
    timestamp: startTime,
    eventType: 'tool_usage',
    toolName: tool,
    input: logMasker.maskObject(args),
    output: logMasker.mask(result.output),
    duration,
    success: result.success,
    securityFlags: result.securityFlags,
  });

  return result;
}
```

---

## Configuration

Security module configuration in `.claude/settings.json`:

```json
{
  "security": {
    "auditLog": {
      "enabled": true,
      "retentionDays": 30
    },
    "sensitiveDetection": {
      "enabled": true,
      "customPatterns": []
    },
    "commandMonitor": {
      "blockedPatterns": ["rm -rf /", ":(){ :|:& };:"],
      "warningPatterns": ["sudo", "chmod 777"]
    }
  }
}
```

---

## See Also

- [Security Test Scaffolds](../../tests/unit/security/)
- [E2E Security Tests](../../tests/e2e/security.test.ts)
