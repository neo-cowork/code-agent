import { describe, expect, it } from 'vitest';
import { resolveAgentDisplayNames } from '../../../src/host/agent/resolveAgentDisplayNames';
import { resolveSpawnDisplayArgs } from '../../../src/host/agent/spawnDisplayNamePolicy';

describe('resolveAgentDisplayNames (A4)', () => {
  it('falls back to distinct role labels for Han and mixed names on an English team request', () => {
    const agents = [
      { role: 'explore', task: 'Compare the options', name: '费用核算' },
      { role: 'explore', task: 'Read the notes', name: 'Explore-费用汇总' },
    ];
    const args = { parallel: true, agents };
    const projected = resolveSpawnDisplayArgs('spawn_agent', args, 'Please compare the options and read the travel notes.');
    expect(projected).toEqual({ parallel: true, agents: [
      { role: 'explore', task: 'Compare the options' },
      { role: 'explore', task: 'Read the notes' },
    ] });
    expect(resolveAgentDisplayNames(projected.agents as typeof agents)).toEqual(['explore-1', 'explore-2']);
    expect(agents[0]?.name).toBe('费用核算');
  });

  it.each([
    'Please call the assistant 费用核算 and review the trip costs.',
    '请让协作助手计算这次旅行的所有费用。',
  ])('keeps the explicit name for %s', (prompt) => {
    const args = { role: 'explore', name: '费用核算', task: 'Review the costs', run_in_background: true };
    expect(resolveSpawnDisplayArgs('spawn_agent', args, prompt)).toBe(args);
  });

  it('omits only the incompatible name on a single-helper alias call', () => {
    const args = { role: 'explore', name: '费用核算', task: 'Review the costs', run_in_background: true };
    expect(resolveSpawnDisplayArgs('AgentSpawn', args, 'Please review the trip costs in the background.')).toEqual({
      role: 'explore', task: 'Review the costs', run_in_background: true,
    });
  });

  it('uses model-provided name when present', () => {
    expect(
      resolveAgentDisplayNames([
        { role: '溯真', name: '溯真-权威资料' },
        { role: '溯真', name: '溯真-行业研究' },
      ]),
    ).toEqual(['溯真-权威资料', '溯真-行业研究']);
  });

  it('suffixes duplicate roles when name is omitted', () => {
    expect(
      resolveAgentDisplayNames([
        { role: '溯真' },
        { role: '溯真' },
      ]),
    ).toEqual(['溯真-1', '溯真-2']);
  });

  it('keeps bare role when name is omitted and role is unique', () => {
    expect(
      resolveAgentDisplayNames([
        { role: '溯真' },
        { role: '青禾' },
      ]),
    ).toEqual(['溯真', '青禾']);
  });

  it('trims provided names and still auto-suffixes others without names', () => {
    expect(
      resolveAgentDisplayNames([
        { role: '溯真', name: '  权威侧  ' },
        { role: '溯真' },
        { role: '溯真' },
      ]),
    ).toEqual(['权威侧', '溯真-1', '溯真-2']);
  });
});
