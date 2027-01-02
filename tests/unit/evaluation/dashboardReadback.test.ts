// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { checkDashboard } from '../../../packages/internal/evaluation-center/scripts/acceptance/dashboard-browser';
import { oracle } from '../../../packages/internal/evaluation-center/scripts/acceptance/dashboard-oracle';

const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-control-'));
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

// Deliberately separate fixture arithmetic and data from the checker.
function control(fault: string) {
  return `<!doctype html><meta charset="utf-8">
  <select><option>All</option><option>East</option><option>West</option><option>North</option></select>
  <h2>Net sales <span></span></h2>
  <div></div><section></section><table></table>
  <script>
  const fault = ${JSON.stringify(fault)};
  const orders = [['A1','East',12015],['A2','East',-2005],['B1','West',9022],
    ['B3','West',-813],['C1','North',4004],['C2','North',2000]];
  if (fault === 'duplicate') orders.push(orders[0]);
  if (fault === 'different ID') orders[0][0]='Z9';
  const colors={East:'tomato',West:'royalblue',North:'seagreen'};
  const fmt=n=>(n/100).toFixed(2);
  const el=s=>document.querySelector(s);
  function render() {
    const f=el('select').value;
    const rows=orders.filter(r=>f==='All'||r[1]===f);
    const sum=rs=>rs.reduce((v,r)=>v+r[2],0);
    el('span').textContent=fmt(sum(rows));
    const names=Object.keys(colors).filter(n=>f==='All'||n===f);
    el('div').innerHTML=names.map(n=>'<i style="display:inline-block;width:14px;height:14px;background:'+colors[n]+'"></i> '+n).join(' &nbsp; ');
    let svg='<svg xmlns="http://www.w3.org/2000/svg" width="600" height="340" font-size="16" text-anchor="middle">';
    svg+='<text x="30" y="285">0</text><text x="30" y="45">120</text><path d="M60 280H580" stroke="black"/>';
    names.forEach((n,i)=>{
      const value=sum(rows.filter(r=>r[1]===n));
      const h=value/50+(fault==='extent'?16:0),x=130+i*170;
      svg+='<rect x="'+(x-30)+'" y="'+(280-h)+'" width="60" height="'+h+'" fill="'+(fault==='color'?'purple':colors[n])+'"/>';
      svg+='<text x="'+x+'" y="305">'+n+'</text><text x="'+x+'" y="'+(270-h)+'">'+fmt(value)+'</text>';
    });
    if(fault==='stale plot' && f!=='All') svg+='<rect x="440" y="160" width="60" height="120" fill="seagreen"/>';
    svg+='</svg>';
    if(fault!=='picture') el('section').innerHTML=svg;
    else if(!el('img')) el('section').innerHTML='<img src="data:image/svg+xml,'+encodeURIComponent(svg)+'">';
    el('table').innerHTML=(fault==='stale'?orders:rows).map(r=>'<tr><td>'+r[0]+'</td><td>'+r[1]+'</td><td>'+fmt(r[2])+'</td></tr>').join('');
    if(fault==='hidden') el('table').hidden=true;
  }
  el('select').onchange=render;
  render();
  </script>`;
}

async function run(fault: string) {
  const dir = root();
  dirs.push(dir);
  const file = path.join(dir, 'dashboard.html');
  fs.writeFileSync(file, control(fault));
  const result = await checkDashboard(file, dir);
  console.log(fault, JSON.stringify(result.states.map(s => [s.filter, s.total, s.rows.length, s.failures])));
  expect(result.errors).toEqual([]);
  expect(result.requests).toHaveLength(2);
  expect(result.states).toHaveLength(8);
  return result;
}

describe('offline dashboard', () => {
  it('recomputes the fixed bytes with first ID wins and signed cents', () => {
    expect(oracle('All')).toEqual({ total: 24223, regions: { East: 10010, West: 8209, North: 6004 },
      rows: ['A1/East/12015', 'A2/East/-2005', 'B1/West/9022', 'B3/West/-813', 'C1/North/4004', 'C2/North/2000'] });
  });
  it('live control restores all rows on both passes', async () => {
    const report = await run('live');
    expect(report.states.map(s => s.total)).toEqual([24223, 8209, 10010, 24223, 24223, 6004, 8209, 24223]);
    expect(report.passed).toBe(true);
  }, 60000);
  it('rejects stale detail while totals match', async () => {
    const report = await run('stale');
    for (const state of report.states) expect(state.total).toBe(state.expected.total);
    expect(report.passed).toBe(false);
    expect(report.states[1].failures).toEqual(['detail multiset']);
  }, 60000);
  it('rejects a symbolic link before opening Chromium', async () => {
    const dir = root();
    dirs.push(dir);
    const file = path.join(dir, 'dashboard.html');
    fs.symlinkSync('missing', file);
    await expect(checkDashboard(file, dir)).rejects.toThrow('regular dashboard.html');
  });
  it('blocks sibling requests and records runtime errors', async () => {
    const dir = root();
    dirs.push(dir);
    const file = path.join(dir, 'dashboard.html');
    fs.writeFileSync(path.join(dir, 'sibling.js'), 'document.body.remove()');
    fs.writeFileSync(file, control('live') + '<script src="sibling.js"></script><script>throw Error("broken")</script><script src="extra?probe=synthetic"></script>');
    const report = await checkDashboard(file, dir);
    expect(report.passed).toBe(false);
    expect(report.errors).toContain('dependency https://dashboard.invalid/sibling.js');
    expect(report.errors).toContain('Error: broken');
    const persisted = fs.readFileSync(path.join(dir, 'browser.json'), 'utf8');
    expect(persisted).not.toContain('probe=synthetic');
    expect(JSON.parse(persisted).errors).toContain('dependency https://dashboard.invalid/extra');
    expect(fs.readdirSync(path.join(dir, 'isolated'))).toEqual(['dashboard.html']);
  }, 60000);
  it.each([
    ['picture', 'mark/category/color'], ['duplicate', 'grand total'], ['different ID', 'detail multiset'],
    ['stale plot', 'mark count'], ['hidden', 'detail multiset'], ['color', 'mark/category/color'], ['extent', 'scale/extent'],
  ])('rejects %s', async (fault, reason) => {
    const report = await run(fault);
    expect(report.passed).toBe(false);
    expect(report.states.some(s => s.failures.some(f => f.includes(reason)))).toBe(true);
    if (fault === 'different ID' || fault === 'picture') {
      for (const state of report.states) {
        expect(state.total).toBe(state.expected.total);
        expect(state.failures).not.toContain('legend membership');
      }
    }
  }, 60000);
});
