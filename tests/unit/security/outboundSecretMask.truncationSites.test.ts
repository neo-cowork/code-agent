import { describe, expect, it, vi } from 'vitest';
import { applyOutboundSecretMask } from '../../../src/host/security/outboundSecretMask';

vi.mock('../../../src/host/services/core/configService', () => ({
  getConfigService: () => ({ getSettings: () => ({ privacy: { outboundSecretMask: true } }) }),
}));

// These rows model the text immediately before and after each production cut.
const sites = [
  { name: 'SessionManager.generateSmartTitle', before: 'Title input:\n', marker: '...', after: '' },
  { name: 'sessionWorkDirectory', before: 'Title input:\n', marker: '', after: '' },
  { name: 'promptSuggestions', before: '助手: ', marker: '', after: '\n\n后续建议：' },
  { name: 'conversationJudge', before: '助手最后回复：', marker: '...', after: '' },
  { name: 'conversationReview', before: '助手最后回复：', marker: '', after: '' },
  { name: 'roleWriteBack', before: '最终输出：', marker: '...', after: '' },
  { name: 'cronEventTrigger', before: '<event>\n', marker: '…[truncated]', after: '\n</event>' },
];

describe.each(sites)('$name', ({ before, marker, after }) => {
  function mask(cut: string): string {
    const prompt = before + cut + marker + after;
    const session = applyOutboundSecretMask([{ role: 'user', content: prompt }]);
    return session!.messages[0].content as string;
  }

  it('masks Bearer at every offset with four or more token characters', () => {
    // Every four-character window contains a non-hex character so it cannot collide with a placeholder digest.
    const token = 'eyJFAKE01HEADER.FAKE02PAYLOAD.FAKE03TEST';
    for (let offset = 1; offset <= token.length; offset++) {
      const sent = mask('Bearer ' + token.slice(0, offset));
      if (offset >= 3) expect(sent, `offset ${offset}`).toMatch(/\{\{SECRET_(?:BEARER_TOKEN|JWT_TOKEN)_[0-9a-f]{8}\}\}/);
      for (let start = 0; start + 4 <= offset; start++) {
        expect(sent, `offset ${offset}`).not.toContain(token.slice(start, start + 4));
      }
    }
  });

  it('masks the card at every offset with at least twelve digits', () => {
    const card = '4111 1111 1111 1111';
    for (let offset = '4111 1111 1111'.length; offset <= card.length; offset++) {
      const sent = mask(card.slice(0, offset));
      expect(sent, `offset ${offset}`).toMatch(/\{\{SECRET_CARD_NUMBER_[0-9a-f]{8}\}\}/);
      expect(sent, `offset ${offset}`).not.toMatch(/\d(?:[ -]?\d){11}/);
    }
  });

  it('masks the email at every offset from the end of local@ onward', () => {
    const email = 'alice.chen@corp-mail.cn';
    for (let offset = email.indexOf('@') + 1; offset <= email.length; offset++) {
      const sent = mask(email.slice(0, offset));
      expect(sent, `offset ${offset}`).toMatch(/\{\{SECRET_EMAIL_[0-9a-f]{8}\}\}/);
      expect(sent, `offset ${offset}`).not.toContain('alice.chen');
    }
  });
});
