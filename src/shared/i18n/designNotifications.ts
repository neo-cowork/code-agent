export const designNotificationCopy = {
  zh: {
    autonomyTitle: '设计自动探索待确认',
    canvasTitle: '画布修改待确认',
    canvasBodyFallback: (n: number) => `${n} 项画布修改待你确认`,
  },
  en: {
    autonomyTitle: 'Design exploration needs your approval',
    canvasTitle: 'Canvas edits need your approval',
    canvasBodyFallback: (n: number) => n === 1 ? '1 canvas edit waiting for you' : `${n} canvas edits waiting for you`,
  },
};
