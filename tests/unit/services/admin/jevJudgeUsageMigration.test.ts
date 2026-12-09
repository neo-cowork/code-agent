// N-JEV-NEO-KEY-FU2：admin 只读策略迁移的静态契约。
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const sql = readFileSync(
  path.resolve(process.cwd(), 'supabase/migrations/20261103000000_jev_judge_usage_admin_read.sql'),
  'utf8',
);
const code = sql
  .split('\n')
  .filter((l) => !l.trim().startsWith('--'))
  .join('\n');

describe('jev judge usage admin-read migration', () => {
  it('creates admin-only SELECT policies on both usage tables', () => {
    for (const table of ['jev_judge_user_usage', 'jev_judge_global_usage']) {
      expect(code).toMatch(new RegExp(`DROP POLICY IF EXISTS "[^"]+" ON public\\.${table};`, 'u'));
      expect(code).toMatch(
        new RegExp(
          `CREATE POLICY "[^"]+" ON public\\.${table}\\s+FOR SELECT USING \\(public\\.is_code_agent_admin\\(\\)\\);`,
          'u',
        ),
      );
    }
  });

  it('has exactly two policies, none for writes, ALL, or non-admins', () => {
    expect(code.match(/CREATE POLICY/gu)).toHaveLength(2);
    expect(code).not.toMatch(/FOR\s+(INSERT|UPDATE|DELETE|ALL)\b/iu);
    expect(code).not.toMatch(/\bTO\s+(authenticated|anon|public)\b/iu);
    expect(code.match(/USING \(([^)]*\(\))\)/gu)).toEqual([
      'USING (public.is_code_agent_admin())',
      'USING (public.is_code_agent_admin())',
    ]);
  });

  it('does not touch the view, tables or consume function', () => {
    expect(code).not.toMatch(/CREATE (OR REPLACE )?(VIEW|TABLE|FUNCTION)|ALTER TABLE/iu);
  });
});
