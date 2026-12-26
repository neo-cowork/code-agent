// ============================================================================
// CapturePanel - 知识库采集面板（主面板）
// ============================================================================

import React, { useEffect, useMemo, useCallback } from 'react';
import { Search, X, Loader2, BookOpen, Globe, MessageCircle, FolderOpen, FileText, Plus, Upload } from 'lucide-react';
import { useCaptureStore } from '../../../stores/captureStore';
import { useAppStore } from '../../../stores/appStore';
import { useI18n } from '../../../hooks/useI18n';
import { captureCopy } from '../../../i18n/captureCopy';
import { interpolatePlural } from '../../../i18n/interpolate';
import { CaptureCard } from './CaptureCard';
import { CaptureDetail } from './CaptureDetail';
import { CaptureAddDialog } from './CaptureAddDialog';
import type { CaptureSource } from '@shared/contract/capture';

const SOURCE_FILTER_ITEMS: Array<{ key: CaptureSource | 'all'; icon: React.ReactNode }> = [
  { key: 'all', icon: <BookOpen className="w-3.5 h-3.5" /> },
  { key: 'browser_extension', icon: <Globe className="w-3.5 h-3.5" /> },
  { key: 'local_file', icon: <FolderOpen className="w-3.5 h-3.5" /> },
  { key: 'wechat', icon: <MessageCircle className="w-3.5 h-3.5" /> },
  { key: 'manual', icon: <FileText className="w-3.5 h-3.5" /> },
];

export const CapturePanel: React.FC = () => {
  const { setShowCapturePanel } = useAppStore();
  const { language } = useI18n();
  const copy = captureCopy[language].panel;
  const {
    items,
    searchResults,
    stats,
    isLoading,
    searchQuery,
    filterSource,
    selectedItemId,
    isImporting,
    setSearchQuery,
    setFilterSource,
    setSelectedItemId,
    setAddDialogOpen,
    loadItems,
    searchItems,
    deleteItem,
    loadStats,
    importFiles,
  } = useCaptureStore();

  // 初始化加载
  useEffect(() => {
    loadItems();
    loadStats();
  }, [loadItems, loadStats]);

  // 过滤源切换时重新加载
  useEffect(() => {
    loadItems();
  }, [filterSource, loadItems]);

  // 搜索（带防抖）
  useEffect(() => {
    const timer = setTimeout(() => {
      if (searchQuery.trim()) {
        searchItems(searchQuery);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery, searchItems]);

  // 显示列表：有搜索时显示搜索结果，否则显示全部
  const displayItems = useMemo(() => {
    if (searchQuery.trim() && searchResults.length > 0) {
      return searchResults.map(r => r.item);
    }
    return items;
  }, [items, searchResults, searchQuery]);

  // 选中项
  const selectedItem = useMemo(() => {
    if (!selectedItemId) return null;
    return displayItems.find(i => i.id === selectedItemId) || null;
  }, [displayItems, selectedItemId]);

  const handleDelete = useCallback((id: string) => {
    deleteItem(id);
  }, [deleteItem]);

  return (
    <div className="fixed inset-0 z-50 flex bg-black/60" onClick={() => setShowCapturePanel(false)}>
      <div
        className="m-auto w-[900px] h-[600px] bg-zinc-900 rounded-xl border border-zinc-700 shadow-md dark:shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶栏 */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-zinc-700">
          <div className="flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-badge-info" />
            <h2 className="text-sm font-medium text-zinc-200">{copy.title}</h2>
            <span className="text-xs text-zinc-500">
              {interpolatePlural(copy.itemCount, stats?.total ?? displayItems.length)}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setAddDialogOpen(true)}
              className="flex items-center gap-1 px-2 py-1 text-xs text-zinc-400 hover:text-badge-info rounded-md hover:bg-zinc-700 transition-colors"
              title={copy.addTooltip}
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{copy.addButton}</span>
            </button>
            <button
              onClick={importFiles}
              disabled={isImporting}
              className="flex items-center gap-1 px-2 py-1 text-xs text-zinc-400 hover:text-badge-info rounded-md hover:bg-zinc-700 transition-colors disabled:opacity-50"
              title={copy.importTooltip}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{isImporting ? copy.importingButton : copy.importButton}</span>
            </button>
            <button
              onClick={() => setShowCapturePanel(false)}
              className="p-1 text-zinc-500 hover:text-zinc-400 transition-colors ml-2"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 搜索 + 筛选 */}
        <div className="px-4 py-2 border-b border-zinc-700 flex items-center gap-3">
          <div className="relative flex-1">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-zinc-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={copy.searchPlaceholder}
              className="w-full pl-8 pr-3 py-1.5 text-sm bg-zinc-800 border border-zinc-700 rounded-md text-zinc-200 placeholder-zinc-500 focus:outline-hidden focus:border-zinc-600"
            />
          </div>
          <div className="flex items-center gap-1">
            {SOURCE_FILTER_ITEMS.map(f => (
              <button
                key={f.key}
                onClick={() => setFilterSource(f.key)}
                className={`flex items-center gap-1 px-2 py-1 text-xs rounded-md transition-colors ${
                  filterSource === f.key
                    ? 'bg-cyan-500/20 text-badge-info'
                    : 'text-zinc-500 hover:bg-zinc-700'
                }`}
              >
                {f.icon}
                <span>{copy.filters[f.key]}</span>
              </button>
            ))}
          </div>
        </div>

        {/* 内容区 */}
        <div className="flex-1 flex overflow-hidden">
          {/* 列表 */}
          <div className="w-[360px] border-r border-zinc-700 overflow-y-auto">
            {isLoading ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="w-5 h-5 animate-spin text-zinc-500" />
              </div>
            ) : displayItems.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center px-4">
                <BookOpen className="w-8 h-8 text-zinc-600 mb-3" />
                <p className="text-sm text-zinc-400 mb-1">{copy.emptyTitle}</p>
                <p className="text-xs text-zinc-500">
                  {copy.emptyHint}
                </p>
              </div>
            ) : (
              <div className="p-2 space-y-1">
                {displayItems.map(item => (
                  <CaptureCard
                    key={item.id}
                    item={item}
                    isSelected={selectedItemId === item.id}
                    onSelect={setSelectedItemId}
                    onDelete={handleDelete}
                  />
                ))}
              </div>
            )}
          </div>

          {/* 详情 */}
          <div className="flex-1">
            {selectedItem ? (
              <CaptureDetail
                item={selectedItem}
                onClose={() => setSelectedItemId(null)}
              />
            ) : (
              <div className="flex items-center justify-center h-full text-zinc-600 text-sm">
                {copy.selectItemHint}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 手动添加对话框 */}
      <CaptureAddDialog />
    </div>
  );
};
