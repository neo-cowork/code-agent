// Rust evaluates this expression in the target webview and calls the returned function.
(({ document, innerWidth }) => (x, y, w, h, caption) => {
  const root = document.createElement('div');
  root.id = 'mark';
  const ring = document.createElement('div');
  const pad = 8;
  ring.style.cssText = `position:fixed;left:${x - pad}px;top:${y - pad}px;width:${w + pad * 2}px;height:${h + pad * 2}px;border:3px solid #f5c16c;border-radius:999px;box-shadow:0 0 0 2px #12251f;pointer-events:none;box-sizing:border-box`;
  const arrow = document.createElement('div');
  arrow.style.cssText = 'position:fixed;width:0;height:0;border-left:10px solid transparent;border-right:10px solid transparent;border-bottom:16px solid #f5c16c;pointer-events:none';
  const label = document.createElement('div');
  label.textContent = caption;
  label.style.cssText = 'position:fixed;max-width:min(280px,80vw);padding:8px 12px;border-radius:12px;background:#12251f;color:#fff;font:600 15px/1.4 system-ui;pointer-events:none';
  root.append(ring, arrow, label);
  document.body.replaceChildren(root);
  const labelWidth = label.offsetWidth;
  const labelHeight = label.offsetHeight;
  const left = Math.max(8, Math.min(x, innerWidth - labelWidth - 8));
  const above = y - labelHeight - 28;
  const labelTop = above < 8 ? y + h + 28 : above;
  label.style.left = left + 'px';
  label.style.top = labelTop + 'px';
  arrow.style.left = (x + w / 2 - 10) + 'px';
  arrow.style.top = (labelTop < y ? labelTop + labelHeight : labelTop - 16) + 'px';
  if (labelTop < y) arrow.style.transform = 'rotate(180deg)';
})(globalThis)
