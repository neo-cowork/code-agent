// mail_draft 收件人判据只此一份：toolExecutor 在弹审批卡之前用它拦（用户不会先点「允许」再看到失败），
// mailDraft 工具体内再判一次（不经审批直接调用时结论一致）。没有收件人、或填了占位串 / 保留域名时，
// 不编地址、不改存成文本文件，让模型去问用户要邮箱。

// RFC 2606 保留名：文档与测试专用，永远不是真实收件人。
const RESERVED_TOP_LEVEL = new Set(['example', 'invalid', 'test', 'localhost']);
const RESERVED_DOMAINS = new Set(['example.com', 'example.net', 'example.org']);
// WHATWG「valid e-mail address」，另要求域名至少两段（a@localhost、a@intranet 这类单段名不算）。
const EMAIL_ADDRESS = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)$/i;

/** 与原生连接器同一种归一：数组取非空字符串，字符串按 , ; 换行拆开。 */
function recipientList(value: unknown): string[] {
  const items: unknown[] = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[,\n;]/) : [];
  return items.flatMap((item) => (typeof item === 'string' && item.trim() ? [item.trim()] : []));
}

/** 这封邮件会用到的收件人，按栏分开、原样保留；不是邮件工具返回 undefined。 */
export function mailRecipients(toolName: string, args: Record<string, unknown>): { to: string[]; cc: string[]; bcc: string[] } | undefined {
  if (toolName !== 'mail_send' && toolName !== 'mail_draft') return undefined;
  return { to: recipientList(args.to), cc: recipientList(args.cc), bcc: recipientList(args.bcc) };
}

/** 「a@b.co」或「Name <a@b.co>」。 */
function isRealAddress(entry: string): boolean {
  const address = /<([^<>]*)>$/.exec(entry)?.[1]?.trim() ?? entry;
  const domain = EMAIL_ADDRESS.exec(address)?.[1]?.toLowerCase();
  if (!domain) return false;
  const labels = domain.split('.');
  return !RESERVED_TOP_LEVEL.has(labels[labels.length - 1]) && !RESERVED_DOMAINS.has(labels.slice(-2).join('.'));
}

/** 收件人可用时返回 null；否则返回给模型的下一步说明（英文，界面不显示，按 MAIL_RECIPIENT_REQUIRED 码翻译）。 */
export function mailDraftRecipientError(
  args: Record<string, unknown>,
  toolName: 'mail_draft' | 'mail_send' = 'mail_draft',
): string | null {
  const to = recipientList(args.to);
  const invalid = [...to, ...recipientList(args.cc), ...recipientList(args.bcc)].filter((entry) => !isRealAddress(entry));
  if (to.length > 0 && invalid.length === 0) return null;
  const problem = to.length === 0
    ? '"to" has no recipient email address'
    : `these recipients are not real email addresses: ${invalid.map((entry) => JSON.stringify(entry)).join(', ')}`;
  if (toolName === 'mail_send') {
    return `mail_send did not run: ${problem}. Sending mail needs at least one real recipient address. `
      + 'Do not invent an address or use a placeholder. Ask the user in chat for the recipient\'s email address, '
      + 'then call mail_send again with it.';
  }
  return `mail_draft did not run: ${problem}. A draft needs at least one real recipient address. `
    + 'Do not invent an address or use a placeholder. Ask the user in chat for the recipient\'s email address, '
    + 'then call mail_draft again with it. Do not save the draft to a text file instead.';
}
