// @vitest-environment jsdom
// ============================================================================
// activeAgentId per-session 收敛（三层一致性批③ S3）
// ----------------------------------------------------------------------------
// 此前 activeAgentId 是 localStorage 全局单值（'app:activeAgentId'），
// /agent 选择跨会话残留：会话 A 选 Explorer，会话 B 的每次发送都静默带上
// preferredAgentId=explorer。收敛为 per-session map（'app:activeAgentIdBySession'），
// 会话切换/创建/删除各自同步；legacy 全局 key 一次性丢弃（无法归属会话）。
// ============================================================================

import { describe, it, expect, beforeEach } from 'vitest';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useComposerStore, DRAFT_SCOPE_KEY, spaceScopeKey } from '../../../src/renderer/stores/composerStore';

const LEGACY_KEY = 'app:activeAgentId';
const SESSION_MAP_KEY = 'app:activeAgentIdBySession';

describe('appStore activeAgentId per-session', () => {
  beforeEach(() => {
    localStorage.clear();
    useComposerStore.setState({ activeScopeKey: DRAFT_SCOPE_KEY, slots: {} });
    useAppStore.setState({ activeAgentId: null, activeAgentSessionKey: null, activeAgentOwnerId: null });
  });

  it('setActiveAgentId 写入当前会话作用域，切换会话后不残留', () => {
    const s = useAppStore.getState();
    s.syncActiveAgentForSession('session-a');
    useAppStore.getState().setActiveAgentId('explore');
    expect(useAppStore.getState().activeAgentId).toBe('explore');

    useAppStore.getState().syncActiveAgentForSession('session-b');
    expect(useAppStore.getState().activeAgentId).toBeNull();

    useAppStore.getState().syncActiveAgentForSession('session-a');
    expect(useAppStore.getState().activeAgentId).toBe('explore');
  });

  it('per-session 选择持久化到 localStorage map', () => {
    useAppStore.getState().syncActiveAgentForSession('session-a');
    useAppStore.getState().setActiveAgentId('coder');

    const stored = JSON.parse(localStorage.getItem(SESSION_MAP_KEY) || '{}') as Record<string, string>;
    expect(stored['session-a']).toBe('coder');
  });

  it('宿主 expertThread 优先于 localStorage 并回写缓存', () => {
    localStorage.setItem(SESSION_MAP_KEY, JSON.stringify({ 'session-a': '旧专家' }));

    useAppStore.getState().syncActiveAgentForSession('session-a', {
      metadata: { expertThread: { roleId: '牧之', setAt: 42 } },
    });

    expect(useAppStore.getState().activeAgentId).toBe('牧之');
    expect(JSON.parse(localStorage.getItem(SESSION_MAP_KEY) || '{}')['session-a']).toBe('牧之');
  });

  it('keeps an explicit guest across sync and chat switches until the matching send is accepted', () => {
    const store = useAppStore.getState();
    const options = { metadata: { expertThread: { roleId: 'owner', setAt: 42 } } };
    store.syncActiveAgentForSession('session-a', options);
    store.setActiveAgentId('guest');
    store.syncActiveAgentForSession('session-a', options);
    expect(useAppStore.getState().activeAgentId).toBe('guest');
    expect(JSON.parse(localStorage.getItem(SESSION_MAP_KEY) || '{}')['session-a']).toBe('owner');

    store.syncActiveAgentForSession('session-b');
    store.syncActiveAgentForSession('session-a', options);
    expect(useAppStore.getState().activeAgentId).toBe('guest');

    store.consumeNextExpert('session-a', 'owner');
    expect(useAppStore.getState().activeAgentId).toBe('guest');
    store.consumeNextExpert('session-a', 'guest');
    expect(useAppStore.getState().activeAgentId).toBe('owner');
    store.syncActiveAgentForSession('session-a', options);
    expect(useAppStore.getState().activeAgentId).toBe('owner');
  });

  it('retains the owner and guest when the composer hydrates after session sync', () => {
    const app = useAppStore.getState();
    const options = { metadata: { expertThread: { roleId: 'owner', setAt: 42 } } };
    app.syncActiveAgentForSession('session-a', options);
    app.setActiveAgentId('guest');
    app.syncActiveAgentForSession('session-b');
    app.syncActiveAgentForSession('session-a', options);
    useComposerStore.getState().hydrateFromSession('session-a', null);
    expect(useAppStore.getState()).toMatchObject({ activeAgentOwnerId: 'owner', activeAgentId: 'guest' });
    app.consumeNextExpert('session-a', 'guest');
    expect(useAppStore.getState().activeAgentId).toBe('owner');
  });

  it.each([DRAFT_SCOPE_KEY, spaceScopeKey('project')])('drops the chat owner on entering %s', (scope) => {
    const app = useAppStore.getState();
    const composer = useComposerStore.getState();
    composer.hydrateFromSession('session-a', null);
    app.syncActiveAgentForSession('session-a', { metadata: { expertThread: { roleId: 'owner', setAt: 42 } } });
    composer.activateScope(scope);
    app.setActiveAgentId('draft-expert');
    expect(useAppStore.getState()).toMatchObject({
      activeAgentSessionKey: null, activeAgentOwnerId: null, activeAgentId: 'draft-expert',
    });
  });

  it('clears only the matching background guest on routing degradation', () => {
    const app = useAppStore.getState();
    const options = { metadata: { expertThread: { roleId: 'owner', setAt: 42 } } };
    app.syncActiveAgentForSession('session-a', options);
    app.setActiveAgentId('guest');
    app.syncActiveAgentForSession('session-b');
    app.setActiveAgentId('other');
    app.clearActiveAgentForSession('session-a', { onlyIfAgentId: 'previous' });
    app.syncActiveAgentForSession('session-a', options);
    expect(useAppStore.getState().activeAgentId).toBe('guest');
    app.syncActiveAgentForSession('session-b');
    app.clearActiveAgentForSession('session-a', { onlyIfAgentId: 'guest' });
    expect(useAppStore.getState().activeAgentId).toBe('other');
    expect(JSON.parse(localStorage.getItem(SESSION_MAP_KEY) || '{}')['session-a']).toBe('owner');
    app.syncActiveAgentForSession('session-a', options);
    expect(useAppStore.getState().activeAgentId).toBe('owner');
  });

  it('宿主没有 expertThread 时兼容读取 localStorage', () => {
    localStorage.setItem(SESSION_MAP_KEY, JSON.stringify({ 'session-a': '存量专家' }));

    useAppStore.getState().syncActiveAgentForSession('session-a', { metadata: { teamLead: { roleId: '主理人' } } });

    expect(useAppStore.getState().activeAgentId).toBe('存量专家');
  });

  it('清除选择（null）同时从 map 移除', () => {
    useAppStore.getState().syncActiveAgentForSession('session-a');
    useAppStore.getState().setActiveAgentId('coder');
    useAppStore.getState().setActiveAgentId(null);

    expect(useAppStore.getState().activeAgentId).toBeNull();
    const stored = JSON.parse(localStorage.getItem(SESSION_MAP_KEY) || '{}') as Record<string, string>;
    expect(stored['session-a']).toBeUndefined();
  });

  it('legacy 全局 key 在会话同步时被丢弃（跨会话残留 bug 根源）', () => {
    localStorage.setItem(LEGACY_KEY, 'explore');
    useAppStore.getState().syncActiveAgentForSession('session-a');

    expect(localStorage.getItem(LEGACY_KEY)).toBeNull();
    expect(useAppStore.getState().activeAgentId).toBeNull();
  });

  it('draft（无会话）期间的选择在会话创建时继承（inheritCurrent）', () => {
    useAppStore.getState().syncActiveAgentForSession(null);
    useAppStore.getState().setActiveAgentId('coder');
    expect(useAppStore.getState().activeAgentId).toBe('coder');

    useAppStore.getState().syncActiveAgentForSession('session-new', { inheritCurrent: true });
    expect(useAppStore.getState().activeAgentId).toBe('coder');
    const stored = JSON.parse(localStorage.getItem(SESSION_MAP_KEY) || '{}') as Record<string, string>;
    expect(stored['session-new']).toBe('coder');
  });

  it('会话删除时清理对应 map 条目', () => {
    useAppStore.getState().syncActiveAgentForSession('session-a');
    useAppStore.getState().setActiveAgentId('coder');
    useAppStore.getState().syncActiveAgentForSession('session-b');

    useAppStore.getState().clearActiveAgentForSession('session-a');
    const stored = JSON.parse(localStorage.getItem(SESSION_MAP_KEY) || '{}') as Record<string, string>;
    expect(stored['session-a']).toBeUndefined();

    useAppStore.getState().syncActiveAgentForSession('session-a');
    expect(useAppStore.getState().activeAgentId).toBeNull();
  });

  it('同步到 null 会话（清空当前会话）→ 选择归零', () => {
    useAppStore.getState().syncActiveAgentForSession('session-a');
    useAppStore.getState().setActiveAgentId('coder');

    useAppStore.getState().syncActiveAgentForSession(null);
    expect(useAppStore.getState().activeAgentId).toBeNull();
  });

  it('setActiveAgentForSession 按会话写入/回滚：已切到 session-b 时不污染 session-b', () => {
    useAppStore.getState().syncActiveAgentForSession('session-b');
    useAppStore.getState().setActiveAgentId('expert-b');
    useAppStore.getState().syncActiveAgentForSession('session-a');
    useAppStore.getState().setActiveAgentId('expert-new');
    useAppStore.getState().syncActiveAgentForSession('session-b');

    useAppStore.getState().setActiveAgentForSession('session-a', 'expert-old');
    expect(useAppStore.getState().activeAgentId).toBe('expert-b');
    let stored = JSON.parse(localStorage.getItem(SESSION_MAP_KEY) || '{}') as Record<string, string>;
    expect(stored['session-a']).toBe('expert-old');
    expect(stored['session-b']).toBe('expert-b');

    useAppStore.getState().setActiveAgentForSession('session-a', null);
    expect(useAppStore.getState().activeAgentId).toBe('expert-b');
    stored = JSON.parse(localStorage.getItem(SESSION_MAP_KEY) || '{}') as Record<string, string>;
    expect(stored['session-a']).toBeUndefined();
    expect(stored['session-b']).toBe('expert-b');
  });

  it('setActiveAgentForSession 当前仍在该会话时同步更新内存 activeAgentId 与 map', () => {
    useAppStore.getState().syncActiveAgentForSession('session-a');
    useAppStore.getState().setActiveAgentId('expert-new');

    useAppStore.getState().setActiveAgentForSession('session-a', 'expert-old');
    expect(useAppStore.getState().activeAgentId).toBe('expert-old');
    expect(JSON.parse(localStorage.getItem(SESSION_MAP_KEY) || '{}')['session-a']).toBe('expert-old');

    useAppStore.getState().setActiveAgentForSession('session-a', null);
    expect(useAppStore.getState().activeAgentId).toBeNull();
    expect(JSON.parse(localStorage.getItem(SESSION_MAP_KEY) || '{}')['session-a']).toBeUndefined();
  });

  it('setActiveAgentForSession(null, ...) 草稿态只在仍在草稿态时更新内存，切会话后不触碰真实会话与 map', () => {
    useAppStore.getState().syncActiveAgentForSession(null);
    useAppStore.getState().setActiveAgentId('expert-draft');

    useAppStore.getState().setActiveAgentForSession(null, 'expert-prev');
    expect(useAppStore.getState().activeAgentId).toBe('expert-prev');
    expect(localStorage.getItem(SESSION_MAP_KEY)).toBeNull();

    useAppStore.getState().syncActiveAgentForSession('session-b');
    useAppStore.getState().setActiveAgentId('expert-b');

    useAppStore.getState().setActiveAgentForSession(null, null);
    expect(useAppStore.getState().activeAgentId).toBe('expert-b');
    expect(JSON.parse(localStorage.getItem(SESSION_MAP_KEY) || '{}')).toEqual({ 'session-b': 'expert-b' });
  });
});
