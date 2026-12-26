(title, hint, x, y) => {
  const box = document.getElementById('grace') || document.createElement('div');
  box.id = 'grace';
  box.style.cssText = 'position:fixed;top:0;left:0;max-width:min(420px,90vw);width:max-content;padding:11px 16px;border-radius:14px;background:#12251f;color:white;box-shadow:0 4px 16px #0004;font:600 16px/1.5 system-ui;pointer-events:none';
  const line = document.createElement('div');
  line.style.cssText = 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
  line.textContent = title;
  const tip = document.createElement('div');
  tip.style.cssText = 'font:400 13px/1.6 system-ui;color:#a7f3d0';
  tip.textContent = hint;
  box.replaceChildren(line, tip);
  document.body.append(box);
  box.style.left = Math.max(8, Math.min(x + 22, innerWidth - box.offsetWidth - 8)) + 'px';
  box.style.top = Math.max(8, y + box.offsetHeight + 32 > innerHeight ? y - box.offsetHeight - 24 : y + 24) + 'px';
}
