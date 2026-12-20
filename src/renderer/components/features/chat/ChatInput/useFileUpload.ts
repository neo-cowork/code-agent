// ============================================================================
// useFileUpload - 文件上传处理 Hook
// ============================================================================

import { useCallback } from 'react';
import { MAX_FOLDER_PATH_UPLOADS, MAX_FOLDER_BATCH_BODY_SIZE } from '../../../../../shared/constants/chatUploads';
import type { MessageAttachment } from '../../../../../shared/contract';
import {
  MAX_FILE_SIZE,
  MAX_FOLDER_FILES,
  getFileCategory,
  readDirectoryEntry,
  generateAttachmentId,
} from './utils';
import { toast } from '../../../../hooks/useToast';
import { createLogger } from '../../../../utils/logger';
import ipcService from '../../../../services/ipcService';
import { buildArchiveManifest, buildPresentationSummary } from './attachmentSummaries';
import { UploadFailureError, uploadFailureMessage } from '../../../../utils/httpFailureMessage';
import { useI18n } from '../../../../hooks/useI18n';
import { validateImage } from './validateImage';
import { formatFileSize } from './formatFileSize';
import { useComposerRejectedUploadsStore } from '../../../../stores/composerRejectedUploadsStore';
import { interpolatePlural } from '../../../../i18n/interpolate';

const logger = createLogger('useFileUpload');

function readFileAsDataUrl(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => resolve(e.target?.result as string);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

// 上传后才被拒的附件：把刚写入的临时副本清掉（原生桥没有该方法，不会误删用户真实文件）
function discardRejectedUpload(filePath: string | undefined): void {
  if (!filePath) return;
  const discard = ipcService.discardUploadedFiles;
  if (!discard) return;
  void discard([filePath]).catch((e: unknown) => {
    logger.warn('discard rejected upload failed', { error: e });
  });
}

/**
 * 文件上传处理 Hook
 * 处理单个文件和文件夹的上传逻辑
 */
export function useFileUpload() {
  const { t, language: uiLanguage } = useI18n();
  const showToast = toast.show;

  // 处理单个文件
  const processFile = useCallback(async (file: File): Promise<MessageAttachment | null> => {
    const { category, language } = getFileCategory(file);
    const id = generateAttachmentId();
    const relativePath = (file as File & { relativePath?: string }).relativePath;
    const displayName = relativePath || file.name;

    // 非 PDF 超限：先拒绝再上传，避免服务端留下注定无用的副本
    if (category !== 'pdf' && file.size > MAX_FILE_SIZE) {
      logger.warn('File is too large (max 10MB)', { fileName: file.name, size: file.size });
      useComposerRejectedUploadsStore.getState().add({ name: displayName, size: file.size });
      showToast('warning', t.chatInput.uploadFileTooLarge.replace('{name}', file.name).replace('{size}', formatFileSize(file.size)));
      return null;
    }

    let filePath: string | undefined;
    // On the web getPathForFile uploads a temporary copy. Validate before that request.
    const imageData = category === 'image' ? await readFileAsDataUrl(file) : null;
    if (category === 'image' && (!imageData || !await validateImage(file, imageData))) {
      const message = imageData ? t.chatInput.uploadImageInvalid : t.chatInput.uploadImageFailed;
      showToast('error', message.replace('{name}', () => file.name));
      discardRejectedUpload(filePath);
      return null;
    }

    let pathFailure: unknown;
    try {
      filePath = await ipcService.getPathForFile(file);
    } catch (e) {
      pathFailure = e;
      logger.warn('processFile - failed to get path', { error: e });
    }

    if (imageData) {
      return {
        id, type: 'image', category: 'image', name: displayName, size: file.size,
        mimeType: file.type, data: imageData, thumbnail: imageData, path: filePath,
      };
    }

    // PDF / Word / Excel 只能靠服务端路径抽正文；没有路径又没有本地兜底，直说原因，不塞乱码附件
    const needsServerPath = category === 'pdf' || category === 'excel'
      || (category === 'document' && file.name.toLowerCase().endsWith('.docx'));
    if (pathFailure !== undefined && needsServerPath) {
      const reason = pathFailure instanceof UploadFailureError
        ? pathFailure.userMessage
        : uploadFailureMessage({ status: 0, language: uiLanguage });
      showToast('error', t.chatInput.uploadServerFailed.replace('{name}', displayName).replace('{reason}', reason));
      return null;
    }

    // PDF 大文件只传路径，不受 MAX_FILE_SIZE 限制
    if (category === 'pdf' && filePath) {
      try {
        const result = await ipcService.extractPdfText(filePath);
        if (result) {
          return {
            id, type: 'file', category: 'pdf', name: displayName, size: file.size,
            mimeType: 'application/pdf', data: result.text, pageCount: result.pageCount, path: filePath,
          };
        }
      } catch (e) {
        logger.warn('PDF extraction failed', { error: e });
      }
      showToast('error', t.chatInput.uploadPdfFailed.replace('{name}', file.name));
      discardRejectedUpload(filePath);
      return null;
    }

    // 仅剩 PDF 没拿到路径的情形会走到这里
    if (file.size > MAX_FILE_SIZE) {
      logger.warn('File is too large (max 10MB)', { fileName: file.name, size: file.size });
      useComposerRejectedUploadsStore.getState().add({ name: displayName, size: file.size });
      showToast('warning', t.chatInput.uploadFileTooLarge.replace('{name}', file.name).replace('{size}', formatFileSize(file.size)));
      discardRejectedUpload(filePath);
      return null;
    }

    // Word (.docx) 文件处理
    if (category === 'document' && filePath && file.name.toLowerCase().endsWith('.docx')) {
      try {
        const result = await ipcService.extractDocxHtml(filePath);
        if (result) {
          const docxJson = JSON.stringify({
            title: file.name.replace(/\.docx$/i, ''),
            paragraphs: result.paragraphs,
            text: result.text,
            wordCount: result.wordCount,
          });
          return {
            id, type: 'file', category: 'document', name: displayName, size: file.size,
            mimeType: file.type || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            data: result.text, path: filePath, docxJson,
          };
        }
      } catch (e) {
        logger.warn('Docx extraction failed', { error: e });
      }
      showToast('error', t.chatInput.uploadDocxFailed.replace('{name}', file.name));
      discardRejectedUpload(filePath);
      return null;
    }

    // Excel 文件处理
    if (category === 'excel' && filePath) {
      try {
        const result = await ipcService.extractExcelText(filePath);
        if (result) {
          // Also extract JSON for SpreadsheetBlock interactive rendering
          let sheetsJson: string | undefined;
          try {
            const jsonResult = await ipcService.extractExcelJson(filePath);
            if (jsonResult) sheetsJson = JSON.stringify(jsonResult);
          } catch { /* non-blocking */ }

          return {
            id, type: 'file', category: 'excel', name: displayName, size: file.size,
            mimeType: file.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            data: result.text, sheetCount: result.sheetCount, rowCount: result.rowCount, path: filePath,
            sheetsJson,
          };
        }
      } catch (e) {
        logger.warn('Excel extraction failed', { error: e });
      }
      showToast('error', t.chatInput.uploadXlsxFailed.replace('{name}', file.name));
      discardRejectedUpload(filePath);
      return null;
    }

    if (category === 'presentation') {
      const data = await readFileAsDataUrl(file);
      if (!data) {
        showToast('error', t.chatInput.uploadPptFailed.replace('{name}', file.name));
        discardRejectedUpload(filePath);
        return null;
      }

      const summary = await buildPresentationSummary(file);
      return {
        id, type: 'file', category: 'presentation', name: displayName, size: file.size,
        mimeType: file.type || (file.name.toLowerCase().endsWith('.pptx')
          ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
          : 'application/vnd.ms-powerpoint'),
        data, path: filePath, pptJson: JSON.stringify(summary),
      };
    }

    if (category === 'archive') {
      const data = await readFileAsDataUrl(file);
      if (!data) {
        showToast('error', t.chatInput.uploadArchiveFailed.replace('{name}', file.name));
        discardRejectedUpload(filePath);
        return null;
      }

      const archiveManifest = await buildArchiveManifest(file);
      return {
        id, type: 'file', category: 'archive', name: displayName, size: file.size,
        mimeType: file.type || 'application/octet-stream',
        data, path: filePath, archiveManifest,
      };
    }

    if (category === 'document') {
      logger.warn('Unsupported Office document type', { fileName: file.name, mimeType: file.type });
      showToast('warning', t.chatInput.uploadUnsupported.replace('{name}', file.name));
      discardRejectedUpload(filePath);
      return null;
    }

    if (category === 'audio' || category === 'video') {
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => {
          const data = e.target?.result as string;
          resolve({
            id, type: 'file', category, name: displayName, size: file.size,
            mimeType: file.type || (category === 'audio' ? 'audio/mpeg' : 'video/mp4'),
            data, path: filePath,
          });
        };
        reader.onerror = () => {
          const kind = category === 'audio' ? t.chatInput.mediaKindAudio : t.chatInput.mediaKindVideo;
          showToast('error', t.chatInput.uploadMediaFailed.replace('{name}', file.name).replace('{kind}', kind));
          discardRejectedUpload(filePath);
          resolve(null);
        };
        reader.readAsDataURL(file);
      });
    }

    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = async (e) => {
        const data = e.target?.result as string;
        // .csv：从同一份已读文本构建 sheetsJson，消息气泡里渲染与 xlsx 同款的
        // 交互表格。动态 import 让 papaparse 留在懒 chunk（同 CsvTable 拆包策略）；
        // 解析失败静默回退为普通图标卡。
        let sheetsJson: string | undefined;
        if (category === 'data' && file.name.toLowerCase().endsWith('.csv')) {
          try {
            const { buildCsvSheetsJson } = await import('./csvSheets');
            sheetsJson = buildCsvSheetsJson(displayName, data);
          } catch (err) {
            logger.warn('csv sheetsJson build failed, falling back to icon card', { fileName: file.name, error: err });
          }
        }
        resolve({
          id, type: 'file', category, name: displayName, size: file.size,
          mimeType: file.type || 'text/plain', data, language, path: filePath, sheetsJson,
        });
      };
      reader.onerror = () => {
        showToast('error', t.chatInput.uploadTextFailed.replace('{name}', file.name));
        discardRejectedUpload(filePath);
        resolve(null);
      };
      reader.readAsText(file);
    });
    // t 必须进依赖：否则语言切换后回调仍闭包首次渲染的文案树，toast 中英混杂
  }, [showToast, t]);

  // 处理文件夹
  const processFolderEntry = useCallback(async (
    dirEntry: FileSystemDirectoryEntry,
    folderName: string
  ): Promise<MessageAttachment | null> => {
    const files = await readDirectoryEntry(dirEntry, folderName);
    if (files.length === 0) {
      logger.warn('no processable files in folder', { folderName });
      showToast('warning', t.chatInput.uploadEmptyFolder.replace('{name}', folderName));
      return null;
    }

    const filesToProcess = files.slice(0, MAX_FOLDER_FILES);
    const fileContents: NonNullable<MessageAttachment['files']> = [];
    const byType: Record<string, number> = {};
    let totalSize = 0;

    for (const file of filesToProcess) {
      const relativePath = (file as File & { relativePath?: string }).relativePath || file.name;
      const ext = '.' + file.name.split('.').pop()?.toLowerCase();
      byType[ext] = (byType[ext] || 0) + 1;
      totalSize += file.size;

      const { category } = getFileCategory(file);
      // Only known text formats may be decoded. This also catches images with no MIME.
      const binary = !['text', 'code', 'data', 'html'].includes(category);
      const entry: NonNullable<MessageAttachment['files']>[number] = {
        path: relativePath, size: file.size,
        ...(binary ? { type: category, binary: true } : {}),
      };
      if (!binary) {
        try {
          entry.content = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => resolve(e.target?.result as string);
            reader.onerror = () => reject(new Error('read failed'));
            reader.readAsText(file);
          });
        } catch {
          logger.warn('failed to read file', { path: relativePath });
        }
      }
      fileContents.push(entry);
    }

    let batchRoots: string[] | undefined;
    let batchFailed = false;
    try {
      if (ipcService.uploadFolderBatch) {
        // Reserve multipart headers/UTF-8 paths as well as file bytes in every chunk.
        const chunks: Array<Array<{ file: File; relativePath: string }>> = [[]];
        let chunkSize = 1024;
        for (const [index, file] of filesToProcess.entries()) {
          const relativePath = fileContents[index].path;
          const partSize = file.size + new TextEncoder().encode(relativePath + file.name).length + 1024;
          if (partSize + 1024 > MAX_FOLDER_BATCH_BODY_SIZE) throw new Error('File exceeds batch limit');
          if (chunkSize + partSize > MAX_FOLDER_BATCH_BODY_SIZE) {
            chunks.push([]);
            chunkSize = 1024;
          }
          chunks[chunks.length - 1].push({ file, relativePath });
          chunkSize += partSize;
        }
        const uploaded = [];
        for (const chunk of chunks) {
          const pending = ipcService.uploadFolderBatch?.(chunk);
          if (!pending) break; // Native bridges keep the existing path flow.
          const result = await pending;
          if (!/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(result.root)
            || result.files.length !== chunk.length
            || !result.files.every((entry, index) => entry.relativePath === chunk[index].relativePath
              && entry.path.replace(/\\/g, '/').startsWith(result.root.replace(/\\/g, '/').replace(/\/+$/, '') + '/'))) {
            throw new Error('Invalid batch upload paths');
          }
          uploaded.push(result);
        }
        if (uploaded.length === chunks.length) {
          batchRoots = uploaded.map((result) => result.root);
          const paths = new Map(uploaded.flatMap((result) => result.files.map((entry) => [entry.relativePath, entry.path] as const)));
          for (const entry of fileContents) entry.absolutePath = paths.get(entry.path);
        }
      }
    } catch (error) {
      batchFailed = true;
      logger.warn('processFolderEntry - batch upload failed, using per-file fallback', { error });
    }

    if (!batchRoots) {
      // Binary files need tools; prioritize their uploads within the transport budget.
      const pathOrder = filesToProcess.map((_, index) => index)
        .sort((a, b) => Number(!!fileContents[b].binary) - Number(!!fileContents[a].binary))
        .slice(0, MAX_FOLDER_PATH_UPLOADS);
      for (const index of pathOrder) {
        try {
          const absolutePath = await ipcService.getPathForFile(filesToProcess[index]);
          if (absolutePath && /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(absolutePath)) {
            fileContents[index].absolutePath = absolutePath;
          }
        } catch (error) {
          logger.warn('processFolderEntry - failed to get file path', { error });
        }
      }
    }

    // Separate temp uploads have different roots. Never invent a shared folder path.
    const folderRoots = fileContents.map((entry) => {
      const absolutePath = entry.absolutePath?.replace(/\\/g, '/');
      return absolutePath?.endsWith('/' + entry.path)
        ? absolutePath.slice(0, -entry.path.length) + folderName
        : undefined;
    });
    const roots = batchRoots ?? folderRoots;
    const folderPath = !batchFailed && roots[0] && roots.every((root) => root === roots[0])
      ? roots[0] : undefined;

    const id = generateAttachmentId();
    const typeStats = Object.entries(byType)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([ext, count]) => `${ext}(${count})`)
      .join(', ');
    const summary = `${interpolatePlural(t.chatInput.folderSummaryCount, files.length)}${files.length > MAX_FOLDER_FILES ? t.chatInput.folderSummaryTruncated.replace('{max}', String(MAX_FOLDER_FILES)) : ''}: ${typeStats}${folderPath ? '' : `\n${t.chatInput.folderPathUnresolved}`}`;

    return {
      id, type: 'file', category: 'folder', name: folderName, size: totalSize,
      mimeType: 'inode/directory', data: summary, files: fileContents, path: folderPath,
      folderStats: { totalFiles: files.length, totalSize, byType },
    };
  }, [showToast, t]);

  return { processFile, processFolderEntry };
}

export default useFileUpload;
