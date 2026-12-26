// ============================================================================
// DirectoryPickerModal - First-time working directory selection modal
// Reuses directory tree logic from WorkingDirectoryPicker
// ============================================================================

import React, { useState, useCallback, useEffect } from 'react';
import {
  Folder,
  FolderOpen,
  ChevronRight,
  ChevronDown,
  Loader2,
  RefreshCw,
  FolderTree,
  X,
} from 'lucide-react';
import { useLocalBridgeStore } from '../../../stores/localBridgeStore';
import { useI18n } from '../../../hooks/useI18n';
import { Button, IconButton, Modal } from '../../primitives';
import {
  invokeLocalBridgeTool,
  readBridgeDirectoryEntries,
  readBridgeHomeDir,
} from '../../../utils/localBridgeToolResponse';

// ============================================================================
// Types
// ============================================================================

interface DirectoryPickerModalProps {
  isOpen: boolean;
  onSelect: (directory: string) => void;
  onClose: () => void;
}

interface DirNode {
  name: string;
  path: string;
  children: DirNode[] | null;
  isLoading: boolean;
  isExpanded: boolean;
}

// ============================================================================
// Component
// ============================================================================

export const DirectoryPickerModal: React.FC<DirectoryPickerModalProps> = ({
  isOpen,
  onSelect,
  onClose,
}) => {
  const { t, language } = useI18n();
  const { token, setWorkingDirectory } = useLocalBridgeStore();
  const [homeDir, setHomeDir] = useState<string | null>(null);
  const [tree, setTree] = useState<DirNode[]>([]);
  const [isLoadingHome, setIsLoadingHome] = useState(false);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);

  const invokeToolOnBridge = useCallback(
    async (tool: string, params: Record<string, unknown>) => invokeLocalBridgeTool(token, tool, params, language),
    [language, token]
  );

  const fetchHomeDir = useCallback(async () => {
    setIsLoadingHome(true);
    try {
      const data = await invokeToolOnBridge('system_info', {});
      const home = readBridgeHomeDir(data);
      setHomeDir(home);
      return home;
    } catch {
      setHomeDir('/');
      return '/';
    } finally {
      setIsLoadingHome(false);
    }
  }, [invokeToolOnBridge]);

  const fetchDirectory = useCallback(
    async (path: string): Promise<DirNode[]> => {
      try {
        const data = await invokeToolOnBridge('directory_list', { path });
        const entries = readBridgeDirectoryEntries(data);
        return entries
          .filter((e) => e.isDirectory)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((e) => ({
            name: e.name,
            path: e.path,
            children: null,
            isLoading: false,
            isExpanded: false,
          }));
      } catch {
        return [];
      }
    },
    [invokeToolOnBridge]
  );

  // Load initial tree when modal opens
  useEffect(() => {
    if (!isOpen) return;
    const init = async () => {
      const home = homeDir || (await fetchHomeDir());
      const children = await fetchDirectory(home);
      setTree(children);
    };
    init();
    // Reset selection on open
    setSelectedPath(null);
  }, [isOpen]);

  const toggleExpand = async (path: string) => {
    const updateNodes = async (nodes: DirNode[]): Promise<DirNode[]> => {
      return Promise.all(
        nodes.map(async (node) => {
          if (node.path === path) {
            if (node.isExpanded) {
              return { ...node, isExpanded: false };
            }
            if (node.children === null) {
              const children = await fetchDirectory(node.path);
              return { ...node, isExpanded: true, children };
            }
            return { ...node, isExpanded: true };
          }
          if (node.children) {
            return { ...node, children: await updateNodes(node.children) };
          }
          return node;
        })
      );
    };
    setTree(await updateNodes(tree));
  };

  const handleRefresh = async () => {
    const home = homeDir || (await fetchHomeDir());
    const children = await fetchDirectory(home);
    setTree(children);
  };

  const handleConfirm = () => {
    if (selectedPath) {
      setWorkingDirectory(selectedPath);
      onSelect(selectedPath);
    }
  };

  const renderNode = (node: DirNode, depth: number = 0) => (
    <div key={node.path}>
      <button
        onClick={() => {
          setSelectedPath(node.path);
          toggleExpand(node.path);
        }}
        className={`w-full flex items-center gap-1.5 px-2 py-1.5 text-left text-sm rounded transition-colors ${
          selectedPath === node.path
            ? 'bg-indigo-500/20 text-badge-accent'
            : 'text-zinc-300 hover:bg-zinc-700/50'
        }`}
        style={{ paddingLeft: `${depth * 16 + 12}px` }}
      >
        {node.isExpanded ? (
          <ChevronDown className="w-3 h-3 text-zinc-500 flex-shrink-0" />
        ) : (
          <ChevronRight className="w-3 h-3 text-zinc-500 flex-shrink-0" />
        )}
        {node.isExpanded ? (
          <FolderOpen className="w-4 h-4 text-badge-warning flex-shrink-0" />
        ) : (
          <Folder className="w-4 h-4 text-zinc-400 flex-shrink-0" />
        )}
        <span className="truncate">{node.name}</span>
      </button>
      {node.isExpanded && node.children && (
        <div>
          {node.children.length === 0 ? (
            <div
              className="text-xs text-zinc-500 py-1"
              style={{ paddingLeft: `${(depth + 1) * 16 + 12}px` }}
            >
              {t.directoryPicker.empty}
            </div>
          ) : (
            node.children.map((child) => renderNode(child, depth + 1))
          )}
        </div>
      )}
    </div>
  );

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t.directoryPicker.title}
      size="md"
      header={
        <>
          <FolderTree className="w-5 h-5 text-badge-accent shrink-0" />
          <h2 className="flex-1 text-base font-medium text-zinc-200">
            {t.directoryPicker.title}
          </h2>
          <IconButton
            variant="default"
            size="md"
            icon={<RefreshCw className="w-4 h-4" />}
            aria-label={t.directoryPicker.refreshFolders}
            title={t.livePreview.refresh}
            onClick={handleRefresh}
          />
          <IconButton
            variant="default"
            size="md"
            icon={<X className="w-4 h-4" />}
            aria-label={t.common.close}
            onClick={onClose}
          />
        </>
      }
      footer={
        <>
          <Button size="sm" variant="ghost" onClick={onClose}>
            {t.common.cancel}
          </Button>
          <Button
            size="sm"
            variant="primary"
            onClick={handleConfirm}
            disabled={!selectedPath}
          >
            {t.common.confirm}
          </Button>
        </>
      }
    >
      {/* Description */}
      <p className="text-xs text-zinc-400 leading-relaxed mb-3">
        {t.directoryPicker.intro}
      </p>

      {/* Directory Tree */}
      <div className="max-h-72 overflow-y-auto">
        {isLoadingHome ? (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="w-5 h-5 animate-spin text-zinc-400" />
            <span className="ml-2 text-sm text-zinc-400">
              {t.directoryPicker.connecting}
            </span>
          </div>
        ) : tree.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-8 text-zinc-500">
            <Folder className="w-8 h-8 mb-2 opacity-50" />
            <span className="text-sm">{t.directoryPicker.unavailable}</span>
            <span className="text-xs mt-1">{t.directoryPicker.checkBridge}</span>
          </div>
        ) : (
          tree.map((node) => renderNode(node))
        )}
      </div>

      {/* Selected path display */}
      {selectedPath && (
        <div className="mt-3 px-3 py-2 rounded-lg bg-zinc-800 border border-zinc-700">
          <span className="text-xs text-zinc-500">{t.directoryPicker.selected}</span>
          <div className="text-sm text-badge-accent font-mono truncate mt-0.5">
            {selectedPath}
          </div>
        </div>
      )}
    </Modal>
  );
};
