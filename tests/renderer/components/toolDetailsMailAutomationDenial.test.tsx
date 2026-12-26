// @vitest-environment jsdom
// The registered resolver's own Mail refusal (real connector and module, only the AppleScript process boundary
// stubbed) is carried in the app's tool-result shape into the real folded group and the real details card.
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, ToolCall } from '@shared/contract';
import { getConnectorRegistry } from '../../../src/host/connectors';
import { mailConnector } from '../../../src/host/connectors/native/mail';
import { runAppleScript } from '../../../src/host/connectors/native/osascript';
import { getToolResolver } from '../../../src/host/tools/dispatch/toolResolver';
import { mailSchema } from '../../../src/host/tools/modules/connectors/mail.schema';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import type { ToolContext } from '../../../src/host/tools/types';
import { MAILBOX_CONNECTOR_ID } from '../../../src/shared/constants';
import { ToolStepGroup } from '../../../src/renderer/components/features/chat/ToolStepGroup';
import { ToolDetails } from '../../../src/renderer/components/features/chat/MessageBubble/ToolCallDisplay/ToolDetails';
import { projectTurns } from '../../../src/renderer/hooks/useTurnProjection';
import { zh } from '../../../src/renderer/i18n';

vi.mock('../../../src/renderer/hooks/useI18n', () => ({ useI18n: () => ({ t: zh, language: 'zh' }) }));
vi.mock('../../../src/renderer/stores/appStore', () => ({
  useAppStore: (selector: (s: { openPreview: () => void; openSettingsTab: () => void }) => unknown) =>
    selector({ openPreview: () => undefined, openSettingsTab: () => undefined }),
}));

const { runScript } = vi.hoisted(() => ({ runScript: vi.fn() }));

// The osascript process boundary fails the way execFile reports a refused Apple event. Nothing else is replaced.
vi.mock('../../../src/host/connectors/native/osascript', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/host/connectors/native/osascript')>(),
  runAppleScript: runScript,
}));

const id = 'tc-mail-automation-denied';
const args = { action: 'list_messages', mailbox: 'INBOX', limit: 3 };
const prompt = '读一下收件箱最新的三封邮件';

function decodeHtml(markup: string): string {
  return markup.replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;/g, "'");
}

async function refusedRead(): Promise<ToolCall> {
  const requestPermission = vi.fn(async () => true);
  const resolved = await getToolResolver().execute(mailSchema.name, args, {
    workingDirectory: process.cwd(), currentToolCallId: id, abortSignal: new AbortController().signal, requestPermission,
  } as unknown as ToolContext);
  // The engine's regular result shape: the resolver result plus its call id.
  return { id, name: mailSchema.name, arguments: args, result: { toolCallId: id, ...resolved } };
}

describe('a Mail read refused by macOS Automation in the real card', () => {
  const connectors = getConnectorRegistry();
  const registry = getProtocolRegistry();
  const alreadyRegistered = registry.has(mailSchema.name);

  beforeAll(() => {
    expect(connectors.get(MAILBOX_CONNECTOR_ID)).toBeUndefined();
    connectors.register(mailConnector);
    if (!alreadyRegistered) {
      registry.register(mailSchema, async () => (await import('../../../src/host/tools/modules/connectors/mail')).mailModule);
    }
  });

  afterAll(() => {
    connectors.unregister(mailConnector.id);
    if (!alreadyRegistered) registry.unregister(mailSchema.name);
  });

  beforeEach(() => {
    runScript.mockReset();
    runScript.mockImplementation(async (lines: string[]) => {
      throw Object.assign(new Error(`Command failed: osascript ${lines.flatMap((line) => ['-e', line]).join(' ')}`), {
        stderr: 'execution error: Not authorized to send Apple events to Mail. (-1743)',
      });
    });
  });

  afterEach(cleanup);

  it('folds to the authorization sentence and opens the sanitized original error from the real toggle', async () => {
    // Guard: the stub must cover the process boundary before the real resolver runs, so no osascript that
    // controls Mail can start on the developer's machine. An unstubbed call only runs a script that returns 1.
    runScript.mockResolvedValueOnce('wired');
    expect(await runAppleScript(['return 1'])).toBe('wired');
    const toolCall = await refusedRead();
    // The guard's probe, the Mail refresh before the read (sync_before_read, refused the same way), then the real
    // Mail read: the native builder selected the Mail app and the INBOX mailbox.
    expect(runScript).toHaveBeenCalledTimes(3);
    expect(runScript.mock.calls[1][0]).toContain('synchronize with acc');
    expect(runScript).toHaveBeenLastCalledWith(
      expect.arrayContaining(['tell application "Mail"', 'set targetMailbox to mailbox "INBOX"']),
      expect.objectContaining({ permissionTarget: 'com.apple.mail' }),
    );
    const copy = zh.toolStepHumanize.connectorFailureCodes.not_authorized.mail;
    expect(toolCall.result).toMatchObject({ success: false, metadata: { code: 'not_authorized' } });

    const user: Message = { id: 'u1', role: 'user', content: prompt, timestamp: 1 };
    const assistant: Message = { id: 'a1', role: 'assistant', content: '', timestamp: 2, toolCalls: [toolCall] };
    const nodes = projectTurns([user, assistant], 'session-mail-denial', false).turns.flatMap((turn) => turn.nodes);
    const node = nodes.find((candidate) => candidate.type === 'tool_call');
    if (!node) throw new Error('the refused Mail read was not projected into the turn');

    const folded = decodeHtml(renderToStaticMarkup(React.createElement(ToolStepGroup, { nodes: [node] })));
    expect(folded).toContain(copy.folded);
    expect(folded).not.toContain(zh.toolStepHumanize.failureReasonMissing);
    expect(folded).not.toContain(zh.toolStepHumanize.rawFailureCodeFallback);
    expect(folded).not.toMatch(/能力中心|重新连接|osascript|-1743|not_authorized/);

    const { container } = render(<ToolDetails toolCall={toolCall} />);
    const error = toolCall.result?.error ?? '';
    expect(error).toMatch(/^Mail 未获授权：请在「系统设置 > 隐私与安全性 > 自动化」中允许 Neo 控制 Mail，然后重试。$/);
    expect(screen.queryByTestId('tool-raw-error-content')).toBeNull();
    expect(container.textContent).toContain(copy.summary);
    expect(container.textContent).toContain(copy.detail);
    expect(container.textContent).not.toContain(error);

    fireEvent.click(screen.getByTestId('tool-raw-error-toggle'));

    expect(screen.getByTestId('tool-raw-error-content').textContent).toBe(error);
    expect(container.textContent).not.toMatch(/Capability Hub|能力中心|Translate only that sentence|complete user-facing answer/);
  });
});
