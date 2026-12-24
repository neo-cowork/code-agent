import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Page } from 'playwright';
import { approveCard, RealHomeWriteError } from '../../../scripts/e2e-core/ui';

// 最小的页面替身：一张审批卡，问句、完整路径和「允许 / 不允许」都直接在卡上。
function fakePage(detailText: string, replaceAfterRead = false, folded = false) {
  const clicked: string[] = [];
  let visible = true;
  let open = !folded;
  let requestId = 'first';
  const buttons = ['允许', '不允许'];
  const locator = (id?: string) => {
    const matches = () => visible && (!id || requestId === id);
    const card = {
      first: () => card,
      locator: (selector: string) => ({
        count: async () => Number(matches() && folded && selector === '[data-testid="permission-command-details"]'),
        getAttribute: async () => open ? '' : null,
        locator: (child: string) => ({ click: async () => {
          expect(child).toBe(':scope > summary');
          open = !open;
        } }),
        waitFor: async () => expect(open && matches()).toBe(true),
        getByTestId: () => ({ waitFor: async () => {} }),
      }),
      innerText: async () => {
        const text = open ? `允许写入这个文件？ ${detailText}` : '查看命令';
        if (replaceAfterRead) requestId = 'second';
        return text;
      },
      isVisible: async () => matches(),
      getByRole: (_role: string, opts: { name: string }) => ({
        count: async () => (matches() && buttons.includes(opts.name) ? 1 : 0),
        click: async () => {
          if (!matches()) throw new Error('Permission request left the slot');
          clicked.push(`${requestId}: ${opts.name}`);
          visible = false;
        },
      }),
    };
    return card;
  };
  const page = {
    getByTestId: () => locator(),
    locator: (selector: string) => ({
      filter: () => ({ evaluateAll: async () => [requestId] }),
      getByTestId: () => locator(JSON.parse(selector.slice('[data-permission-request-id='.length, -1))),
    }),
  } as unknown as Page;
  return { page, clicked };
}

const realPath = path.join(os.homedir(), '.code-agent', 'memory', '周报格式偏好.md');

describe('e2e-core real-home guard on every approve click', () => {
  it('denies, never approves, a card that writes the real data dir (any flow / session)', async () => {
    const { page, clicked } = fakePage(`将在工作区外写入 ${realPath}`);
    await expect(approveCard(page)).rejects.toBeInstanceOf(RealHomeWriteError);
    expect(clicked).toEqual(['first: 不允许']);
  });

  it('denies a folded command targeting real data without approving it', async () => {
    const { page, clicked } = fakePage(`echo test > "${realPath}"`, false, true);
    await expect(approveCard(page)).rejects.toBeInstanceOf(RealHomeWriteError);
    expect(clicked).toEqual(['first: 不允许']);
  });

  it('still approves a card whose path is inside the isolated home', async () => {
    const { page, clicked } = fakePage('将在工作区外写入 /Users/someone/work/out/x/neo/home/.code-agent/memory/a.md');
    await approveCard(page);
    expect(clicked).toEqual(['first: 允许']);
  });

  it('never clicks the replacement request after inspecting the original command', async () => {
    const { page, clicked } = fakePage('isolated workspace', true);
    await expect(approveCard(page)).rejects.toThrow('Permission request left the slot');
    expect(clicked).toEqual([]);
  });
});
