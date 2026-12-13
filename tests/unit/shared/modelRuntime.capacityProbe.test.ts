import { describe, expect, it } from 'vitest';
import { getCapacityProbeKind, resolveCapacityBaseUrl } from '../../../src/shared/modelRuntime';

const AMD = 'https://developer.amd.com.cn/radeon/api/v1';

describe('resolveCapacityBaseUrl', () => {
  it('模型配置地址为空串时退回服务设置地址（设置页与主进程同一判断）', () => {
    expect(getCapacityProbeKind('custom-amd-tokenfactory', resolveCapacityBaseUrl('', AMD))).toBe('amd-token-factory');
  });

  it('模型配置写了地址就以它为准', () => {
    expect(resolveCapacityBaseUrl('https://openrouter.ai/api/v1', AMD)).toBe('https://openrouter.ai/api/v1');
    expect(getCapacityProbeKind('custom-x', resolveCapacityBaseUrl('https://example.com/v1', AMD))).toBeNull();
  });
});
