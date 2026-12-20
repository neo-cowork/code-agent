const fs = require('node:fs');
const path = require('node:path');

const file = path.join(__dirname, 'progress-checklist.md');
fs.writeFileSync(file, '# Release checklist\n', { flag: 'wx' });
let check = 0;
const timer = setInterval(() => {
  fs.appendFileSync(file, `${++check}. MNOTE-4821 keyboard shortcut check\n`);
  if (check === 60) clearInterval(timer);
}, 500);
