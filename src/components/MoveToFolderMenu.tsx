import { useEffect, useRef, useState } from 'react';
import { Folder } from 'lucide-react';
import type { FolderId, FolderMeta } from '../types';
import { folderIcon } from '../data/folders';
import { cx } from '../lib/utils';

interface MoveToFolderMenuProps {
  folders: FolderMeta[];
  onMove: (target: FolderId) => void;
  buttonClassName: string;
  title: string;
  ariaLabel: string;
  menuLabel: string;
  iconOnly?: boolean;
  disabled?: boolean;
}

export function MoveToFolderMenu({
  folders,
  onMove,
  buttonClassName,
  title,
  ariaLabel,
  menuLabel,
  iconOnly = false,
  disabled = false,
}: MoveToFolderMenuProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return undefined;
    const handlePointer = (event: MouseEvent | TouchEvent) => {
      if (!wrapRef.current) return;
      if (event.target instanceof Node && wrapRef.current.contains(event.target)) return;
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointer);
    document.addEventListener('touchstart', handlePointer);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointer);
      document.removeEventListener('touchstart', handlePointer);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  return (
    <div className={cx('move-menu-wrap', open && 'is-open')} ref={wrapRef}>
      <button
        type="button"
        className={buttonClassName}
        onClick={(event) => {
          event.stopPropagation();
          setOpen((value) => !value);
        }}
        title={title}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
      >
        <Folder size={16} />
        {!iconOnly && <span>Move</span>}
      </button>
      {open && (
        <div className="move-menu" role="menu" aria-label={menuLabel}>
          {folders.length === 0 ? (
            <div className="move-menu-empty">No other folders</div>
          ) : (
            folders.map((folder) => {
              const Icon = folderIcon(folder.id);
              return (
                <button
                  key={folder.id}
                  type="button"
                  role="menuitem"
                  className="move-menu-item"
                  onClick={() => {
                    setOpen(false);
                    onMove(folder.id);
                  }}
                  title={`Move to ${folder.label}`}
                >
                  <Icon size={14} />
                  <span>{folder.label}</span>
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
