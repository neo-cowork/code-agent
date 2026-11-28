// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const lang = vi.hoisted(() => ({ current: 'zh' as 'zh' | 'en' }));
vi.mock('../../../src/renderer/hooks/useI18n', async () => {
  const { zh } = await import('../../../src/renderer/i18n/zh');
  const { en } = await import('../../../src/renderer/i18n/en');
  return { useI18n: () => ({ t: lang.current === 'zh' ? zh : en, language: lang.current }) };
});

import {
  InlineComposerChip,
  type InlineChipView,
} from '../../../src/renderer/components/features/chat/ChatInput/InlineComposerChip';
import { zh } from '../../../src/renderer/i18n/zh';
import { en } from '../../../src/renderer/i18n/en';

const makeReadingNotes = (): InlineChipView[] =>
  Array.from({ length: 10 }, (_, idx) => {
    const num = String(idx + 1).padStart(2, '0');
    return {
      key: `file:note-${num}`,
      kind: 'file',
      id: `note-${num}`,
      label: `reading-note-${num}.txt`,
      category: 'document',
    };
  });

afterEach(cleanup);

describe('InlineComposerChip multi-attachment narrow layout', () => {
  it.each(['zh', 'en'] as const)(
    'renders 10 reading notes with unique non-truncating tails, narrow max-width class, and working removal (%s)',
    (language) => {
      lang.current = language;
      const t = language === 'zh' ? zh : en;
      const chips = makeReadingNotes();
      const onRemove = vi.fn();

      const { container } = render(
        <div>
          {chips.map((chip) => (
            <InlineComposerChip key={chip.key} chip={chip} onRemove={onRemove} />
          ))}
        </div>,
      );

      const chipEls = Array.from(container.querySelectorAll('[data-inline-chip="file"]'));
      expect(chipEls).toHaveLength(10);

      // Every chip uses the narrow max-width class below sm and keeps 220px at sm+
      for (const [idx, el] of chipEls.entries()) {
        expect(el.className).toContain('max-w-[9.5rem]');
        expect(el.className).toContain('sm:max-w-[220px]');
        expect(el.getAttribute('aria-label')).toBe(chips[idx].label);
      }

      // Every chip renders a non-truncating tail, and all 10 visible tails are unique
      const tails = chipEls.map((el) => el.querySelector('[data-chip-label-tail]')?.textContent ?? '');
      expect(new Set(tails).size).toBe(10);
      expect(tails.every((tail) => tail.endsWith('.txt') && tail.length >= 6)).toBe(true);

      for (const el of chipEls) {
        const head = el.querySelector('[data-chip-label-head]');
        const tail = el.querySelector('[data-chip-label-tail]');
        expect(head?.className).toContain('truncate');
        expect(tail?.className).toContain('shrink-0');
      }

      // Full filename stays intact across head + tail
      for (const [idx, el] of chipEls.entries()) {
        expect(el.textContent).toBe(chips[idx].label);
      }

      // Remove 7th chip via its × button
      const seventh = chips[6];
      const removeSeventhBtn = screen.getByRole('button', {
        name: t.chatInput.attachRemoveAria.replace('{name}', seventh.label),
      });
      fireEvent.click(removeSeventhBtn);
      expect(onRemove).toHaveBeenCalledTimes(1);
      expect(onRemove).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'note-07' }));

      // Remove 4th chip via Delete key when focused
      const fourthGroup = screen.getByRole('group', { name: chips[3].label });
      fourthGroup.focus();
      fireEvent.keyDown(fourthGroup, { key: 'Delete' });
      expect(onRemove).toHaveBeenCalledTimes(2);
      expect(onRemove).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'note-04' }));
    },
  );

  it('preserves title attribute and handles short file names without splitting', () => {
    lang.current = 'zh';
    const { container } = render(
      <InlineComposerChip
        chip={{
          key: 'file:short',
          kind: 'file',
          id: 'short',
          label: 'a.txt',
          title: 'notes/a.txt',
          category: 'document',
        }}
        onRemove={vi.fn()}
      />,
    );
    const chipEl = container.querySelector('[data-inline-chip="file"]');
    expect(chipEl?.getAttribute('aria-label')).toBe('a.txt');
    expect(chipEl?.getAttribute('title')).toBe('notes/a.txt');
    expect(chipEl?.textContent).toBe('a.txt');
    expect(chipEl?.querySelector('[data-chip-label-tail]')).toBeNull();
  });

  it.each([
    {
      language: 'zh' as const,
      description: 'PDF · 3 页',
      cases: [
        { id: 'pdf-cn-1', label: '第三季度销售报告.pdf', expectedHead: '第三季度销售', expectedTail: '报告.pdf' },
        { id: 'pdf-en-1', label: 'quarterly-sales-review.pdf', expectedHead: 'quarterly-sales-re', expectedTail: 'view.pdf' },
        { id: 'pdf-cn-2', label: '2026年第47周部门周报汇总-终版.pdf', expectedHead: '2026年第47周部门周报汇总-', expectedTail: '终版.pdf' },
      ],
    },
    {
      language: 'en' as const,
      description: 'PDF · 3 pages',
      cases: [
        { id: 'pdf-cn-1', label: '第三季度销售报告.pdf', expectedHead: '第三季度销售', expectedTail: '报告.pdf' },
        { id: 'pdf-en-1', label: 'quarterly-sales-review.pdf', expectedHead: 'quarterly-sales-re', expectedTail: 'view.pdf' },
        { id: 'pdf-cn-2', label: '2026年第47周部门周报汇总-终版.pdf', expectedHead: '2026年第47周部门周报汇总-', expectedTail: '终版.pdf' },
      ],
    },
  ])(
    'keeps PDF chips with page-count description readable at narrow width without collapsing head or description ($language)',
    ({ language, description, cases }) => {
      lang.current = language;
      const { container } = render(
        <div>
          {cases.map((item) => (
            <InlineComposerChip
              key={`file:${item.id}`}
              chip={{
                key: `file:${item.id}`,
                kind: 'file',
                id: item.id,
                label: item.label,
                category: 'pdf',
                description,
              }}
              onRemove={vi.fn()}
            />
          ))}
          <InlineComposerChip
            chip={{
              key: 'skill:weekly-summary',
              kind: 'skill',
              id: 'weekly-summary',
              label: 'weekly-summary',
            }}
            onRemove={vi.fn()}
          />
        </div>,
      );

      const pdfChips = Array.from(container.querySelectorAll('[data-inline-chip="file"]'));
      expect(pdfChips).toHaveLength(cases.length);

      for (const [idx, pdfChip] of pdfChips.entries()) {
        const expected = cases[idx];
        // Chips carrying a description keep the 220px cap instead of shrinking to 9.5rem
        expect(pdfChip.className).toContain('overflow-hidden');
        expect(pdfChip.className).toContain('max-w-[220px]');
        expect(pdfChip.className).not.toContain('max-w-[9.5rem]');
        expect(pdfChip.getAttribute('aria-label')).toBe(expected.label);

        const head = pdfChip.querySelector('[data-chip-label-head]');
        const tail = pdfChip.querySelector('[data-chip-label-tail]');
        expect(head?.textContent).toBe(expected.expectedHead);
        expect(tail?.textContent).toBe(expected.expectedTail);
        expect(head?.className).toContain('truncate');
        expect(tail?.className).toContain('shrink-0');

        const descEl = Array.from(pdfChip.querySelectorAll('span')).find(
          (el) => el.textContent === description,
        );
        expect(descEl).toBeTruthy();
        expect(descEl?.className).toContain('shrink-0');
        expect(descEl?.className).toContain('whitespace-nowrap');
        expect(descEl?.className).not.toContain('truncate');
      }

      const skillChip = container.querySelector('[data-inline-chip="skill"]');
      expect(skillChip?.className).toContain('max-w-[220px]');
      expect(skillChip?.className).not.toContain('max-w-[9.5rem]');
    },
  );
});
