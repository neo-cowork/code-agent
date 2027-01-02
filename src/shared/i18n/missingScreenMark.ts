const positions = new Map([
  ['upper left', '左上方'], ['upper center', '上方中央'], ['upper right', '右上方'],
  ['left', '左侧'], ['center', '中央'], ['right', '右侧'],
  ['lower left', '左下方'], ['lower center', '下方中央'], ['lower right', '右下方'],
]);

export function missingScreenMarkText(locale: 'zh' | 'en', noInput: boolean, position?: string, name?: string) {
  const zh = locale === 'zh';
  const lead = zh ? '屏幕上的标记没有显示出来。' : 'The mark did not appear on your screen.';
  const menu = position === 'menu';
  const location = position && positions.get(position);
  if (!menu && !location) return lead;

  const target = name ? (zh ? `「${name}」` : `“${name}”`)
    : (zh ? (menu ? '对应的菜单' : '目标控件') : (menu ? 'the menu' : 'the control'));
  const directions = menu
    ? (zh ? `请在屏幕顶部的菜单栏中打开${target}，在里面找到所需的菜单项。`
      : ` Open ${target} in the menu bar at the top of the screen and find the item inside.`)
    : (zh ? `请在窗口${location}找到${target}，自己点一下。`
      : ` Find ${target} in the ${position} of the window and click it yourself.`);
  const untouched = zh ? 'Neo 没有点击，也没有移动鼠标。' : ' Neo did not click or move the mouse.';
  return lead + directions + (noInput ? untouched : '');
}
