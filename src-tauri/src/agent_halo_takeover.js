(text, x, y) => {
  const old = document.getElementById('takeover');
  if (text === null) return old?.remove();
  const box = old || document.createElement('div');
  box.id = 'takeover';
  box.style.cssText = 'position:fixed;top:0;left:0;max-width:min(320px,90vw);width:max-content;padding:5px 11px;border-radius:999px;background:#12251f;color:#d1fae5;box-shadow:0 2px 10px #0004;font:500 13px/1.5 system-ui;white-space:nowrap;pointer-events:none;z-index:30';
  box.textContent = text;
  if (!old) document.body.append(box);
  box.style.left = Math.max(8, Math.min(x + 22, innerWidth - box.offsetWidth - 8)) + 'px';
  box.style.top = Math.max(8, y + box.offsetHeight + 32 > innerHeight ? y - box.offsetHeight - 24 : y + 24) + 'px';
}
