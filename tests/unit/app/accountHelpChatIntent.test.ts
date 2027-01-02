import { describe, expect, it } from 'vitest';
import { getSessionCommandCenterTurnRulesForPrompt } from '../../../src/host/app/sessionCommandCenterBrain';
import { authModalEn, authModalZh } from '../../../src/renderer/i18n/authModal';
import { sidebarEn, sidebarZh } from '../../../src/renderer/i18n/sidebar';

function accountRules(prompt: string) {
  return getSessionCommandCenterTurnRulesForPrompt(prompt).filter(rule => rule.includes('Neo account help'));
}

describe('Neo account help turn rule', () => {
  it.each([
    '我忘记 Neo 的登录密码了，怎么找回？',
    'I forgot my Neo sign-in password. How do I recover it?',
    '我登录不上 Neo 了，密码忘了',
    '登录密码忘了，在哪里重置？',
    '我登不进 Neo，忘记密码了',
    '密码忘了，怎么才能找回？',
    'I forgot my password. How do I recover it?',
    'I forgot my Neo password and never got the code',
    'I lost my login password. Where can I reset it?',
    "I forgot my Neo password and didn't receive a verification code.",
    '怎么登录 Neo？',
    'How do I sign in to Neo?',
    '忘记密码了怎么办？',
    'How can I reset my password?',
  ])('gives on-screen steps for %s', prompt => {
    const rules = accountRules(prompt);
    expect(rules).toHaveLength(1);
    const [rule] = rules;
    expect(rule).toContain("answer directly in the user's language");
    expect(rule).toContain('Use no file tools and do not mention source files or components');
    expect(rule).toContain('if already signed in, first choose Sign out');
    expect(rule).toContain('Do not apply these steps to another service');
    expect(rule).toContain('Answer explicit code questions normally');
    for (const { sidebar } of [sidebarZh, sidebarEn]) {
      expect(rule).toContain(sidebar.signIn);
      expect(rule).toContain(sidebar.menuSignOut);
    }
    for (const { authModal } of [authModalZh, authModalEn]) {
      expect(rule).toContain(authModal.forgotPassword);
      expect(rule).toContain(authModal.email);
      expect(rule).toContain(authModal.sendResetLink);
      expect(rule).toContain(authModal.verificationCode);
      expect(rule).toContain(authModal.resetPasswordSubmit);
    }
  });

  it.each([
    'Neo 登录弹窗的源码在哪个文件？告诉我文件路径。',
    "Which source file contains Neo's sign-in dialog? Give me the file path.",
    '写一个 TypeScript 代码块，从 src/renderer/components/AuthModal.tsx 导入 AuthModal，只要代码。',
    'Write a TypeScript code block that imports AuthModal from src/renderer/components/AuthModal.tsx. Code only.',
    '总结 src/login/reset-notes.md，并写出这个文件的路径。',
    "Summarize src/login/reset-notes.md and include the file's path.",
    '帮我做一个 Neo 登录页面',
    'Build a Neo sign-in page.',
    'Where is the code for Neo sign-in?',
    'Show the code that sends a verification code for Neo sign-in.',
    'Show me the code that resets my Neo password.',
    'I forgot my password. How do I recover it on GitHub?',
    '我登录不上 Gmail 了，密码忘了',
    '给 Neo 写一个找回密码页面',
    'Build a Neo password recovery page.',
    '我忘了 Gmail 密码，怎么找回？',
    'I forgot my Gmail password. How do I recover it?',
    'Neo, how do I reset my password for GitHub?',
  ])('leaves other requests alone for %s', prompt => {
    expect(accountRules(prompt)).toEqual([]);
  });
});
