import { describe, expect, it } from 'vitest';
import {
  buildBrowserAnnotationCapture,
  buildBrowserAnnotationMessageText,
  buildBrowserAnnotationPinListText,
  buildBrowserAreaAnnotationMessageText,
  buildBrowserElementAnnotationMessageText,
  buildBrowserStructuredAnnotationCapture,
  buildBrowserStyleDiffText,
} from '../../../src/renderer/utils/browserAnnotation';

describe('browserAnnotation 附件构造（N3）', () => {
  const pins = [
    { id: 'p1', xPercent: 20, yPercent: 30, comment: '这是什么', index: 1 },
    { id: 'p2', xPercent: 60, yPercent: 55, comment: '改这里', index: 2 },
  ];

  it('把多个 pin 评论排成 pinN 列表文本', () => {
    expect(buildBrowserAnnotationPinListText(pins)).toBe(
      'pin1: 这是什么\npin2: 改这里',
    );
  });

  it('消息正文含页面信息 + pin 列表', () => {
    const text = buildBrowserAnnotationMessageText({
      pins,
      pageUrl: 'https://example.com/page',
      pageTitle: 'Example Domain',
    });
    expect(text).toContain('浏览器批注');
    expect(text).toContain('Example Domain');
    expect(text).toContain('https://example.com/page');
    expect(text).toContain('pin1: 这是什么');
    expect(text).toContain('pin2: 改这里');
  });

  it('构造 AppshotCapture：带截图 dataURL + pin 文本，复用 appshot 附件类型', () => {
    const capture = buildBrowserAnnotationCapture({
      pins,
      screenshotDataUrl: 'data:image/png;base64,abc',
      pageUrl: 'https://example.com/',
      pageTitle: 'Example',
      requestId: 'ann-1',
      capturedAtMs: 1_700_000_000_000,
    });
    expect(capture.requestId).toBe('ann-1');
    expect(capture.screenshotDataUrl).toBe('data:image/png;base64,abc');
    expect(capture.appName).toBe('example.com');
    expect(capture.windowTitle).toBe('Example');
    expect(capture.axText).toContain('pin1: 这是什么');
    expect(capture.axText).toContain('pin2: 改这里');
    expect(capture.textSource).toBe('ax');
    expect(capture.textReady).toBe(true);
  });

  it('构造 Pick Element + React Fiber + Style Adjuster diff 消息与附件', () => {
    const element = {
      tagName: 'button',
      selector: '[data-testid="cta-btn"]',
      accessibleName: 'Start now',
      role: 'button',
      textSnippet: 'Start now',
      rect: { x: 40, y: 80, width: 140, height: 40 },
      computedStyles: {
        color: 'rgb(255, 255, 255)',
        backgroundColor: 'rgb(14, 165, 233)',
        fontFamily: 'Inter',
        fontSize: '14px',
        fontWeight: '600',
        lineHeight: '20px',
        padding: '8px 16px',
        margin: '0px',
        borderRadius: '8px',
      },
      reactComponentName: 'HeroCtaButton',
      reactComponentStack: ['HeroCtaButton', 'HeroSection'],
      isLocalhost: true,
    };
    const styleDiffs = [
      { selector: '[data-testid="cta-btn"]', property: 'backgroundColor' as const, before: 'rgb(14, 165, 233)', after: '#10b981' },
      { selector: '[data-testid="cta-btn"]', property: 'textContent' as const, before: 'Start now', after: 'Get started' },
    ];
    expect(buildBrowserStyleDiffText(styleDiffs, 'en')).toContain('backgroundColor: "rgb(14, 165, 233)" -> "#10b981"');

    const msg = buildBrowserElementAnnotationMessageText({
      element,
      styleDiffs,
      comment: 'Apply this green CTA style in source code',
      pageUrl: 'http://localhost:5173/',
      pageTitle: 'Local App',
      language: 'en',
    });
    expect(msg).toContain('Browser element quote');
    expect(msg).toContain('[data-testid="cta-btn"]');
    expect(msg).toContain('<HeroCtaButton />');
    expect(msg).toContain('HeroCtaButton < HeroSection');
    expect(msg).toContain('textContent: "Start now" -> "Get started"');
    expect(msg).toContain('Apply this green CTA style in source code');

    const capture = buildBrowserStructuredAnnotationCapture({
      summaryText: msg,
      screenshotDataUrl: 'data:image/png;base64,xyz',
      pageUrl: 'http://localhost:5173/',
      pageTitle: 'Local App',
      windowFrame: element.rect,
      requestId: 'inspect-1',
    });
    expect(capture.appName).toBe('localhost');
    expect(capture.windowFrame).toEqual(element.rect);
    expect(capture.axText).toContain('<HeroCtaButton />');
  });

  it('构造 Select Area 区域与包含元素引用消息', () => {
    const text = buildBrowserAreaAnnotationMessageText({
      area: {
        rect: { x: 10, y: 20, width: 300, height: 150 },
        elements: [
          {
            tagName: 'h2',
            selector: 'h2.card-title',
            accessibleName: 'Pricing',
            role: 'heading',
            textSnippet: 'Pricing',
            rect: { x: 20, y: 30, width: 100, height: 28 },
            computedStyles: {
              color: '#fff',
              backgroundColor: 'transparent',
              fontFamily: 'Inter',
              fontSize: '20px',
              fontWeight: '700',
              lineHeight: '28px',
              padding: '0px',
              margin: '0px',
              borderRadius: '0px',
            },
          },
        ],
      },
      comment: 'Tighten card spacing here',
      pageUrl: 'http://localhost:3000/pricing',
      pageTitle: 'Pricing',
      language: 'zh',
    });
    expect(text).toContain('浏览器区域引用');
    expect(text).toContain('x=10, y=20, 300x150');
    expect(text).toContain('`h2.card-title` (<h2>): "Pricing"');
    expect(text).toContain('Tighten card spacing here');
  });
});
