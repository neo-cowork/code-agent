import fs from 'node:fs';
import nodemailer from 'nodemailer';
import addressparser from 'nodemailer/lib/addressparser';
import { createLogger } from '../../services/infra/logger';
import {
  MAILBOX_SMTP_TLS_PORT,
  MAILBOX_TIMEOUTS,
} from '../../../shared/constants';
import { classifyMailboxError } from './errors';
import { normalizeInReplyTo, normalizeReferences } from './messageHeaders';

const logger = createLogger('Mailbox');

interface MailboxSendRequest {
  address: string;
  smtpHost: string;
  smtpPort: number;
  authCode: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  content: string;
  attachments: string[];
  inReplyTo?: string;
  references?: string[];
}

interface MailboxSendResult {
  subject: string;
  to: string[];
  cc: string[];
  bcc: string[];
  attachments: string[];
  sent: boolean;
  messageId: string;
  acceptedPrimaryRecipients: string[];
}

export async function sendMailboxMessage(request: MailboxSendRequest): Promise<MailboxSendResult> {
  const transport = nodemailer.createTransport({
    host: request.smtpHost,
    port: request.smtpPort,
    secure: request.smtpPort === MAILBOX_SMTP_TLS_PORT,
    auth: { user: request.address, pass: request.authCode },
    connectionTimeout: MAILBOX_TIMEOUTS.connectionMs,
    greetingTimeout: MAILBOX_TIMEOUTS.greetingMs,
    socketTimeout: MAILBOX_TIMEOUTS.socketMs,
  });
  const attachments = request.attachments.filter((filePath) => fs.existsSync(filePath));
  const inReplyTo = normalizeInReplyTo(request.inReplyTo);
  const references = normalizeReferences(request.references);
  try {
    const info = await transport.sendMail({
      from: request.address,
      to: request.to,
      cc: request.cc.length > 0 ? request.cc : undefined,
      bcc: request.bcc.length > 0 ? request.bcc : undefined,
      subject: request.subject,
      text: request.content,
      attachments: attachments.map((filePath) => ({ path: filePath })),
      ...(inReplyTo ? { inReplyTo } : {}),
      ...(references.length > 0 ? { references } : {}),
    });
    const accepted = new Set(info.accepted.map((address) => String(address).toLowerCase()));
    const acceptedPrimaryRecipients = [...new Set(request.to
      .flatMap((address) => addressparser(address, { flatten: true }))
      .map(({ address }) => address.toLowerCase())
      .filter((address) => accepted.has(address)))];
    const messageId = info.messageId || '';
    logger.info(`mailbox smtp sent messageId=${messageId}`);
    return {
      subject: request.subject,
      to: request.to,
      cc: request.cc,
      bcc: request.bcc,
      attachments,
      sent: true,
      messageId,
      acceptedPrimaryRecipients,
    };
  } catch (error) {
    throw classifyMailboxError(error, request.authCode);
  } finally {
    transport.close();
  }
}
