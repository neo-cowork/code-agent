// ============================================================================
// FolderPathLabel - Displays a sanitized folder path while keeping the final
// folder name visible without hovering (truncating parent folders first).
// ============================================================================

import React from 'react';
import { splitFolderDisplayPath } from '../../utils/formatPathForDisplay';

interface FolderPathLabelProps {
  /** Sanitized display path (e.g. output of formatPathForDisplay). */
  displayPath: string;
  className?: string;
  parentClassName?: string;
  nameClassName?: string;
  /** Tooltip text. Defaults to `displayPath`; pass `null` when an ancestor already provides `title`. */
  title?: string | null;
  testId?: string;
  parentTestId?: string;
  nameTestId?: string;
}

export const FolderPathLabel: React.FC<FolderPathLabelProps> = ({
  displayPath,
  className,
  parentClassName,
  nameClassName,
  title,
  testId,
  parentTestId,
  nameTestId,
}) => {
  const { parent, separator, name } = splitFolderDisplayPath(displayPath);
  const resolvedTitle = title === null ? undefined : (title ?? displayPath);
  const nameMaxWidthClass = separator ? 'max-w-[calc(100%-0.75rem)]' : 'max-w-full';

  return (
    <span
      className={`flex min-w-0 items-baseline overflow-hidden ${className ?? ''}`.trim()}
      title={resolvedTitle}
      data-testid={testId}
    >
      {parent ? (
        <span
          className={`min-w-0 shrink truncate ${parentClassName ?? ''}`.trim()}
          data-testid={parentTestId}
        >
          {parent}
        </span>
      ) : null}
      {separator ? (
        <span className={`shrink-0 ${parentClassName ?? ''}`.trim()}>
          {separator}
        </span>
      ) : null}
      <span
        className={`${nameMaxWidthClass} shrink-0 truncate ${nameClassName ?? ''}`.trim()}
        data-testid={nameTestId}
      >
        {name}
      </span>
    </span>
  );
};
