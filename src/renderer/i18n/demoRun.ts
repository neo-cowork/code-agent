const zh = {
  offer: '照学过的步骤做', start: '开始执行', stop: '停止', result: '查看结果',
  notice: '将在独立页面中使用当前登录状态。核对通过的文件会保存到对话文件夹，每次发送前都会请你确认。',
  changed: '步骤已更改，请重新示范。', failedStart: '无法开始，请检查当前网站、对话文件夹和填写的值。',
  busy: '请先结束当前示范、试跑或执行。', running: '正在执行第 {n} 步', completed: '执行完成',
  stopped: '已停止', denied: '已取消这次发送', interrupted: '上次执行中断', failed: '执行未完成',
  partial: '此前的请求已发送，本次未发送', halted: '这一步已停止',
  redirected: '已发送，网站要求跳转，请核实是否收到',
  sent: '已发送', unknown: '可能已经发送，请先核实', rejected: '网站拒绝接收', none: '未发送任何内容',
  title: '确认发送', destination: '发送到', allow: '仅这次发送', deny: '不发送', rows: '{n} 行',
  prior: '相同步骤和输入上次已发送，请确认是否再次发送。', version: '版本',
};
const en: typeof zh = {
  offer: 'Run learned steps', start: 'Start', stop: 'Stop', result: 'View results',
  notice: 'A separate page will use your current sign-in. Checked files go into the conversation folder. Every send needs your approval.',
  changed: 'The steps have changed. Record them again.', failedStart: 'Could not start. Check the site, conversation folder and inputs.',
  busy: 'Finish the current recording, trial or run first.', running: 'Running step {n}', completed: 'Run complete',
  stopped: 'Stopped', denied: 'Send cancelled', interrupted: 'Last run interrupted', failed: 'Run incomplete',
  partial: 'Earlier request sent. This one was cancelled.', halted: 'Stopped at this step',
  redirected: 'Sent. The site requested a redirect. Check that it arrived.',
  sent: 'Sent', unknown: 'May already have been sent. Check before sending again.', rejected: 'Site refused delivery', none: 'Nothing sent',
  title: 'Confirm send', destination: 'Send to', allow: 'Send just this once', deny: 'Don’t send', rows: '{n} rows',
  prior: 'Already sent with the same step and inputs. Check before sending again.', version: 'Version',
};
export const runCopy = (language: string) => language === 'en' ? en : zh;
