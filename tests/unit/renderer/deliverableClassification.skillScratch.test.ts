// ============================================================================
// deliverableClassification — 内置技能临时目录里的文件不进正式交付区
// （N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 返修 r2）
//
// 英文 /xlsx 真跑的产物卡列了两份同名 region-summary.xlsx：工作目录根上的成品，和模型为核对公式
// 在 .work/recalc/ 下留的重算副本（两份大小还不一样）。技能指引让中间文件放 ./.work/，产物卡的
// 过程目录清单里却没有它。按路径区分，不按文件名去重：用户点名的文件照旧算成品。
// ============================================================================

import { describe, expect, it } from 'vitest';
import type { TurnArtifactOwnershipItem } from '../../../src/shared/contract/turnTimeline';
import { classifyDeliverableItems } from '../../../src/renderer/utils/deliverableClassification';
import { buildTurnArtifactDeliverableCards } from '../../../src/renderer/utils/deliverables';

const ROOT = '/repo';

function file(filePath: string, metadata?: { sha256?: string; sizeBytes?: number }): TurnArtifactOwnershipItem {
  return {
    kind: 'file',
    label: filePath.split('/').pop() ?? filePath,
    ownerKind: 'tool',
    ownerLabel: 'Bash',
    role: 'deliverable',
    path: filePath,
    ...(metadata ? { fileMetadata: metadata } : {}),
  };
}

const WORKBOOK = `${ROOT}/region-summary.xlsx`;
const RECALCULATED_COPY = `${ROOT}/.work/recalc/region-summary.xlsx`;

function classify(items: TurnArtifactOwnershipItem[], userPrompt = '按区域汇总销售明细，保存为 region-summary.xlsx') {
  return classifyDeliverableItems(items, { workingDirectory: ROOT, userPrompt });
}

describe('classifyDeliverableItems: the skill scratch folder', () => {
  it('a recalculated copy under the scratch folder goes to the supporting files and the workbook at the root stays the only output', () => {
    const { primary, supporting } = classify([
      file(WORKBOOK, { sha256: 'a'.repeat(64), sizeBytes: 8616 }),
      file(RECALCULATED_COPY, { sha256: 'b'.repeat(64), sizeBytes: 9634 }),
    ]);
    expect(primary.map((item) => item.path)).toEqual([WORKBOOK]);
    expect(supporting.map((item) => item.path)).toEqual([RECALCULATED_COPY]);
  });

  it('it makes no difference whether the copy differs from the original or has the same bytes: the path decides', () => {
    const same = { sha256: 'c'.repeat(64), sizeBytes: 8616 };
    const { primary, supporting } = classify([file(WORKBOOK, same), file(RECALCULATED_COPY, same)]);
    expect(primary.map((item) => item.path)).toEqual([WORKBOOK]);
    expect(supporting.map((item) => item.path)).toEqual([RECALCULATED_COPY]);
  });

  it('the one output card opens the workbook at the root of the working folder', () => {
    const { primary } = classify([file(WORKBOOK), file(RECALCULATED_COPY)]);
    const cards = buildTurnArtifactDeliverableCards(primary, ROOT);
    expect(cards).toHaveLength(1);
    expect(cards[0].openTarget).toEqual({ kind: 'file-preview', path: WORKBOOK });
    expect(cards[0].title).toBe('region-summary.xlsx');
  });

  it('a file the user names inside the scratch folder is still an output', () => {
    const named = `${ROOT}/.work/out.xlsx`;
    const { primary, supporting } = classify([file(named)], '把结果保存为 .work/out.xlsx');
    expect(primary.map((item) => item.path)).toEqual([named]);
    expect(supporting).toEqual([]);
  });

  it('two requested files with the same name in different folders are both kept: nothing is merged by file name', () => {
    const archived = `${ROOT}/archive/region-summary.xlsx`;
    const { primary, supporting } = classify([file(WORKBOOK), file(archived)], '保存为 region-summary.xlsx，旧的那份 archive/region-summary.xlsx 也一起给我');
    expect(primary.map((item) => item.path).sort()).toEqual([archived, WORKBOOK].sort());
    expect(supporting).toEqual([]);
  });

  it('other helper files of the scratch folder go to the supporting files as well, and folders that merely start with the same letters do not count', () => {
    const { supporting } = classify([file(`${ROOT}/.work/build_summary.py`), file(`${ROOT}/.work/notes.md`), file(`${ROOT}/.work/data/summary.json`)]);
    expect(supporting.map((item) => item.path)).toEqual([
      `${ROOT}/.work/build_summary.py`, `${ROOT}/.work/notes.md`, `${ROOT}/.work/data/summary.json`,
    ]);
    const workshop = `${ROOT}/.workshop/region-summary.xlsx`;
    expect(classify([file(workshop)]).primary.map((item) => item.path)).toEqual([workshop]);
  });
});

// 演示稿技能把配图提示词写在 slide-deck/<主题>/prompts/ 下（背景图不可用时也可能已经写下）。第 10 轮英文 /ppt
// 真跑的产物卡把 slide-deck/project-progress/prompts/backgrounds.md 和 progress.pptx 并列成了两份产物，回复里
// 只说了演示稿；第 7 轮的三份 prompts/*.md 也进了产物卡。prompts 文件夹和 theme-samples 一样算过程目录。
describe('classifyDeliverableItems: the prompts folder of the slides skill', () => {
  const DECK = `${ROOT}/progress.pptx`;
  const TOPIC = `${ROOT}/slide-deck/project-progress`;
  const deckRequest = 'Make a 3-slide project progress deck from weekly.md in the minimal style and save it as progress.pptx';
  const classifyDeck = (items: TurnArtifactOwnershipItem[], userPrompt = deckRequest) =>
    classifyDeliverableItems(items, { workingDirectory: ROOT, userPrompt });

  it('image prompt notes under prompts/ go to the supporting files and the deck stays the only output', () => {
    const { primary, supporting } = classifyDeck([
      file(DECK, { sha256: 'd'.repeat(64), sizeBytes: 67491 }),
      file(`${TOPIC}/prompts/backgrounds.md`),
      file(`${TOPIC}/prompts/01-cover.md`),
      file(`${TOPIC}/outline.md`),
    ]);
    expect(primary.map((item) => item.path)).toEqual([DECK]);
    expect(supporting.map((item) => item.path)).toEqual([
      `${TOPIC}/prompts/backgrounds.md`, `${TOPIC}/prompts/01-cover.md`, `${TOPIC}/outline.md`,
    ]);
  });

  it('the one output card opens the deck at the root of the working folder', () => {
    const { primary } = classifyDeck([file(DECK), file(`${TOPIC}/prompts/backgrounds.md`)]);
    const cards = buildTurnArtifactDeliverableCards(primary, ROOT);
    expect(cards).toHaveLength(1);
    expect(cards[0].openTarget).toEqual({ kind: 'file-preview', path: DECK });
    expect(cards[0].title).toBe('progress.pptx');
  });

  it('a prompt file the request names by its path is still an output', () => {
    const named = `${TOPIC}/prompts/backgrounds.md`;
    const { primary, supporting } = classifyDeck([file(named)], `Make a deck and keep slide-deck/project-progress/prompts/backgrounds.md for me`);
    expect(primary.map((item) => item.path)).toEqual([named]);
    expect(supporting).toEqual([]);
  });

  it('a folder that merely contains the word is not the prompts folder', () => {
    const brief = `${ROOT}/brand-prompts/brief.md`;
    expect(classifyDeck([file(brief)]).primary.map((item) => item.path)).toEqual([brief]);
  });
});
