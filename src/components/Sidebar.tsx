import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  CalendarDays,
  CalendarPlus,
  Check,
  ChevronRight,
  FolderInput,
  FolderOpen,
  FolderPen,
  FolderPlus,
  Inbox,
  MailCheck,
  PencilLine,
  Plus,
  RefreshCw,
  Settings,
  Star,
  Trash2,
} from 'lucide-react';
import type {
  AccountPublic,
  Calendar,
  CalendarEvent,
  Contact,
  DateFormat,
  FolderActionOutcome,
  FolderId,
  FolderMeta,
  View,
} from '../types';
import { CALENDAR_COLOR_CHOICES } from '../data/options';
import { folderIcon } from '../data/folders';
import { hasMailDrag, readMailDrag } from '../lib/mail-drag';
import { cx } from '../lib/utils';
import { Avatar } from './Avatar';
import { FolderModal } from './FolderModal';
import { LogoMark } from './Logo';
import { MiniCalendar } from './MiniCalendar';

interface FolderTreeNode {
  folder: FolderMeta;
  children: FolderTreeNode[];
}

interface FolderMenuState {
  accountId: string;
  folderId: FolderId;
  displayName: string;
  other: boolean;
  email?: string;
  x: number;
  y: number;
}

type FolderDialogState =
  | { mode: 'create'; parentId: FolderId | null }
  | { mode: 'rename'; folder: FolderMeta }
  | { mode: 'move'; folder: FolderMeta };

function buildFolderTree(list: FolderMeta[]): FolderTreeNode[] {
  const nodes = new Map(list.map((item) => [item.id, { folder: item, children: [] as FolderTreeNode[] }]));
  const roots: FolderTreeNode[] = [];
  for (const item of list) {
    const node = nodes.get(item.id)!;
    const parent = item.parent && item.parent !== item.id ? nodes.get(item.parent) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

interface SidebarProps {
  view: View;
  onViewChange: (view: View) => void;
  folder: FolderId;
  onSelectFolder: (folder: FolderId) => void;
  onMoveEmails: (ids: string[], targetAccountId: string, target: FolderId) => void;
  counts: Record<string, number>;
  messageCounts: Record<string, number>;
  showFolderCounts: boolean;
  dateFormat: DateFormat;
  folders: FolderMeta[];
  favoriteFolders: string[];
  onToggleFavorite: (folderId: FolderId) => void;
  onCreateFolder: (name: string, parentId: FolderId | null) => Promise<FolderActionOutcome>;
  onRenameFolder: (folderId: FolderId, name: string) => Promise<FolderActionOutcome>;
  onMoveFolder: (folderId: FolderId, parentId: FolderId | null) => Promise<FolderActionOutcome>;
  onDeleteFolder: (folderId: FolderId, displayName?: string) => void;
  onMarkFolderRead: (folderId: FolderId, label?: string) => void;
  onEmptyFolder: (folder: 'trash' | 'spam') => void;
  onSync: () => void;
  syncing: boolean;
  account: Contact;
  accountId: string;
  accounts: AccountPublic[];
  onRefreshAccounts: () => void;
  onSwitchAccount: (id: string, folder?: FolderId) => void;
  onAddAccount: () => void;
  calendarEnabled: boolean;
  onOpenAccount: () => void;
  onOpenSettings: () => void;
  onCompose: () => void;
  calendars: Calendar[];
  events: CalendarEvent[];
  visibleCalendarIds: string[];
  selectedDate: string | null;
  calendarDate: Date;
  onToggleCalendar: (id: string) => void;
  onAddCalendar: (name: string, color: string) => Promise<{ ok: boolean; error?: string }>;
  onSelectDate: (date: Date) => void;
  onShiftCalendarMonth: (delta: number) => void;
}

export function Sidebar({
  view,
  onViewChange,
  folder,
  onSelectFolder,
  onMoveEmails,
  counts,
  messageCounts,
  showFolderCounts,
  dateFormat,
  folders,
  favoriteFolders,
  onToggleFavorite,
  onCreateFolder,
  onRenameFolder,
  onMoveFolder,
  onDeleteFolder,
  onMarkFolderRead,
  onEmptyFolder,
  onSync,
  syncing,
  account,
  accountId,
  accounts,
  onRefreshAccounts,
  onSwitchAccount,
  onAddAccount,
  calendarEnabled,
  onOpenAccount,
  onOpenSettings,
  onCompose,
  calendars,
  events,
  visibleCalendarIds,
  selectedDate,
  calendarDate,
  onToggleCalendar,
  onAddCalendar,
  onSelectDate,
  onShiftCalendarMonth,
}: SidebarProps) {
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState(CALENDAR_COLOR_CHOICES[3]);
  const [formError, setFormError] = useState('');
  const [addingBusy, setAddingBusy] = useState(false);
  const [folderDropTarget, setFolderDropTarget] = useState<string | null>(null);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() => new Set());
  const [folderMenu, setFolderMenu] = useState<FolderMenuState | null>(null);
  const [folderMenuConfirm, setFolderMenuConfirm] = useState<FolderId | null>(null);
  const [folderDialog, setFolderDialog] = useState<FolderDialogState | null>(null);
  const folderMenuRef = useRef<HTMLDivElement | null>(null);
  const folderMenuTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const clearDropTarget = () => setFolderDropTarget(null);
    window.addEventListener('dragend', clearDropTarget);
    window.addEventListener('drop', clearDropTarget);
    return () => {
      window.removeEventListener('dragend', clearDropTarget);
      window.removeEventListener('drop', clearDropTarget);
    };
  }, []);

  const folderDropKey = (targetAccountId: string, target: FolderId) =>
    `${targetAccountId}:${target}`;
  const expandKey = (targetAccountId: string, target: FolderId) =>
    `${targetAccountId}:${target}`;
  const toggleFolderExpanded = (targetAccountId: string, target: FolderId) => {
    setExpandedFolders((previous) => {
      const key = expandKey(targetAccountId, target);
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  useEffect(() => {
    if (view !== 'mail') return;
    const byId = new Map(folders.map((item) => [item.id, item]));
    setExpandedFolders((previous) => {
      const next = new Set(previous);
      let changed = false;
      let current = byId.get(folder);
      const seen = new Set<string>();
      while (current && current.parent && !seen.has(current.parent)) {
        seen.add(current.parent);
        const key = expandKey(accountId, current.parent);
        if (!next.has(key)) {
          next.add(key);
          changed = true;
        }
        current = byId.get(current.parent);
      }
      return changed ? next : previous;
    });
  }, [view, folder, folders, accountId]);

  const handleFolderDragOver = (
    event: DragEvent<HTMLButtonElement>,
    targetAccountId: string,
    target: FolderId,
  ) => {
    if (target === 'starred' || !hasMailDrag(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const key = folderDropKey(targetAccountId, target);
    if (folderDropTarget !== key) setFolderDropTarget(key);
  };

  const handleFolderDragLeave = (event: DragEvent<HTMLButtonElement>, key: string) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      return;
    }
    if (folderDropTarget === key) setFolderDropTarget(null);
  };

  const handleFolderDrop = (
    event: DragEvent<HTMLButtonElement>,
    targetAccountId: string,
    target: FolderId,
  ) => {
    if (target === 'starred' || !hasMailDrag(event.dataTransfer)) return;
    event.preventDefault();
    const ids = readMailDrag(event.dataTransfer);
    setFolderDropTarget(null);
    if (ids.length > 0) onMoveEmails(ids, targetAccountId, target);
  };

  const clearFolderMenuTimer = () => {
    if (folderMenuTimerRef.current !== null) {
      window.clearTimeout(folderMenuTimerRef.current);
      folderMenuTimerRef.current = null;
    }
  };

  const closeFolderMenu = () => {
    clearFolderMenuTimer();
    setFolderMenu(null);
    setFolderMenuConfirm(null);
  };

  const openFolderMenuAt = (
    clientX: number,
    clientY: number,
    targetAccountId: string,
    item: FolderMeta,
    options: { other: boolean; email?: string },
    displayName: string,
  ) => {
    setAccountMenuOpen(false);
    setFolderMenuConfirm(null);
    clearFolderMenuTimer();
    const width = 236;
    const height = options.other ? 136 : 430;
    const x = Math.max(8, Math.min(clientX, window.innerWidth - width - 8));
    const y = Math.max(8, Math.min(clientY, window.innerHeight - height - 8));
    setFolderMenu({
      accountId: targetAccountId,
      folderId: item.id,
      displayName,
      other: options.other,
      email: options.email,
      x,
      y,
    });
  };

  const openFolderMenu = (
    event: ReactMouseEvent<HTMLElement>,
    targetAccountId: string,
    item: FolderMeta,
    options: { other: boolean; email?: string },
    displayName: string,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    openFolderMenuAt(event.clientX, event.clientY, targetAccountId, item, options, displayName);
  };

  useEffect(() => () => clearFolderMenuTimer(), []);

  useEffect(() => {
    if (!folderMenu) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeFolderMenu();
      }
    };
    const handleDismiss = () => closeFolderMenu();
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('resize', handleDismiss);
    window.addEventListener('scroll', handleDismiss, true);
    const focusTimer = window.setTimeout(() => {
      folderMenuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    }, 0);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('resize', handleDismiss);
      window.removeEventListener('scroll', handleDismiss, true);
      window.clearTimeout(focusTimer);
    };
  }, [folderMenu]);

  const openCreateFolderDialog = (parentId: FolderId | null = null) => {
    closeFolderMenu();
    setFolderDialog({
      mode: 'create',
      parentId: parentId && parentId !== 'starred' ? parentId : null,
    });
  };

  const openRenameFolderDialog = (folder: FolderMeta) => {
    closeFolderMenu();
    setFolderDialog({ mode: 'rename', folder });
  };

  const openMoveFolderDialog = (folder: FolderMeta) => {
    closeFolderMenu();
    setFolderDialog({ mode: 'move', folder });
  };

  const expandFolderParent = (parentId: FolderId | null) => {
    if (!parentId) return;
    setExpandedFolders((previous) => {
      const key = expandKey(accountId, parentId);
      if (previous.has(key)) return previous;
      const next = new Set(previous);
      next.add(key);
      return next;
    });
  };

  const createFolderFromDialog = async (name: string, parentId: FolderId | null) => {
    const outcome = await onCreateFolder(name, parentId);
    if (outcome.ok) expandFolderParent(parentId);
    return outcome;
  };

  const moveFolderFromDialog = async (folderId: FolderId, parentId: FolderId | null) => {
    const outcome = await onMoveFolder(folderId, parentId);
    if (outcome.ok) expandFolderParent(parentId);
    return outcome;
  };

  const otherAccounts = accounts.filter((item) => item.id !== accountId);
  const visibleEvents = events.filter((event) => visibleCalendarIds.includes(event.calendarId));
  const folderTree = buildFolderTree(folders);
  const favoriteSet = new Set(favoriteFolders);
  const favoriteNodes: FolderTreeNode[] = folders
    .filter((item) => item.id !== 'starred' && favoriteSet.has(item.id))
    .map((folder) => ({ folder, children: [] }));

  function renderFolderNodes(
    nodes: FolderTreeNode[],
    targetAccountId: string,
    options: {
      other: boolean;
      counts?: Record<string, number>;
      unread?: number;
      email?: string;
    },
  ): ReactNode[] {
    return nodes.map(({ folder: item, children }) => {
      const Icon = folderIcon(item.id);
      const active = !options.other && view === 'mail' && folder === item.id;
      const key = folderDropKey(targetAccountId, item.id);
      const expandable = children.length > 0;
      const expanded = expandable && expandedFolders.has(expandKey(targetAccountId, item.id));
      const displayName = item.name || item.label;
      const count =
        options.other && !showFolderCounts
          ? item.id === 'inbox'
            ? options.unread ?? 0
            : 0
          : options.counts?.[item.id] ?? 0;
      const showCountPill = showFolderCounts || count > 0;
      const isSavedCount =
        showFolderCounts && (item.id === 'starred' || typeof item.total !== 'number');
      const countLabel =
        count === 1
          ? isSavedCount
            ? `1 message saved on this PC in ${displayName}`
            : `1 message on the server in ${displayName}`
          : isSavedCount
            ? `${count} messages saved on this PC in ${displayName}`
            : `${count} messages on the server in ${displayName}`;
      const title = options.other
        ? `${options.email || ''} · ${item.label}`
        : item.label;
      return (
        <div className="folder-tree-node" key={`${targetAccountId}:${item.id}`}>
          <div
            className={cx('folder-row', options.other && 'is-other')}
            onContextMenu={(event) =>
              openFolderMenu(event, targetAccountId, item, options, displayName)
            }
          >
            {expandable ? (
              <button
                type="button"
                className={cx('folder-expand', expanded && 'is-open')}
                onClick={() => toggleFolderExpanded(targetAccountId, item.id)}
                aria-label={`${expanded ? 'Collapse' : 'Expand'} ${displayName}`}
                aria-expanded={expanded}
                title={`${expanded ? 'Collapse' : 'Expand'} ${displayName}`}
              >
                <ChevronRight size={14} strokeWidth={2.2} />
              </button>
            ) : (
              <span className="folder-expand-spacer" aria-hidden="true" />
            )}
            <button
              type="button"
              className={cx(
                'folder-item',
                options.other && 'is-other',
                active && 'is-active',
                folderDropTarget === key && 'is-drop-target',
              )}
              onClick={() =>
                options.other
                  ? onSwitchAccount(targetAccountId, item.id)
                  : onSelectFolder(item.id)
              }
              onDragOver={(event) => handleFolderDragOver(event, targetAccountId, item.id)}
              onDragLeave={(event) => handleFolderDragLeave(event, key)}
              onDrop={(event) => handleFolderDrop(event, targetAccountId, item.id)}
              onKeyDown={(event) => {
                if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  openFolderMenuAt(
                    rect.left + 28,
                    rect.bottom - 4,
                    targetAccountId,
                    item,
                    options,
                    displayName,
                  );
                }
              }}
              aria-current={active ? 'page' : undefined}
              aria-haspopup="menu"
              title={title}
            >
              <Icon size={options.other ? 16 : 18} strokeWidth={1.9} />
              <span className="folder-name">{displayName}</span>
              {showCountPill && (
                <span
                  className={cx(
                    'folder-count',
                    !options.other && item.id === 'inbox' && 'is-accent',
                    isSavedCount && 'is-saved',
                  )}
                  title={showFolderCounts ? countLabel : undefined}
                  aria-label={showFolderCounts ? countLabel : undefined}
                >
                  {isSavedCount ? `${count} saved` : count}
                </span>
              )}
            </button>
          </div>
          {expanded && (
            <div className="folder-children">
              {renderFolderNodes(children, targetAccountId, options)}
            </div>
          )}
        </div>
      );
    });
  }

  const renderFolderContextMenu = () => {
    if (!folderMenu) return null;
    const activeMenu = folderMenu;
    const isFavorite = !activeMenu.other && favoriteSet.has(activeMenu.folderId);
    const folderCount = messageCounts[activeMenu.folderId] ?? 0;
    const isTrash = activeMenu.folderId === 'trash';
    const isSpam = activeMenu.folderId === 'spam';
    const confirmingFolder =
      folderMenuConfirm !== null && folderMenuConfirm === activeMenu.folderId;
    const confirmingEmpty = confirmingFolder && (isTrash || isSpam);
    const canMarkRead =
      activeMenu.folderId !== 'starred' && !isTrash && !isSpam;
    const menuFolder = folders.find((item) => item.id === activeMenu.folderId) || null;
    const isCustomFolder = Boolean(
      menuFolder &&
        typeof activeMenu.folderId === 'string' &&
        activeMenu.folderId.startsWith('box:'),
    );
    const confirmingDelete = confirmingFolder && isCustomFolder;
    const folderHasChildren = folders.some((item) => item.parent === activeMenu.folderId);
    const deleteFolderBlockedReason = folderHasChildren
      ? 'Delete or move the folders inside this folder first.'
      : folderCount > 0
        ? 'Only empty folders can be deleted. Move or delete the messages in this folder first.'
        : '';

    return createPortal(
      <div
        className="folder-context-layer"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) closeFolderMenu();
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          if (event.target === event.currentTarget) closeFolderMenu();
        }}
      >
        <div
          ref={folderMenuRef}
          className="folder-context-menu"
          role="menu"
          aria-label={`${activeMenu.displayName} folder options`}
          style={{ left: activeMenu.x, top: activeMenu.y }}
        >
          <div className="folder-context-title">{activeMenu.displayName}</div>
          {activeMenu.other ? (
            <button
              type="button"
              role="menuitem"
              className="folder-context-item"
              onClick={() => {
                closeFolderMenu();
                onSwitchAccount(activeMenu.accountId, activeMenu.folderId);
              }}
              title={activeMenu.email}
            >
              <FolderOpen size={15} /> Open in {activeMenu.email || 'account'}
            </button>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                className="folder-context-item"
                onClick={() => {
                  closeFolderMenu();
                  onSelectFolder(activeMenu.folderId);
                }}
              >
                <FolderOpen size={15} /> Open
              </button>
              <button
                type="button"
                role="menuitem"
                className="folder-context-item"
                onClick={() => openCreateFolderDialog(activeMenu.folderId)}
              >
                <FolderPlus size={15} /> New Folder…
              </button>
              {activeMenu.folderId !== 'starred' && (
                <button
                  type="button"
                  role="menuitem"
                  className="folder-context-item"
                  onClick={() => {
                    closeFolderMenu();
                    onToggleFavorite(activeMenu.folderId);
                  }}
                >
                  <Star size={15} fill={isFavorite ? 'currentColor' : 'none'} />
                  {isFavorite ? 'Remove from Favourites' : 'Add to Favourites'}
                </button>
              )}
              {isCustomFolder && menuFolder && (
                <>
                  <button
                    type="button"
                    role="menuitem"
                    className="folder-context-item"
                    onClick={() => openRenameFolderDialog(menuFolder)}
                  >
                    <FolderPen size={15} /> Rename Folder…
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="folder-context-item"
                    onClick={() => openMoveFolderDialog(menuFolder)}
                  >
                    <FolderInput size={15} /> Move Folder…
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className={cx(
                      'folder-context-item',
                      'is-danger',
                      confirmingDelete && 'is-confirm',
                    )}
                    disabled={Boolean(deleteFolderBlockedReason)}
                    title={deleteFolderBlockedReason || undefined}
                    onClick={() => {
                      if (deleteFolderBlockedReason) return;
                      if (confirmingDelete) {
                        closeFolderMenu();
                        onDeleteFolder(activeMenu.folderId, activeMenu.displayName);
                        return;
                      }
                      setFolderMenuConfirm(activeMenu.folderId);
                      clearFolderMenuTimer();
                      folderMenuTimerRef.current = window.setTimeout(() => {
                        setFolderMenuConfirm((current) =>
                          current === activeMenu.folderId ? null : current,
                        );
                        folderMenuTimerRef.current = null;
                      }, 4000);
                    }}
                  >
                    <Trash2 size={15} />
                    {confirmingDelete
                      ? `Click Again to Delete ${activeMenu.displayName}`
                      : 'Delete Folder…'}
                  </button>
                </>
              )}
              {canMarkRead && (
                <button
                  type="button"
                  role="menuitem"
                  className="folder-context-item"
                  onClick={() => {
                    closeFolderMenu();
                    onMarkFolderRead(activeMenu.folderId, activeMenu.displayName);
                  }}
                >
                  <MailCheck size={15} /> Mark All as Read
                </button>
              )}
              {(isTrash || isSpam) && folderCount > 0 && (
                <button
                  type="button"
                  role="menuitem"
                  className={cx(
                    'folder-context-item',
                    'is-danger',
                    confirmingEmpty && 'is-confirm',
                  )}
                  onClick={() => {
                    if (confirmingEmpty) {
                      const emptyFolder = activeMenu.folderId as 'trash' | 'spam';
                      closeFolderMenu();
                      onEmptyFolder(emptyFolder);
                      return;
                    }
                    setFolderMenuConfirm(activeMenu.folderId);
                    clearFolderMenuTimer();
                    folderMenuTimerRef.current = window.setTimeout(() => {
                      setFolderMenuConfirm((current) =>
                        current === activeMenu.folderId ? null : current,
                      );
                      folderMenuTimerRef.current = null;
                    }, 4000);
                  }}
                >
                  <Trash2 size={15} />
                  {confirmingEmpty
                    ? `Click Again to Empty ${activeMenu.displayName}`
                    : `Empty ${activeMenu.displayName}…`}
                </button>
              )}
              <div className="folder-context-separator" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="folder-context-item"
                disabled={syncing}
                onClick={() => {
                  closeFolderMenu();
                  onSync();
                }}
              >
                <RefreshCw size={15} className={syncing ? 'is-spinning' : undefined} />
                {syncing ? 'Syncing…' : 'Sync Now'}
              </button>
            </>
          )}
        </div>
      </div>,
      document.body,
    );
  };

  const handleAddCalendar = async (event: FormEvent) => {
    event.preventDefault();
    const name = newName.trim();
    if (!name) {
      setFormError('Give the calendar a name.');
      return;
    }
    if (addingBusy) return;
    setAddingBusy(true);
    try {
      const result = await onAddCalendar(name, newColor);
      if (!result.ok) {
        setFormError(result.error || 'Could not add the calendar.');
        return;
      }
      setNewName('');
      setFormError('');
      setAdding(false);
    } finally {
      setAddingBusy(false);
    }
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-glow" aria-hidden="true" />
      <button
        type="button"
        className="brand"
        onClick={() => onViewChange('mail')}
        aria-label="Daymail — open mail"
      >
        <LogoMark size={38} />
        <span className="brand-word">Daymail</span>
      </button>

      <div className="sidebar-top">
        <nav className="side-nav" aria-label="Main sections">
          <button
            type="button"
            className={cx('side-nav-item', view === 'mail' && 'is-active')}
            onClick={() => onViewChange('mail')}
            aria-current={view === 'mail' ? 'page' : undefined}
            title="Mail"
          >
            <Inbox size={18} strokeWidth={1.9} />
            <span>Mail</span>
            {counts.inbox > 0 && <span className="nav-badge">{counts.inbox}</span>}
          </button>
          <button
            type="button"
            className={cx('side-nav-item', view === 'calendar' && 'is-active')}
            onClick={() => onViewChange('calendar')}
            aria-current={view === 'calendar' ? 'page' : undefined}
            title="Calendar"
          >
            <CalendarDays size={18} strokeWidth={1.9} />
            <span>Calendar</span>
          </button>
        </nav>

        <button
          type="button"
          className="compose-button"
          onClick={onCompose}
          title={view === 'mail' ? 'New Message (C)' : 'New Event (C)'}
        >
          {view === 'mail' ? (
            <PencilLine size={17} strokeWidth={2.1} />
          ) : (
            <CalendarPlus size={17} strokeWidth={2.1} />
          )}
          <span>{view === 'mail' ? 'New Message' : 'New Event'}</span>
          <kbd>C</kbd>
        </button>
      </div>

      <div className="sidebar-scroll">
        {view === 'mail' ? (
          <>
            {favoriteNodes.length > 0 && (
              <section className="side-section favourite-folders" aria-label="Favourite folders">
                <div className="side-label">Favourites</div>
                <div className="folder-list">
                  {renderFolderNodes(favoriteNodes, accountId, { other: false, counts })}
                </div>
              </section>
            )}
            <section className="side-section" aria-label="Mailbox folders">
              <div className="side-label-row">
                <span className="side-label">Mailbox</span>
                <button
                  type="button"
                  className="side-add-button"
                  onClick={() => openCreateFolderDialog(null)}
                  aria-label="New Folder"
                  title="New Folder"
                >
                  <Plus size={15} />
                </button>
              </div>
              <div className="folder-list">
                {renderFolderNodes(folderTree, accountId, { other: false, counts })}
              </div>
            </section>
            {otherAccounts.length > 0 && (
              <section className="side-section other-accounts" aria-label="Other account folders">
                <div className="side-label">Other Accounts</div>
                {otherAccounts.map((other) => {
                  const otherFolders = (other.folders ?? []).filter(
                    (item) => item.id !== 'starred',
                  );
                  const unread = other.unread ?? 0;
                  return (
                    <div className="other-account" key={other.id}>
                      <div className="other-account-heading" title={other.email}>
                        <strong>{other.name || other.email}</strong>
                        <span>{other.email}</span>
                      </div>
                      {otherFolders.length === 0 ? (
                        <p className="other-account-note">No folders yet. Sync this account to load them.</p>
                      ) : (
                        <div className="folder-list">
                          {renderFolderNodes(buildFolderTree(otherFolders), other.id, {
                            other: true,
                            unread,
                            counts: showFolderCounts ? other.folderCounts ?? {} : undefined,
                            email: other.email,
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </section>
            )}
          </>
        ) : (
          <>
            <MiniCalendar
              date={calendarDate}
              dateFormat={dateFormat}
              selectedDate={selectedDate}
              events={visibleEvents}
              calendars={calendars}
              onSelectDate={onSelectDate}
              onShiftMonth={onShiftCalendarMonth}
            />

            <section className="side-section" aria-label="Calendars">
              <div className="side-label-row">
                <span className="side-label">Calendars</span>
                {calendarEnabled && (
                  <button
                    type="button"
                    className="side-add-button"
                    onClick={() => {
                      setAdding((value) => !value);
                      setFormError('');
                    }}
                    aria-label="Add Calendar"
                    aria-expanded={adding}
                    title="Add Calendar"
                  >
                    <Plus size={15} />
                  </button>
                )}
              </div>

              {!calendarEnabled && (
                <p className="side-off-note">
                  Calendar sync is off. Add a CalDAV address in Account Settings.
                </p>
              )}

              {calendarEnabled && adding && (
                <form className="add-cal-form" onSubmit={handleAddCalendar}>
                  <input
                    value={newName}
                    onChange={(event) => {
                      setNewName(event.target.value);
                      setFormError('');
                    }}
                    placeholder="Calendar name"
                    aria-label="New calendar name"
                    autoFocus
                    maxLength={28}
                  />
                  <div className="color-swatches" role="group" aria-label="Calendar color">
                    {CALENDAR_COLOR_CHOICES.map((color) => (
                      <button
                        key={color}
                        type="button"
                        className={cx('color-swatch', newColor === color && 'is-active')}
                        style={{ backgroundColor: color }}
                        onClick={() => setNewColor(color)}
                        aria-label={`Use color ${color}`}
                        aria-pressed={newColor === color}
                      >
                        {newColor === color && <Check size={11} strokeWidth={3} />}
                      </button>
                    ))}
                  </div>
                  {formError && <p className="add-cal-error">{formError}</p>}
                  <div className="add-cal-actions">
                    <button
                      type="button"
                      className="add-cal-cancel"
                      onClick={() => {
                        setAdding(false);
                        setNewName('');
                        setFormError('');
                      }}
                    >
                      Cancel
                    </button>
                    <button type="submit" className="add-cal-submit" disabled={addingBusy}>
                      {addingBusy ? 'Adding…' : 'Add'}
                    </button>
                  </div>
                </form>
              )}

              <div className="calendar-list">
                {calendars.map((calendar) => {
                  const visible = visibleCalendarIds.includes(calendar.id);
                  const count = events.filter((event) => event.calendarId === calendar.id).length;
                  return (
                    <button
                      key={calendar.id}
                      type="button"
                      className={cx('calendar-row', !visible && 'is-hidden')}
                      onClick={() => onToggleCalendar(calendar.id)}
                      aria-pressed={visible}
                      title={`${calendar.name}: ${visible ? 'shown' : 'hidden'}`}
                      aria-label={`${calendar.name} calendar, ${visible ? 'shown' : 'hidden'}`}
                    >
                      <span
                        className="calendar-check"
                        style={{
                          backgroundColor: visible ? calendar.color : 'transparent',
                          borderColor: calendar.color,
                        }}
                        aria-hidden="true"
                      >
                        {visible && <Check size={11} strokeWidth={3} />}
                      </span>
                      <span className="calendar-name">{calendar.name}</span>
                      {count > 0 && <span className="calendar-count">{count}</span>}
                    </button>
                  );
                })}
              </div>
            </section>
          </>
        )}
      </div>

      <div className="sidebar-account-area">
        {accountMenuOpen && (
          <>
            <div
              className="account-menu-backdrop"
              onClick={() => setAccountMenuOpen(false)}
            />
            <div className="account-menu" role="menu" aria-label="Accounts">
              <div className="account-menu-label">Accounts</div>
              {accounts.map((item) => {
                const isActive = item.id === accountId;
                const unread = item.unread ?? 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isActive}
                    className={cx('account-menu-item', isActive && 'is-active')}
                    onClick={() => {
                      setAccountMenuOpen(false);
                      onSwitchAccount(item.id);
                    }}
                    title={item.email}
                  >
                    <Avatar name={item.name} email={item.email} size="sm" />
                    <span className="account-menu-text">
                      <strong>{item.name || item.email}</strong>
                      <small>{item.email}</small>
                    </span>
                    {unread > 0 && (
                      <span className="account-menu-unread" aria-label={`${unread} unread messages`}>
                        {unread > 99 ? '99+' : unread}
                      </span>
                    )}
                    {isActive && <Check size={15} strokeWidth={2.4} />}
                  </button>
                );
              })}
              <div className="account-menu-divider" />
              <button
                type="button"
                role="menuitem"
                className="account-menu-action"
                onClick={() => {
                  setAccountMenuOpen(false);
                  onAddAccount();
                }}
              >
                <Plus size={15} /> Add Another Account
              </button>
              <button
                type="button"
                role="menuitem"
                className="account-menu-action"
                onClick={() => {
                  setAccountMenuOpen(false);
                  onOpenSettings();
                }}
              >
                <Settings size={15} /> Settings
              </button>
              <button
                type="button"
                role="menuitem"
                className="account-menu-action"
                onClick={() => {
                  setAccountMenuOpen(false);
                  onOpenAccount();
                }}
              >
                <Settings size={15} /> Account Settings
              </button>
            </div>
          </>
        )}
        <button
          type="button"
          className="sidebar-account"
          onClick={() => {
            if (!accountMenuOpen) onRefreshAccounts();
            setAccountMenuOpen((value) => !value);
          }}
          title="Switch Account or Open Account Settings"
          aria-label="Accounts and settings"
          aria-haspopup="menu"
          aria-expanded={accountMenuOpen}
        >
          <Avatar name={account.name} email={account.email} size="sm" />
          <div className="sidebar-account-text">
            <span className="sidebar-account-name">{account.name || account.email}</span>
            <span className="sidebar-account-email">{account.email}</span>
          </div>
          <span className="local-pill is-online" title="Mail and calendar sync with the server">
            <i />
            Synced
          </span>
        </button>
      </div>
      {renderFolderContextMenu()}
      {folderDialog &&
        createPortal(
          <FolderModal
            key={
              folderDialog.mode === 'create'
                ? `create:${folderDialog.parentId ?? 'root'}`
                : `${folderDialog.mode}:${folderDialog.folder.id}`
            }
            mode={folderDialog.mode}
            folder={folderDialog.mode === 'create' ? null : folderDialog.folder}
            initialParentId={folderDialog.mode === 'create' ? folderDialog.parentId : null}
            folders={folders}
            onClose={() => setFolderDialog(null)}
            onCreate={createFolderFromDialog}
            onRename={(folderId, name) => onRenameFolder(folderId, name)}
            onMove={moveFolderFromDialog}
          />,
          document.body,
        )}
    </aside>
  );
}
