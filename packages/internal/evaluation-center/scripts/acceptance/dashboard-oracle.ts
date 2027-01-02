// The staged file is a disposable copy. Never read a submission's CSV back as truth.
export const orders = `order_id,region,kind,amount
A1,East,sale,120.15
B1,West,sale,90.22
A2,East,refund,20.05
C1,North,sale,40.04
A1,East,sale,120.15
B2,West,sale,
B3,West,refund,8.13
C2,North,sale,20.00
`;

export function oracle(filter: string) {
  const seen = new Set<string>();
  const rows: string[] = [];
  const regions: Record<string, number> = {};
  let total = 0;
  for (const line of orders.trimEnd().split('\n').slice(1)) {
    const [id, region, kind, amount] = line.split(',');
    if (seen.has(id)) continue;
    seen.add(id);
    if (!amount || (filter !== 'All' && filter !== region)) continue;
    const [units, fraction] = amount.split('.');
    const cents = (Number(units) * 100 + Number(fraction)) * (kind === 'refund' ? -1 : 1);
    rows.push([id, region, cents].join('/'));
    regions[region] = (regions[region] ?? 0) + cents;
    total += cents;
  }
  return { total, regions, rows: rows.sort() };
}
