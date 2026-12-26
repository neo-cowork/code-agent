// Schema-only file (P0-7 方案 A — single source of truth)
import type { ToolSchema } from '../../../protocol/tools';

export const mailSendSchema: ToolSchema = {
  name: 'mail_send',
  description: `Send a real email. Uses the macOS Mail app when that connector is available. If from is the directly connected mailbox address, or that mailbox is the only usable mail source, sends through it instead.

Required parameters:
- subject
- to

Optional parameters:
- from
- content
- cc
- bcc
- attachments
- inReplyTo
- references
- waitForReply

Use this only when the user explicitly wants to send an email now. If the user also explicitly asks to wait for or bring back a reply, set waitForReply to true and use the connected mailbox. Never retry a send whose delivery was not confirmed.`,
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    properties: {
      subject: {
        type: 'string',
        description: 'Email subject.',
      },
      to: {
        type: 'array',
        items: { type: 'string' },
        description: 'Primary recipient email addresses.',
      },
      cc: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional CC recipient email addresses.',
      },
      bcc: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional BCC recipient email addresses.',
      },
      content: {
        type: 'string',
        description: 'Email body content.',
      },
      attachments: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional attachment file paths.',
      },
      from: {
        type: 'string',
        description: 'Optional sender address. Use the directly connected mailbox address to send from it.',
      },
      waitForReply: {
        type: 'boolean',
        description: 'Send from the connected mailbox and bring the first matching reply back to this task, only when explicitly requested by the user.',
      },
      inReplyTo: {
        type: 'string',
        description: 'Optional Message-ID this reply answers.',
      },
      references: {
        type: 'array',
        items: { type: 'string' },
        description: 'Optional Message-IDs of the earlier messages in this exchange.',
      },
    },
    required: ['subject', 'to'],
  },
  category: 'mcp',
  permissionLevel: 'write',
  emission: {
    kind: 'external_effect',
    targetParameters: ['to', 'cc', 'bcc', 'subject', 'attachments'],
    compensationAction: 'send_correction_or_recall_message_when_supported',
  },
  readOnly: false,
  touchesWorkDirectory: false,
  allowInPlanMode: false,
  accesses: [
    { kind: 'write', expression: 'resource(mail)' },
    { kind: 'read', expression: 'workspaceFiles(args.attachments)' },
  ],
};
