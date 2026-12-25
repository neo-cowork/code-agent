// ============================================================================
// CaptureAddDialog - 手动添加知识条目对话框
// ============================================================================

import React, { useState, useCallback } from 'react';
import { Modal, Button } from '../../primitives';
import { useCaptureStore } from '../../../stores/captureStore';
import { useI18n } from '../../../hooks/useI18n';
import { captureCopy } from '../../../i18n/captureCopy';

export const CaptureAddDialog: React.FC = () => {
  const { isAddDialogOpen, setAddDialogOpen, captureItem } = useCaptureStore();
  const { t, language } = useI18n();
  const copy = captureCopy[language].addDialog;
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [tags, setTags] = useState('');
  const [url, setUrl] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSubmit = useCallback(async () => {
    if (!title.trim() || !content.trim()) return;

    setIsSubmitting(true);
    try {
      const tagList = tags.split(',').map(t => t.trim()).filter(Boolean);
      const success = await captureItem({
        title: title.trim(),
        content: content.trim(),
        url: url.trim() || undefined,
        source: 'manual',
        tags: tagList,
      });
      if (success) {
        setTitle('');
        setContent('');
        setTags('');
        setUrl('');
        setAddDialogOpen(false);
      }
    } finally {
      setIsSubmitting(false);
    }
  }, [title, content, tags, url, captureItem, setAddDialogOpen]);

  return (
    <Modal
      isOpen={isAddDialogOpen}
      onClose={() => setAddDialogOpen(false)}
      title={copy.title}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={() => setAddDialogOpen(false)}>
            {t.common.cancel}
          </Button>
          <Button
            variant="primary"
            onClick={handleSubmit}
            loading={isSubmitting}
            disabled={!title.trim() || !content.trim()}
          >
            {copy.submitButton}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
          <div>
            <label className="block text-xs text-zinc-400 mb-1">{copy.fieldTitle}</label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={copy.titlePlaceholder}
              className="w-full px-3 py-1.5 text-sm bg-zinc-800 border border-zinc-700 rounded-md text-zinc-200 placeholder-zinc-500 focus:outline-hidden focus:border-badge-info"
              autoFocus
            />
          </div>

          <div>
            <label className="block text-xs text-zinc-400 mb-1">{copy.fieldContent}</label>
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder={copy.contentPlaceholder}
              rows={6}
              className="w-full px-3 py-1.5 text-sm bg-zinc-800 border border-zinc-700 rounded-md text-zinc-200 placeholder-zinc-500 focus:outline-hidden focus:border-badge-info resize-none"
            />
          </div>

          <div>
            <label className="block text-xs text-zinc-400 mb-1">{copy.fieldTags}</label>
            <input
              type="text"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder={copy.tagsPlaceholder}
              className="w-full px-3 py-1.5 text-sm bg-zinc-800 border border-zinc-700 rounded-md text-zinc-200 placeholder-zinc-500 focus:outline-hidden focus:border-badge-info"
            />
          </div>

          <div>
            <label className="block text-xs text-zinc-400 mb-1">{copy.fieldUrl}</label>
            <input
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://..."
              className="w-full px-3 py-1.5 text-sm bg-zinc-800 border border-zinc-700 rounded-md text-zinc-200 placeholder-zinc-500 focus:outline-hidden focus:border-badge-info"
            />
          </div>
        </div>
    </Modal>
  );
};
