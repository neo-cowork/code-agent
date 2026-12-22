import type { MessageMetadata } from '@shared/contract';
import { mailboxWaitReplyCopy } from '@shared/i18n/mailboxWaitReply';
import { useI18n } from '../../../hooks/useI18n';
import { Badge } from '../../primitives/Badge';

export function MailboxWaitReceipt({ receipt }: { receipt: NonNullable<MessageMetadata['mailboxWait']> }) {
  const { language } = useI18n();
  const copy = mailboxWaitReplyCopy[language === 'en' ? 'en' : 'zh'];
  if (receipt.kind !== 'reply') {
    return <p role="status" data-testid={`mailbox-${receipt.kind}`}><Badge className="border-border text-muted-foreground">{copy[receipt.kind]}</Badge></p>;
  }
  return (
    <section data-testid="mailbox-wait-reply" className="space-y-2 rounded-lg border border-border p-3 text-sm">
      <p className="break-words font-medium">{copy.replyFrom} {receipt.sender}</p>
      <p className="whitespace-pre-wrap break-words">{receipt.text || copy.noText}</p>
    </section>
  );
}
