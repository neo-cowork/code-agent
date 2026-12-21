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
        { id: 'pdf-cn-2', label: '2026年第47周部门周报汇总-终版.pdf', title: 'q4/2026年第47周部门周报汇总-终版.pdf', expectedHead: '2026年第47周部门周报汇总-', expectedTail: '终版.pdf' },
      ],
    },
    {
      language: 'en' as const,
      description: 'PDF · 3 pages',
      cases: [
        { id: 'pdf-cn-1', label: '第三季度销售报告.pdf', expectedHead: '第三季度销售', expectedTail: '报告.pdf' },
        { id: 'pdf-en-1', label: 'quarterly-sales-review.pdf', expectedHead: 'quarterly-sales-re', expectedTail: 'view.pdf' },
        { id: 'pdf-cn-2', label: '2026年第47周部门周报汇总-终版.pdf', title: 'q4/2026年第47周部门周报汇总-终版.pdf', expectedHead: '2026年第47周部门周报汇总-', expectedTail: '终版.pdf' },
      ],
    },
  ])(
    'fits PDF chips into narrow 2-column cap with full title/aria and sm+ inline description ($language)',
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
                title: item.title,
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
        // PDF chips also use the 9.5rem narrow cap below sm so 2 fit per row, keeping 220px at sm+
        expect(pdfChip.className).toContain('overflow-hidden');
        expect(pdfChip.className).toContain('max-w-[9.5rem]');
        expect(pdfChip.className).toContain('sm:max-w-[220px]');
        expect(pdfChip.getAttribute('aria-label')).toBe(expected.label);
        expect(pdfChip.getAttribute('title')).toBe(`${expected.title ?? expected.label} · ${description}`);

        const head = pdfChip.querySelector('[data-chip-label-head]');
        const tail = pdfChip.querySelector('[data-chip-label-tail]');
        expect(head?.textContent).toBe(expected.expectedHead);
        expect(tail?.textContent).toBe(expected.expectedTail);
        expect(head?.className).toContain('truncate');
        expect(tail?.className).toContain('shrink-0');

        const descEl = pdfChip.querySelector('[data-chip-description]');
        expect(descEl?.textContent).toBe(description);
        expect(descEl?.className).toContain('hidden');
        expect(descEl?.className).toContain('sm:inline');
        expect(descEl?.className).toContain('shrink-0');
        expect(descEl?.className).toContain('whitespace-nowrap');
        expect(descEl?.className).not.toContain('truncate');
        const describedBy = pdfChip.getAttribute('aria-describedby');
        expect(describedBy).toBeTruthy();
        expect(descEl?.getAttribute('id')).toBe(describedBy);
      }

      const skillChip = container.querySelector('[data-inline-chip="skill"]');
      expect(skillChip?.className).toContain('max-w-[220px]');
      expect(skillChip?.className).not.toContain('max-w-[9.5rem]');
    },
  );

  it.each([
    { language: 'zh' as const, description: 'PDF · 3 页' },
    { language: 'en' as const, description: 'PDF · 3 pages' },
  ])(
    'renders 5 PDFs + 5 txt files uniformly capped at 9.5rem below sm with working removal ($language)',
    ({ language, description }) => {
      lang.current = language;
      const t = language === 'zh' ? zh : en;
      const onRemove = vi.fn();
      const chips: InlineChipView[] = [
        { key: 'file:pdf-1', kind: 'file', id: 'pdf-1', label: '市场部周报-第47周.pdf', category: 'pdf', description },
        { key: 'file:pdf-2', kind: 'file', id: 'pdf-2', label: '销售一组周报-第47周.pdf', category: 'pdf', description },
        { key: 'file:pdf-3', kind: 'file', id: 'pdf-3', label: 'customer-service-weekly.pdf', category: 'pdf', description },
        { key: 'file:pdf-4', kind: 'file', id: 'pdf-4', label: '产品部周报-第47周.pdf', category: 'pdf', description },
        { key: 'file:pdf-5', kind: 'file', id: 'pdf-5', label: 'finance-weekly-w47.pdf', category: 'pdf', description },
        { key: 'file:txt-1', kind: 'file', id: 'txt-1', label: '周报素材-市场部.txt', category: 'document' },
        { key: 'file:txt-2', kind: 'file', id: 'txt-2', label: '周报素材-产品部.txt', category: 'document' },
        { key: 'file:txt-3', kind: 'file', id: 'txt-3', label: 'weekly-notes-design.txt', category: 'document' },
        { key: 'file:txt-4', kind: 'file', id: 'txt-4', label: 'weekly-notes-engineering.txt', category: 'document' },
        { key: 'file:txt-5', kind: 'file', id: 'txt-5', label: 'weekly-notes-finance.txt', category: 'document' },
      ];

      const { container } = render(
        <div>
          {chips.map((chip) => (
            <InlineComposerChip key={chip.key} chip={chip} onRemove={onRemove} />
          ))}
        </div>,
      );

      const chipEls = Array.from(container.querySelectorAll('[data-inline-chip="file"]'));
      expect(chipEls).toHaveLength(10);

      for (const [idx, el] of chipEls.entries()) {
        expect(el.className).toContain('max-w-[9.5rem]');
        expect(el.className).toContain('sm:max-w-[220px]');
        expect(el.querySelector('[data-chip-label-head]')).toBeTruthy();
        expect(el.querySelector('[data-chip-label-tail]')).toBeTruthy();
        if (idx < 5) {
          const descEl = el.querySelector('[data-chip-description]');
          expect(descEl?.textContent).toBe(description);
          expect(descEl?.className).toContain('hidden');
          expect(descEl?.className).toContain('sm:inline');
          expect(el.getAttribute('title')).toBe(`${chips[idx].label} · ${description}`);
          expect(el.getAttribute('aria-describedby')).toBe(descEl?.getAttribute('id'));
        } else {
          expect(el.querySelector('[data-chip-description]')).toBeNull();
          expect(el.getAttribute('aria-describedby')).toBeNull();
        }
      }

      // Remove a PDF chip via × button and a txt chip via Delete key
      const removePdfBtn = screen.getByRole('button', {
        name: t.chatInput.attachRemoveAria.replace('{name}', chips[2].label),
      });
      fireEvent.click(removePdfBtn);
      expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ id: 'pdf-3' }));

      const txtGroup = screen.getByRole('group', { name: chips[7].label });
      txtGroup.focus();
      fireEvent.keyDown(txtGroup, { key: 'Delete' });
      expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ id: 'txt-3' }));
    },
  );

  it.each([
    { language: 'zh' as const, description: 'PDF · 3 页' },
    { language: 'en' as const, description: 'PDF · 3 pages' },
  ])(
    'renders 10 three-page PDFs with narrow 2-column cap, unique tails, accessible page counts, and working removal ($language)',
    ({ language, description }) => {
      lang.current = language;
      const t = language === 'zh' ? zh : en;
      const onRemove = vi.fn();
      const chips: InlineChipView[] = Array.from({ length: 10 }, (_, idx) => {
        const num = String(idx + 1).padStart(2, '0');
        return {
          key: `file:dept-pdf-${num}`,
          kind: 'file',
          id: `dept-pdf-${num}`,
          label: `dept-weekly-report-${num}.pdf`,
          category: 'pdf',
          description,
          compactDescription: language === 'zh' ? '3 页' : '3 pages',
        };
      });

      const { container } = render(
        <div>
          {chips.map((chip) => (
            <InlineComposerChip key={chip.key} chip={chip} onRemove={onRemove} />
          ))}
        </div>,
      );

      const chipEls = Array.from(container.querySelectorAll('[data-inline-chip="file"]'));
      expect(chipEls).toHaveLength(10);

      const tails = chipEls.map((el) => el.querySelector('[data-chip-label-tail]')?.textContent ?? '');
      expect(new Set(tails).size).toBe(10);
      expect(tails.every((tail) => tail.endsWith('.pdf'))).toBe(true);

      for (const [idx, el] of chipEls.entries()) {
        expect(el.className).toContain('max-w-[9.5rem]');
        expect(el.className).toContain('sm:max-w-[220px]');
        expect(el.getAttribute('aria-label')).toBe(chips[idx].label);
        expect(el.getAttribute('title')).toBe(`${chips[idx].label} · ${description}`);
        const short = el.querySelector('[data-chip-description-short]');
        expect(short?.textContent).toBe(chips[idx].compactDescription);
        expect(short?.classList.contains('hidden')).toBe(false);
        expect(short?.classList.contains('sm:hidden')).toBe(true);
        expect(short?.classList.contains('shrink-0')).toBe(true);
        expect(short?.classList.contains('whitespace-nowrap')).toBe(true);
        expect(short?.getAttribute('aria-hidden')).toBe('true');
        const descEl = el.querySelector('[data-chip-description]');
        expect(descEl?.textContent).toBe(description);
        expect(descEl?.className).toContain('hidden');
        expect(descEl?.className).toContain('sm:inline');
        expect(descEl?.className).toContain('shrink-0');
        expect(descEl?.className).not.toContain('truncate');
        expect(el.getAttribute('aria-describedby')).toBe(descEl?.getAttribute('id'));
      }

      // Remove 7th PDF via × and 4th PDF via Delete
      fireEvent.click(
        screen.getByRole('button', {
          name: t.chatInput.attachRemoveAria.replace('{name}', chips[6].label),
        }),
      );
      expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ id: 'dept-pdf-07' }));

      const fourthGroup = screen.getByRole('group', { name: chips[3].label });
      fourthGroup.focus();
      fireEvent.keyDown(fourthGroup, { key: 'Delete' });
      expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ id: 'dept-pdf-04' }));
    },
  );
});
