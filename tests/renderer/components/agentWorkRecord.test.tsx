// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { roleAvatarColor, roleInitial } from '../../../src/renderer/components/features/expert/RoleInitialAvatar';

describe('agent work record', () => {
  it('首字与 roleId 派生颜色稳定，中文花名取首字', () => {
    expect(roleInitial('牧之')).toBe('牧');
    expect(roleAvatarColor('product-manager')).toBe(roleAvatarColor('product-manager'));
  });
});
