// A batch lives on one executor. Reserve one output before each n=1 request.
// Exclusive creation also counts interrupted requests with an unknown bill.
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Limits {
  batch: string;
  model: string;
  maxFen: number;
  maxImages: number;
  unitFen: number;
}

export function reserve(root: string, grant: Limits, model: string, priceCny: number) {
  const { batch, maxFen, maxImages, unitFen } = grant;
  if (!/^[a-zA-Z0-9-]{1,96}$/.test(batch) || !model || grant.model !== model ||
      ![maxFen, maxImages, unitFen].every(n => Number.isSafeInteger(n) && n > 0) ||
      priceCny !== unitFen / 100) throw new Error('Unknown price or missing approval');
  const count = Math.min(maxImages, Math.floor(maxFen / unitFen));
  if (!count) throw new Error('Batch exhausted');
  const dir = join(root, batch);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const approval = join(dir, 'limits.json');
  const contract = JSON.stringify({ batch, model, maxFen, maxImages, unitFen });
  function create(path: string, content: string) {
    try {
      writeFileSync(path, content, { flag: 'wx', mode: 0o600, flush: true });
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw err;
    }
  }
  if (!create(approval, contract) && readFileSync(approval, 'utf8') !== contract) {
    throw new Error('Approval mismatch');
  }
  for (let index = 1; index <= count; index++) {
    if (create(join(dir, index + '.reserved'), contract)) {
      return { index, reservedFen: index * unitFen, dir };
    }
  }
  throw new Error('Batch exhausted');
}
