import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, Pin, Search } from 'lucide-react';
import { RoleInitialAvatar } from '../../expert/RoleInitialAvatar';
import { useI18n } from '../../../../hooks/useI18n';
import {
  readInputAddSubmenuPrefs,
  recordInputAddSubmenuRecent,
  writeInputAddSubmenuPrefs,
  type InputAddSubmenuPrefs,
  type InputAddSubmenuScope,
} from './inputAddSubmenuPrefs';

export interface InputAddSubmenuItem {
  id: string;
  label: string;
  /** 跟在 label 后的次要信息（专家的职业）；缺省时不占位、不留分隔符 */
  sublabel?: string;
  description?: string;
  selected?: boolean;
  unavailable?: boolean;
}

interface FooterAction {
  label: string;
  onClick: () => void;
}

interface InputAddSubmenuProps {
  scope: InputAddSubmenuScope;
  items: InputAddSubmenuItem[];
  onSelect: (item: InputAddSubmenuItem) => void;
  onDismiss?: () => void;
  footerActions: FooterAction[];
  /** 面板宽度（CSS length）：右探 flyout 固定 300px；overlay 由父级传 min(...) */
  panelWidth?: string;
  maxHeight?: number;
}

/** 输入框「+」菜单的能力二级面板，供专家、技能和连接器共用。 */
export const InputAddSubmenu: React.FC<InputAddSubmenuProps> = ({ scope, items, onSelect, onDismiss, footerActions, maxHeight, panelWidth = '300px' }) => {
  const { t } = useI18n();
  const [keyword, setKeyword] = useState('');
  const [prefs, setPrefs] = useState<InputAddSubmenuPrefs>(() => readInputAddSubmenuPrefs(scope));
  const searchInputRef = useRef<HTMLInputElement>(null);
  const normalizedKeyword = keyword.trim().toLocaleLowerCase();

  useEffect(() => {
    setPrefs(readInputAddSubmenuPrefs(scope));
  }, [scope]);

  useEffect(() => {
    // autoFocus 不带 preventScroll：面板探出可视区时聚焦会推祖先容器横向滚动
    // （overflow-hidden 容器也会改 scrollLeft），把聊天列整体顶出屏幕
    searchInputRef.current?.focus({ preventScroll: true });
  }, []);

  const filteredItems = useMemo(() => {
    const pinnedIds = new Set(prefs.pinnedIds);
    const recentOrder = new Map(prefs.recentIds.map((id, index) => [id, index]));
    const matches = items.map((item, index) => ({
      item,
      index,
      labelMatch: !normalizedKeyword || item.label.toLocaleLowerCase().includes(normalizedKeyword)
        || (scope === 'skills' && item.id.toLocaleLowerCase().includes(normalizedKeyword)),
      descriptionMatch: item.description?.toLocaleLowerCase().includes(normalizedKeyword) ?? false,
      pinned: pinnedIds.has(item.id),
      recentIndex: recentOrder.get(item.id) ?? Number.POSITIVE_INFINITY,
    })).filter((item) => item.labelMatch || item.descriptionMatch);

    return matches
      .sort((left, right) => (
        Number(right.labelMatch) - Number(left.labelMatch)
        || Number(right.pinned) - Number(left.pinned)
        || left.recentIndex - right.recentIndex
        || left.index - right.index
      ))
      .map(({ item }) => item);
  }, [items, normalizedKeyword, prefs, scope]);

  const updatePrefs = (nextPrefs: InputAddSubmenuPrefs) => {
    setPrefs(nextPrefs);
    writeInputAddSubmenuPrefs(scope, nextPrefs);
  };

  const selectItem = (item: InputAddSubmenuItem) => {
    updatePrefs(recordInputAddSubmenuRecent(prefs, item.id));
    onSelect(item);
  };

  const togglePin = (id: string) => {
    const pinnedIds = prefs.pinnedIds.includes(id)
      ? prefs.pinnedIds.filter((pinnedId) => pinnedId !== id)
      : [...prefs.pinnedIds, id];
    updatePrefs({ ...prefs, pinnedIds });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return;
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    event.preventDefault();
    event.stopPropagation();
    event.nativeEvent.stopPropagation();
    onDismiss?.();
  };

  return (
    <div
      onKeyDown={handleKeyDown}
      className={`overflow-hidden rounded-lg border border-zinc-700 bg-zinc-800 shadow-md dark:shadow-2xl ${maxHeight === undefined ? '' : 'flex flex-col'}`}
      style={{ width: panelWidth, maxHeight }}
    >
      <label className="flex items-center gap-2 border-b border-zinc-700/60 px-3 py-2 text-zinc-500">
        <Search className="h-3.5 w-3.5 shrink-0" />
        <input
          ref={searchInputRef}
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          placeholder={t.inputAddMenu.submenuSearchPlaceholder}
          aria-label={t.inputAddMenu.submenuSearchAria}
          className="min-w-0 flex-1 bg-transparent text-xs text-zinc-100 outline-none placeholder:text-zinc-500"
        />
      </label>
      <div className="max-h-[300px] overflow-y-auto py-1">
        {filteredItems.map((item) => {
          const pinned = prefs.pinnedIds.includes(item.id);
          return (
            <div key={item.id} data-testid={`input-add-submenu-item-${item.id}`} className="group flex w-full items-center hover:bg-zinc-700/70">
              <button /* ds-allow:button: 二级面板选择行需承载头像、两行文字和选中状态，Button primitive 的居中按钮形态不适配 */ type="button" onClick={() => selectItem(item)} className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left">
                <RoleInitialAvatar roleId={item.id} name={item.label} className="h-4 w-4 text-[8px]" />
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-baseline gap-1">
                    <span className="shrink-0 text-xs text-zinc-100">{item.label}</span>
                    {item.sublabel && <span className="min-w-0 truncate text-[10px] text-zinc-500">{item.sublabel}</span>}
                  </span>
                  <span className={`block text-[10px] ${item.unavailable ? 'text-badge-warning' : 'truncate text-zinc-500'}`}>
                    {item.description || t.inputAddMenu.submenuNoDescription}
                  </span>
                </span>
                {item.selected && (item.unavailable
                  ? <AlertCircle className="h-3.5 w-3.5 shrink-0 text-badge-warning" aria-label={t.inputAddMenu.selectedUnavailableAria} />
                  : <Check className="h-3.5 w-3.5 shrink-0 text-badge-success" aria-label={t.inputAddMenu.selectedAria} />)}
              </button>
              <button /* ds-allow:button: 每行 pin 是独立的状态切换，避免嵌套在选择行按钮中 */ type="button" aria-label={pinned ? t.inputAddMenu.unpinAria : t.inputAddMenu.pinAria} aria-pressed={pinned} onClick={(event) => { event.stopPropagation(); togglePin(item.id); }} className={`mr-2 shrink-0 rounded p-1 text-zinc-500 transition-colors hover:bg-zinc-600 hover:text-zinc-200 ${pinned ? 'opacity-100 text-badge-info' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'}`}>
                <Pin className={`h-3.5 w-3.5 ${pinned ? 'fill-current' : ''}`} />
              </button>
            </div>
          );
        })}
        {filteredItems.length === 0 && (
          <div className="px-3 py-7 text-center text-xs text-zinc-500">
            {items.length === 0 ? t.inputAddMenu.submenuEmpty : t.inputAddMenu.submenuNoResults}
          </div>
        )}
      </div>
      {footerActions.length > 0 && (
        <div className="border-t border-zinc-700/60 py-1">
          {footerActions.map((action) => (
            <button /* ds-allow:button: 二级面板底部管理入口是完整宽度菜单行，Button primitive 不适配 */
              key={action.label}
              type="button"
              onClick={action.onClick}
              className="w-full px-3 py-2 text-left text-xs text-badge-info hover:bg-zinc-700/70"
            >
              {action.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
