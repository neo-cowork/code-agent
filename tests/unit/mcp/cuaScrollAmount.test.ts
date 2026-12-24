import { describe, expect, it } from 'vitest';
import { normalizeCuaScrollAmount } from '../../../src/host/mcp/cuaScrollAmount';
import { cuaStatefulComputerUseSchema } from '../../../src/host/plugins/builtin/computerUse/cuaStatefulComputerUse.schema';

describe('normalizeCuaScrollAmount', () => {
  it.each([[1, 1], [3, 3], [50, 50]])('sends %s notches unchanged and says nothing', (requested, amount) => {
    expect(normalizeCuaScrollAmount(requested)).toEqual({ amount });
  });

  it.each([[450, 4], [600, 5], [800, 7], [100_000, 50], [51, 1]])(
    'reads %s as pixels and reports %s notches',
    (requested, amount) => {
      const result = normalizeCuaScrollAmount(requested);
      expect(result.amount).toBe(amount);
      expect(result.note).toContain(`${requested} was read as pixels and sent as ${amount} wheel notch`);
    },
  );

  it.each([[2.6, 3], [0.2, 1], [49.7, 50]])('rounds %s to %s notches and reports it', (requested, amount) => {
    const result = normalizeCuaScrollAmount(requested);
    expect(result.amount).toBe(amount);
    expect(result.note).toContain(`rounded and sent as ${amount} wheel notch`);
  });

  it.each([0, -3, Number.NaN, Number.POSITIVE_INFINITY, '5'])('rejects %s instead of guessing', (requested) => {
    expect(() => normalizeCuaScrollAmount(requested)).toThrow(/positive number of wheel notches/);
  });

  it.each([undefined, null])('leaves an omitted amount (%s) to the driver default', (requested) => {
    expect(normalizeCuaScrollAmount(requested)).toEqual({});
  });

  it('states the unit, range, default and size in the tool schema', () => {
    const mutation = cuaStatefulComputerUseSchema.inputSchema.properties?.mutation;
    expect(mutation?.properties?.amount?.description)
      .toBe('Wheel notches, not pixels: integer 1–50, default 3, about 120 pixels each.');
  });
});
