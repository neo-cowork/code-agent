/** mail 去重/溯源键：account|mailbox|id（id 是 per-mailbox 数值，必须带上定位两元组）。 */
export function mailEventKey(account: string, mailbox: string, messageId: number): string {
  return `${account}|${mailbox}|${messageId}`;
}
