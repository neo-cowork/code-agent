// @vitest-environment jsdom
//
// 通义千问（dashscope 槽）密钥配置块（批 X3）：常驻在「语音模型」tab，配没配都展示。
// 三条行为断言从 voiceLiveSettingsSection.test.tsx 原样迁来（组件搬家，语义不变）。
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';
import { findSettingsJargon } from '../../../scripts/ci/check-settings-jargon.mjs';
import { VOICE_LIVE_SETTINGS_UPDATED_EVENT } from '../../../src/shared/contract/voice';
import { IPC_DOMAINS } from '../../../src/shared/ipc';

const invokeDomainMock = vi.hoisted(() => vi.fn());
const i18nState = vi.hoisted(() => ({ language: 'zh' as 'zh' | 'en' }));
const availability = vi.hoisted(() => ({
  enabled: true,
  configured: true,
  usage: { monthSeconds: 0, monthCalls: 0, monthFailedAttempts: 0 },
}));

vi.mock('../../../src/renderer/hooks/useI18n', () => ({
  useI18n: () => (i18nState.language === 'en' ? { t: en, language: 'en' } : { t: zh, language: 'zh' }),
}));
vi.mock('../../../src/renderer/services/ipcService', () => ({
  default: { invokeDomain: (...args: unknown[]) => invokeDomainMock(...args) },
}));
vi.mock('../../../src/renderer/components/features/voice/useVoiceLiveAvailability', () => ({
  useVoiceLiveAvailability: () => availability,
}));

import { VoiceApiKeyConfig } from '../../../src/renderer/components/features/settings/tabs/VoiceApiKeyConfig';

describe('VoiceApiKeyConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invokeDomainMock.mockResolvedValue(undefined);
    availability.configured = true;
    i18nState.language = 'zh';
  });
  afterEach(() => cleanup());

  it('未配 key：输入框恒展开，保存写 dashscope 槽并广播设置刷新事件', async () => {
    availability.configured = false;
    const events: string[] = [];
    const listener = (event: Event) => events.push(event.type);
    window.addEventListener(VOICE_LIVE_SETTINGS_UPDATED_EVENT, listener);
    render(<VoiceApiKeyConfig />);

    const input = await screen.findByTestId('voice-live-key-input');
    // 空输入下保存按钮不可点（没什么可保存，也还没 key 可清）
    expect((screen.getByTestId('voice-live-key-save') as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(input, { target: { value: 'sk-dashscope-1234567890' } });
    fireEvent.click(screen.getByTestId('voice-live-key-save'));
    await waitFor(() => {
      expect(invokeDomainMock).toHaveBeenCalledWith(
        IPC_DOMAINS.SETTINGS,
        'setServiceApiKey',
        { service: 'dashscope', apiKey: 'sk-dashscope-1234567890' },
      );
    });
    expect(events).toContain(VOICE_LIVE_SETTINGS_UPDATED_EVENT);
    window.removeEventListener(VOICE_LIVE_SETTINGS_UPDATED_EVENT, listener);
  });

  it('已配 key：显示已配置 + 更换；换 key 后收起成打码值', async () => {
    render(<VoiceApiKeyConfig />);

    // 已配默认收起：不渲染输入框，显示「已配置」+ 更换
    await waitFor(() => expect(screen.getByTestId('voice-live-key-masked')).toBeTruthy());
    expect(screen.queryByTestId('voice-live-key-input')).toBeNull();

    fireEvent.click(screen.getByTestId('voice-live-key-change'));
    const input = await screen.findByTestId('voice-live-key-input');
    fireEvent.change(input, { target: { value: 'sk-newkey-987654321' } });
    fireEvent.click(screen.getByTestId('voice-live-key-save'));
    await waitFor(() => {
      expect(invokeDomainMock).toHaveBeenCalledWith(
        IPC_DOMAINS.SETTINGS,
        'setServiceApiKey',
        { service: 'dashscope', apiKey: 'sk-newkey-987654321' },
      );
    });
    // 保存成功后就地收起成打码值，不整页 reload
    await waitFor(() => expect(screen.getByTestId('voice-live-key-masked').textContent).toBe('sk-newke...'));
    expect(screen.queryByTestId('voice-live-key-input')).toBeNull();
  });

  it.each(['short', 'example-long-value'])('自定义服务保存后只显示配置状态 (%s)', async (draft) => {
    render(<VoiceApiKeyConfig configured provider={{ displayName: 'Team Voice', service: 'custom-realtime:custom-team' }} />);
    fireEvent.click(screen.getByTestId('voice-live-key-change'));
    fireEvent.change(screen.getByTestId('voice-live-key-input'), { target: { value: draft } });
    fireEvent.click(screen.getByTestId('voice-live-key-save'));
    expect((await screen.findByTestId('voice-live-key-masked')).textContent).toBe('已配置');
    expect(screen.getByTestId('voice-api-key-config').textContent).not.toContain(draft.slice(0, 8));
  });

  it('空串保存 = 清除：先过确认弹窗，确认后写空串清除', async () => {
    render(<VoiceApiKeyConfig />);

    fireEvent.click(await screen.findByTestId('voice-live-key-change'));
    // 已配状态下空输入点保存 = 请求清除
    fireEvent.click(screen.getByTestId('voice-live-key-save'));
    expect(await screen.findByText('清除通义千问密钥？')).toBeTruthy();
    expect(screen.getByText(/清除在语音模型页面保存的通义千问密钥.*「通用模型」里已配置通义千问密钥.*继续使用那把密钥/)).toBeTruthy();
    expect(invokeDomainMock).not.toHaveBeenCalledWith(
      IPC_DOMAINS.SETTINGS, 'setServiceApiKey', expect.anything(),
    );

    fireEvent.click(screen.getByText(zh.voice.settings.apiKeyClearConfirm));
    await waitFor(() => {
      expect(invokeDomainMock).toHaveBeenCalledWith(
        IPC_DOMAINS.SETTINGS,
        'setServiceApiKey',
        { service: 'dashscope', apiKey: '' },
      );
    });
  });

  it('传入 provider 时：标题与 service 槽都跟随该 Provider', async () => {
    render(<VoiceApiKeyConfig provider={{ displayName: 'OpenAI Realtime', service: 'openai' }} />);

    expect(await screen.findByText('OpenAI Realtime 密钥')).toBeTruthy();
    fireEvent.click(screen.getByTestId('voice-live-key-change'));
    const input = await screen.findByTestId('voice-live-key-input');
    fireEvent.change(input, { target: { value: 'sk-openai-123' } });
    fireEvent.click(screen.getByTestId('voice-live-key-save'));
    await waitFor(() => {
      expect(invokeDomainMock).toHaveBeenCalledWith(
        IPC_DOMAINS.SETTINGS,
        'setServiceApiKey',
        { service: 'openai', apiKey: 'sk-openai-123' },
      );
    });
  });

  it('通义千问 profile：说明保持「实时语音/图片/口述共用」，并讲清按量从通义千问账户扣费', async () => {
    render(<VoiceApiKeyConfig />);
    const description = await screen.findByTestId('voice-api-key-description');
    expect(description.textContent).toBe(zh.voice.settings.apiKeyDescription);
    expect(description.textContent).toContain('图片生成');
    expect(description.textContent).toContain('通义千问密钥');
    expect(description.textContent).toContain('这里没填时会沿用「通用模型」里通义千问的密钥');
    expect(description.textContent).toMatch(/按实际用量从你的通义千问（阿里云百炼）账户扣费/);
    expect(description.textContent).toContain('免费额度');
  });

  it('OpenAI profile：说明与通用模型共用 OpenAI 密钥，不复用 DashScope 共用文案', async () => {
    render(
      <VoiceApiKeyConfig
        provider={{ displayName: 'OpenAI Realtime', service: 'openai', profile: 'openai' }}
      />,
    );
    const description = await screen.findByTestId('voice-api-key-description');
    expect(description.textContent).toBe(zh.voice.settings.apiKeyDescriptionOpenAI);
    expect(description.textContent).not.toContain('图片生成');
    expect(description.textContent).not.toContain('口述转写');
    expect(description.textContent).toContain('OpenAI Realtime');
    expect(description.textContent).toContain('安全保存这把密钥');
    expect(description.textContent).not.toMatch(/secure-storage|密钥槽/i);
    expect(description.textContent).toContain('按实际用量从你的 OpenAI 账户扣费');
    expect(description.textContent).toContain('和「通用模型」里的 OpenAI 共用同一把密钥');
    expect(description.textContent).not.toContain('通义千问');
    expect(description.textContent).not.toContain('免费额度');
  });

  it('自定义 profile：各服务单独保存密钥，保存后无法查看', async () => {
    render(
      <VoiceApiKeyConfig
        provider={{
          displayName: 'Acme Realtime',
          service: 'custom-realtime:custom-acme',
          profile: 'custom',
        }}
      />,
    );
    const description = await screen.findByTestId('voice-api-key-description');
    expect(description.textContent).toBe(zh.voice.settings.apiKeyDescriptionCustom);
    expect(description.textContent).toContain('每个模型服务单独安全保存密钥');
    expect(description.textContent).toContain('只能看到是否已配置，无法查看密钥内容');
    expect(description.textContent).toContain('只用于当前模型服务的实时语音');
    expect(description.textContent).not.toMatch(/providerId|回传|原值|隔离/);
    expect(description.textContent).not.toContain('图片生成');
    expect(description.textContent).toContain('按实际用量');
    expect(description.textContent).not.toContain('通义千问');
  });

  it('未显式传 profile 时由 service 推导：openai 不落到 DashScope 共用说明', async () => {
    render(<VoiceApiKeyConfig provider={{ displayName: 'OpenAI Realtime', service: 'openai' }} />);
    const description = await screen.findByTestId('voice-api-key-description');
    expect(description.textContent).toBe(zh.voice.settings.apiKeyDescriptionOpenAI);
    expect(description.textContent).not.toBe(zh.voice.settings.apiKeyDescription);
  });

  it('configured prop 为 true 时收起，覆盖全局 hook 的 false', async () => {
    availability.configured = false;
    render(<VoiceApiKeyConfig provider={{ displayName: 'OpenAI', service: 'openai' }} configured />);
    await waitFor(() => expect(screen.getByTestId('voice-live-key-masked')).toBeTruthy());
    expect(screen.queryByTestId('voice-live-key-input')).toBeNull();
  });

  it('configured prop 为 false 时展开，覆盖全局 hook 的 true', async () => {
    availability.configured = true;
    render(<VoiceApiKeyConfig provider={{ displayName: 'OpenAI', service: 'openai' }} configured={false} />);
    expect(await screen.findByTestId('voice-live-key-input')).toBeTruthy();
  });

  it('保存 Key 成功后调用 onKeyChanged', async () => {
    const onKeyChanged = vi.fn();
    render(<VoiceApiKeyConfig provider={{ displayName: 'OpenAI', service: 'openai' }} configured={false} onKeyChanged={onKeyChanged} />);
    const input = await screen.findByTestId('voice-live-key-input');
    fireEvent.change(input, { target: { value: 'sk-openai' } });
    fireEvent.click(screen.getByTestId('voice-live-key-save'));
    await waitFor(() => expect(onKeyChanged).toHaveBeenCalledTimes(1));
  });

  it('清除 Key 成功后调用 onKeyChanged', async () => {
    const onKeyChanged = vi.fn();
    render(<VoiceApiKeyConfig provider={{ displayName: 'OpenAI', service: 'openai' }} configured onKeyChanged={onKeyChanged} />);
    fireEvent.click(await screen.findByTestId('voice-live-key-change'));
    fireEvent.click(screen.getByTestId('voice-live-key-save'));
    fireEvent.click(await screen.findByText(zh.voice.settings.apiKeyClearConfirm));
    await waitFor(() => expect(onKeyChanged).toHaveBeenCalledTimes(1));
  });

  it('zh 未配 / 已配 / 清除确认：标题、占位、弹窗都叫通义千问密钥，没有 DashScope / Provider / API Key', async () => {
    availability.configured = false;
    const { container, unmount } = render(<VoiceApiKeyConfig />);
    expect(await screen.findByText('通义千问密钥')).toBeTruthy();
    expect(screen.getByTestId('voice-live-key-input').getAttribute('placeholder')).toBe('输入通义千问密钥');
    expectNoVoiceJargon(container);
    unmount();

    availability.configured = true;
    const configured = render(<VoiceApiKeyConfig />);
    fireEvent.click(await screen.findByTestId('voice-live-key-change'));
    fireEvent.click(screen.getByTestId('voice-live-key-save'));
    const dialog = (await screen.findByText('清除通义千问密钥？')).closest('[role="dialog"], [role="alertdialog"]') as HTMLElement;
    expectNoVoiceJargon(configured.container);
    expectNoVoiceJargon(dialog ?? document.body);
  });

  it('zh OpenAI Realtime / 自定义名：拉丁服务名与汉字之间留空格，清除弹窗按 profile 讲清影响范围', async () => {
    const { unmount } = render(
      <VoiceApiKeyConfig provider={{ displayName: 'OpenAI Realtime', service: 'openai', profile: 'openai' }} configured />,
    );
    fireEvent.click(await screen.findByTestId('voice-live-key-change'));
    expect(screen.getByTestId('voice-live-key-input').getAttribute('placeholder')).toBe('输入 OpenAI Realtime 密钥');
    fireEvent.click(screen.getByTestId('voice-live-key-save'));
    expect(await screen.findByText('清除 OpenAI Realtime 密钥？')).toBeTruthy();
    // openai 槽与「通用模型」里的 OpenAI 共用：清除会一起影响，但不宣称图片/口述也会停
    expect(screen.getByText('清除后 OpenAI Realtime 实时语音和「通用模型」里的 OpenAI 都会不可用，直到重新配置。')).toBeTruthy();
    expect(screen.queryByText(zh.voice.settings.apiKeyClearMessage)).toBeNull();
    unmount();

    render(
      <VoiceApiKeyConfig provider={{ displayName: '我的语音', service: 'custom-realtime:custom-mine', profile: 'custom' }} configured={false} />,
    );
    expect(await screen.findByText('我的语音密钥')).toBeTruthy();
    expect(screen.getByTestId('voice-live-key-input').getAttribute('placeholder')).toBe('输入我的语音密钥');
    cleanup();

    render(
      <VoiceApiKeyConfig provider={{ displayName: 'Acme Realtime', service: 'custom-realtime:custom-acme', profile: 'custom' }} configured />,
    );
    fireEvent.click(await screen.findByTestId('voice-live-key-change'));
    fireEvent.click(screen.getByTestId('voice-live-key-save'));
    expect(await screen.findByText('清除后用 Acme Realtime 的实时语音会不可用，直到重新配置。')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/图片生成|通用模型/);
  });

  it('en：默认服务叫 Qwen，保留 API Key 术语，说明讲清按量计费', async () => {
    i18nState.language = 'en';
    availability.configured = true;
    const { container } = render(<VoiceApiKeyConfig />);
    expect(await screen.findByText('Qwen API Key')).toBeTruthy();
    const description = screen.getByTestId('voice-api-key-description').textContent ?? '';
    expect(description).toBe(en.voice.settings.apiKeyDescription);
    expect(description).toMatch(/billed pay-per-use to your Qwen \(Alibaba Cloud Model Studio\) account; any free quota is used first/);
    fireEvent.click(screen.getByTestId('voice-live-key-change'));
    expect(screen.getByTestId('voice-live-key-input').getAttribute('placeholder')).toBe('Enter Qwen API Key');
    fireEvent.click(screen.getByTestId('voice-live-key-save'));
    expect(await screen.findByText('Clear the Qwen API Key?')).toBeTruthy();
    expect(screen.getByText(/clears the Qwen API Key saved on the Voice models page.*If Qwen has an API Key under General model.*will use that key/)).toBeTruthy();
    expect(container.textContent).not.toMatch(/DashScope/i);
    expect(document.body.textContent).not.toMatch(/DashScope/i);
  });

  it('en OpenAI / custom：说明各讲各的计费，不带 Qwen 的共用说法', async () => {
    i18nState.language = 'en';
    const { unmount } = render(<VoiceApiKeyConfig provider={{ displayName: 'OpenAI Realtime', service: 'openai', profile: 'openai' }} />);
    const openai = (await screen.findByTestId('voice-api-key-description')).textContent ?? '';
    expect(openai).toContain('OpenAI Realtime');
    expect(openai).toContain('stores your key securely');
    expect(openai).not.toMatch(/secure-storage|key slot/i);
    expect(openai).toContain('billed pay-per-use to your OpenAI account');
    expect(openai).toContain('the same key as OpenAI under General model');
    expect(openai).not.toMatch(/Qwen|image generation|dictation|free quota/);
    expect(screen.getByText('OpenAI Realtime API Key')).toBeTruthy();
    unmount();

    render(<VoiceApiKeyConfig provider={{ displayName: 'Acme Realtime', service: 'custom-realtime:custom-acme', profile: 'custom' }} configured={false} />);
    const custom = (await screen.findByTestId('voice-api-key-description')).textContent ?? '';
    expect(custom).toContain('securely saves each provider’s key separately');
    expect(custom).toContain('you can’t view the key itself');
    expect(custom).toContain('only for live voice with this provider');
    expect(custom).not.toMatch(/providerId|never returns|original value|isolated/i);
    expect(custom).toContain('billed pay-per-use');
    expect(custom).not.toMatch(/Qwen|image generation|dictation/);
    expect(screen.getByTestId('voice-live-key-input').getAttribute('placeholder')).toBe('Enter Acme Realtime API Key');
  });
});

function expectNoVoiceJargon(root: HTMLElement) {
  const text = [root.textContent ?? '', ...Array.from(root.querySelectorAll('[title], [placeholder], [aria-label]'))
    .flatMap((el) => ['title', 'placeholder', 'aria-label'].map((attr) => el.getAttribute(attr) ?? ''))].join('\n');
  expect(text).not.toMatch(/DashScope/i);
  expect(findSettingsJargon(text).filter((hit) => hit.mode === 'enforce')).toEqual([]);
}
