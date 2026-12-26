import { describe, it, expect } from 'vitest';
import { useDesignStore } from '../../../src/renderer/components/design/designStore';

describe('designStore applyDefaultModels（设置页默认 · ADR-027）', () => {
  it('设置页选了就用，清空后回到内置默认', () => {
    expect(useDesignStore.getState()).toMatchObject({ imageModel: 'wanx-t2i', videoModel: 'wan2.7-t2v' });
    useDesignStore.getState().applyDefaultModels({ image: 'cogview-4', video: 'wanx2.1-i2v-turbo' });
    expect(useDesignStore.getState()).toMatchObject({ imageModel: 'cogview-4', videoModel: 'wanx2.1-i2v-turbo' });
    useDesignStore.getState().applyDefaultModels({});
    expect(useDesignStore.getState()).toMatchObject({ imageModel: 'wanx-t2i', videoModel: 'wan2.7-t2v' });
  });
});

describe('designStore proto 版本对比（P2 统一历史）', () => {
  it('toggleCompareId 选版上限 2、FIFO 顶替、再点取消', () => {
    const s = useDesignStore.getState();
    s.clearCompare();
    s.toggleCompareId('v1');
    expect(useDesignStore.getState().compareIds).toEqual(['v1']);
    s.toggleCompareId('v2');
    expect(useDesignStore.getState().compareIds).toEqual(['v1', 'v2']);
    // 第三个：FIFO 顶替最旧（保留 v2 + 新的 v3）
    s.toggleCompareId('v3');
    expect(useDesignStore.getState().compareIds).toEqual(['v2', 'v3']);
    // 再点 v2 取消
    s.toggleCompareId('v2');
    expect(useDesignStore.getState().compareIds).toEqual(['v3']);
    s.clearCompare();
  });

  it('startEditing 清空对比状态（与 selectRun/startGenerating 对称，审计 MED#3）', () => {
    const s = useDesignStore.getState();
    s.toggleCompareId('a');
    s.setComparing(true);
    s.startEditing('/d/run-x');
    expect(useDesignStore.getState().compareIds).toEqual([]);
    expect(useDesignStore.getState().comparing).toBe(false);
    s.reset();
  });

  it('clearCompare 清空选版 + 关对比浮层', () => {
    const s = useDesignStore.getState();
    s.toggleCompareId('a');
    s.setComparing(true);
    s.clearCompare();
    expect(useDesignStore.getState().compareIds).toEqual([]);
    expect(useDesignStore.getState().comparing).toBe(false);
  });
});

describe('designStore 标注模式', () => {
  it('annotMode 默认关、annotInstruction 默认空，可 set', () => {
    const s = useDesignStore.getState();
    expect(s.annotMode).toBe(false);
    expect(s.annotInstruction).toBe('');
    s.setAnnotMode(true); s.setAnnotInstruction('改成绿色');
    expect(useDesignStore.getState().annotMode).toBe(true);
    expect(useDesignStore.getState().annotInstruction).toBe('改成绿色');
    s.setAnnotMode(false); s.setAnnotInstruction(''); // 复位，避免污染其它测试
  });
});
