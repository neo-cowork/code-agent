// ============================================================================
// requestedOutputs — 技能临时目录是过程目录（N-SOL-COWORK-DOGFOOD-HEADLESS-FU1-FU1-FU1 返修 r2）
//
// 「哪个文件算请求要的成品」在宿主侧只有一把尺：脚本、过程目录里的文件不算。内置技能的临时目录
// ./.work/ 以前不在过程目录里，落在那里的表格副本能算成「请求的文件已写出」。用户点名的文件名
// 照旧不算过程文件（这条先判，和以前一样）。
// ============================================================================

import { describe, expect, it } from 'vitest';
import {
  isSubstituteOrProcessFileForRequest,
} from '../../../../src/host/agent/runtime/requestedOutputs';
import { TURN_OUTCOME } from '../../../../src/shared/constants/agent';

const ROOT = '/repo';

describe('the skill scratch folder is a process folder', () => {
  it('is named once, in the shared constants', () => {
    expect([...TURN_OUTCOME.SKILL_SCRATCH_DIR_NAMES]).toEqual(['.work']);
  });

  it('a file under the scratch folder that the request does not name is a process file', () => {
    expect(isSubstituteOrProcessFileForRequest(`${ROOT}/.work/recalc/region-summary.xlsx`, '按区域做一份销售汇总', undefined, ROOT)).toBe(true);
    expect(isSubstituteOrProcessFileForRequest(`${ROOT}/.work/summary.xlsx`, '保存为 report.xlsx', undefined, ROOT)).toBe(true);
    expect(isSubstituteOrProcessFileForRequest(`${ROOT}/nested/.work/x.docx`, '写一份说明', undefined, ROOT)).toBe(true);
  });

  it('the workbook at the root and the file the request names are not process files', () => {
    expect(isSubstituteOrProcessFileForRequest(`${ROOT}/region-summary.xlsx`, '保存为 region-summary.xlsx', undefined, ROOT)).toBe(false);
    expect(isSubstituteOrProcessFileForRequest(`${ROOT}/reports/region-summary.xlsx`, '按区域做一份销售汇总', undefined, ROOT)).toBe(false);
    // 点了名的文件名不降级（原有规则）：请求说保存为 .work/out.xlsx 时，它就是请求要的文件。
    expect(isSubstituteOrProcessFileForRequest(`${ROOT}/.work/out.xlsx`, '保存为 .work/out.xlsx', undefined, ROOT)).toBe(false);
  });

  it('a folder that merely starts with the same letters is not the scratch folder', () => {
    expect(isSubstituteOrProcessFileForRequest(`${ROOT}/.workshop/region-summary.xlsx`, '按区域做一份销售汇总', undefined, ROOT)).toBe(false);
  });
});

// 演示稿技能的配图提示词目录 slide-deck/<主题>/prompts/ 也是过程目录（和界面侧产物卡的过程目录清单一致）。
describe('the prompts folder of the slides skill is a process folder', () => {
  it('image prompt notes under prompts/ that the request does not name are process files', () => {
    const request = 'Make a 3-slide project progress deck from weekly.md in the minimal style and save it as progress.pptx';
    expect(isSubstituteOrProcessFileForRequest(`${ROOT}/slide-deck/project-progress/prompts/backgrounds.md`, request, undefined, ROOT)).toBe(true);
    expect(isSubstituteOrProcessFileForRequest(`${ROOT}/slide-deck/project-progress/prompts/01-cover.md`, '做一份 3 页的项目进展汇报，保存为 progress.pptx', undefined, ROOT)).toBe(true);
  });

  it('the deck and a document inside prompts/ whose name the request gives stay deliverables', () => {
    const request = 'Make a 3-slide project progress deck from weekly.md in the minimal style and save it as progress.pptx';
    expect(isSubstituteOrProcessFileForRequest(`${ROOT}/progress.pptx`, request, undefined, ROOT)).toBe(false);
    // 点了名的成品不降级（原有顺序，和其他过程目录一样）：这条目录规则排在点名规则之后。
    expect(isSubstituteOrProcessFileForRequest(`${ROOT}/slide-deck/project-progress/prompts/report.docx`, '保存为 report.docx', undefined, ROOT)).toBe(false);
    expect(isSubstituteOrProcessFileForRequest(`${ROOT}/slide-deck/project-progress/prompts/report.docx`, '保存为 slide-deck/project-progress/prompts/report.docx', undefined, ROOT)).toBe(false);
  });

  it('a folder that merely contains the word is not the prompts folder', () => {
    expect(isSubstituteOrProcessFileForRequest(`${ROOT}/brand-prompts/brief.md`, '写一份说明', undefined, ROOT)).toBe(false);
  });
});
