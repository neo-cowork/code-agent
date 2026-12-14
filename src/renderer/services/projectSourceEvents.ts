// 项目设置对话框保存成功后的广播。侧栏用保存回来的详情就地更新同一项目的主文件夹与「文件夹已不存在」提示，
// 不管对话框是从侧栏还是聊天卡片打开的；侧栏自己的「重新选择文件夹」仍走 SidebarMissingFolder。
import type { ProjectDetail } from '@shared/contract/project';

type ProjectSourcesSavedListener = (detail: ProjectDetail) => void;

const listeners = new Set<ProjectSourcesSavedListener>();

export function subscribeProjectSourcesSaved(listener: ProjectSourcesSavedListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyProjectSourcesSaved(detail: ProjectDetail): void {
  for (const listener of listeners) {
    listener(detail);
  }
}
