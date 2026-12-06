// Schema-only file (P0-7 方案 A — single source of truth)
// Imported by both mail.ts (handler) and modules/index.ts (registry).
import type { ToolSchema } from '../../../protocol/tools';
import { CONNECTION_STATE_HONESTY } from './connectionStateHonesty';

export const mailSchema: ToolSchema = {
  name: 'mail',
  description: `Read mail. Uses the macOS Mail app when that connector is available, and also lists a mailbox connected directly (IMAP) as another account.

Supported actions:
- get_status
- list_accounts
- list_mailboxes
- list_messages
- read_message

For list_messages and read_message, pass account. When account is the direct mailbox address, messages come from that inbox. Optional uid_validity and since_uid return only newer messages; if UIDVALIDITY changed, the result says so and lists the newest messages again.

${CONNECTION_STATE_HONESTY}`,
  outputSchema: { type: 'string' },
  inputSchema: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['get_status', 'list_accounts', 'list_mailboxes', 'list_messages', 'read_message'],
        description: 'Mail action to perform.',
      },
      account: {
        type: 'string',
        description: 'Optional account name, used by list_mailboxes/list_messages/read_message.',
      },
      mailbox: {
        type: 'string',
        description: 'Mailbox name, required for list_messages/read_message.',
      },
      query: {
        type: 'string',
        description: 'Optional subject/sender filter for list_messages.',
      },
      limit: {
        type: 'number',
        description: 'Maximum number of messages to return. Default: 10.',
      },
      scan_limit: {
        type: 'number',
        description: 'Maximum number of messages to scan before applying query filter. Optional.',
      },
      message_id: {
        type: 'number',
        description: 'Message id for read_message. For the direct mailbox this is the IMAP UID.',
      },
      uid_validity: {
        type: 'number',
        description: 'Optional UIDVALIDITY from an earlier list of the direct mailbox.',
      },
      since_uid: {
        type: 'number',
        description: 'Optional. With uid_validity, list only direct-mailbox UIDs greater than this.',
      },
    },
    required: ['action'],
  },
  category: 'mcp',
  permissionLevel: 'read',
  readOnly: true,
  // Any internet sender controls subject/sender-name/body of list_messages and
  // read_message rows — anonymous-outsider text, same reach class as web_fetch.
  readsUntrustedContent: 'block',
  allowInPlanMode: true,
};
