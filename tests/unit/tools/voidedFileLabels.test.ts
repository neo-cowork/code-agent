import { expect, it } from 'vitest';
import { getProtocolRegistry } from '../../../src/host/tools/protocolRegistry';
import { parkedApprovalVoidedEn, parkedApprovalVoidedZh } from '../../../src/renderer/i18n/parkedApprovalVoided';
import { voidedToolKey } from '../../../src/shared/utils/voidedFileTools';

function writers() {
  return getProtocolRegistry().getSchemas().filter(schema => {
    const fields = Object.keys(schema.inputSchema.properties ?? {});
    return schema.pathAuthority?.some(rule => rule.kind === 'path' || rule.kind === 'global-memory')
      || schema.emission?.kind === 'external_file_write'
      || fields.some(key => /^(output_path|save_to)$/.test(key))
      || (schema.permissionLevel === 'write' && !fields.includes('access')
        && fields.some(key => /^(file|filename|path|\w+_path)$/.test(key)))
      || (schema.permissionLevel === 'write' && /\.md\b/.test(schema.description));
  }).map(schema => schema.name);
}

function missingLabels() {
  return writers().filter(name => [parkedApprovalVoidedZh, parkedApprovalVoidedEn].some(copy => {
    const label = (copy.tools as Record<string, string>)[voidedToolKey(name)];
    return !label || [copy.action, '操作', 'Action', name].includes(label);
  }));
}

it('all registered direct file writers have specific bilingual voided labels', () => {
  console.info('registered writers', writers().join(', '));
  expect(missingLabels()).toEqual([]);
  expect(parkedApprovalVoidedZh.tools).toHaveProperty('append', '追加到文件');
  expect(parkedApprovalVoidedEn.tools).toHaveProperty('append', 'Append to file');
});

it('detects a newly registered writer without either translation', () => {
  const registry = getProtocolRegistry();
  const source = registry.getSchemas().find(schema => schema.pathAuthority?.some(rule => rule.kind === 'path'))!;
  const name = 'FixtureExport';
  registry.register({ ...source, name }, async () => { throw new Error('schema only'); });
  try {
    expect(missingLabels()).toContain(name);
  } finally {
    registry.unregister(name);
  }
});
