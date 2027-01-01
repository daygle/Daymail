import { useEffect, useMemo, useState, type DragEvent, type KeyboardEvent } from 'react';
import {
  Archive,
  Check,
  CheckSquare,
  Coffee,
  Inbox,
  Paperclip,
  Search,
  ShieldAlert,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DateFormat,
  Email,
  FolderId,
  FolderMeta,
  MailFilter,
  MailListPreviewLines,
  TimeFormat,
} from '../types';
import { folderIcon, folderLabel } from '../data/folders';
import { setMailDrag } from '../lib/mail-drag';
import {
  cx,
  dateGroupLabel,
  formatListTime,
} from '../lib/utils';
import { Avatar } from './Avatar';
import { useSecondClick } from '../lib/second-click';
import { MoveToFolderMenu } from './MoveToFolderMenu';

interface MailListProps {
  folder: FolderId;
  searchQuery: string;
  filter: MailFilter;
  onFilterChange: (filter: MailFilter) => void;
  emails: Email[];
  counts: { all: number; unread: number; starred: number };
  selectedEmailId: string | null;
  onOpenEmail: (id: string) => void;
  onStar: (id: string) => void;
  starredEnabled: boolean;
  contactCircles: boolean;
  selectionMode: boolean;
  onToggleSelectionMode: () => void;
  checkedIds: string[];
  onCheckAll: () => void;
  onBulkRead: () => void;
  onBulkArchive: () => void;
  onBulkSpam: () => void;
  onBulkNotSpam: () => void;
  onBulkDelete: () => void;
  onBulkMove: (target: FolderId) => void;
  onEmptyTrash: () => void;
  onEmptySpam: () => void;
  onCancelSelection: () => void;
  onResetFilter: () => void;
  onClearSearch: () => void;
  serverSearchStatus: 'idle' | 'searching' | 'done' | 'error';
  folders: FolderMeta[];
  folderLabels: Record<string, string>;
  previewLines: MailListPreviewLines;
  dateFormat: DateFormat;
  timeFormat: TimeFormat;
}

const FILTERS: { id: MailFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'unread', label: 'Unread' },
  { id: 'starred', label: 'Starred' },
];

function getSubtitle(
  folder: FolderId,
  counts: MailListProps['counts'],
  query: string,
  serverSearchStatus: MailListProps['serverSearchStatus'],
): string {
  if (query) {
    const base = `${counts.all} ${counts.all === 1 ? 'result' : 'results'} for “${query}”`;
    if (serverSearchStatus === 'searching') return `${base} · Searching server…`;
    if (serverSearchStatus === 'done') return `${base} · Server results included`;
    if (serverSearchStatus === 'error') {
      return `${base} · Server search failed. Showing saved matches only.`;
    }
    return base;
  }
  if (folder === 'inbox') {
    return `${counts.unread} unread · ${counts.all} ${counts.all === 1 ? 'message' : 'messages'}`;
  }
  if (folder === 'starred') {
    return `${counts.all} starred ${counts.all === 1 ? 'message' : 'messages'}`;
  }
  if (folder === 'drafts') {
    return `${counts.all} ${counts.all === 1 ? 'draft' : 'drafts'}`;
  }
  if (folder === 'sent') {
    return `${counts.all} sent ${counts.all === 1 ? 'message' : 'messages'}`;
  }
  if (folder === 'archive') {
    return `${counts.all} archived ${counts.all === 1 ? 'message' : 'messages'}`;
  }
  if (folder === 'spam') {
    return `${counts.all} ${counts.all === 1 ? 'message' : 'messages'} · ${counts.unread} unread`;
  }
  return `${counts.all} ${counts.all === 1 ? 'message' : 'messages'}`;
}

export function MailList({
  folder,
  searchQuery,
  filter,
  onFilterChange,
  emails,
  counts,
  selectedEmailId,
  onOpenEmail,
  onStar,
  starredEnabled,
  contactCircles,
  selectionMode,
  onToggleSelectionMode,
  checkedIds,
  onCheckAll,
  onBulkRead,
  onBulkArchive,
  onBulkSpam,
  onBulkNotSpam,
  onBulkDelete,
  onBulkMove,
  onEmptyTrash,
  onEmptySpam,
  onCancelSelection,
  onResetFilter,
  onClearSearch,
  serverSearchStatus,
  folders,
  folderLabels,
  previewLines,
  dateFormat,
  timeFormat,
}: MailListProps) {
  const [confirmEmptyFolder, setConfirmEmptyFolder] = useState<'trash' | 'spam' | null>(null);
  useEffect(() => {
    setConfirmEmptyFolder(null);
  }, [folder]);
  useEffect(() => {
    if (!confirmEmptyFolder) return undefined;
    const timer = window.setTimeout(() => setConfirmEmptyFolder(null), 4000);
    return () => window.clearTimeout(timer);
  }, [confirmEmptyFolder]);
  const query = searchQuery.trim();
  const title = query ? 'Search' : folderLabel(folder, folderLabels);
  const subtitle = getSubtitle(folder, counts, query, serverSearchStatus);
  const allChecked = emails.length > 0 && checkedIds.length === emails.length;
  const showFolderTag = Boolean(query) || folder === 'starred';
  const visibleFilters = starredEnabled
    ? FILTERS
    : FILTERS.filter((item) => item.id !== 'starred');
  const checkedSet = new Set(checkedIds);
  const checkedEmails = emails.filter((email) => checkedSet.has(email.id));
  // Mail in Trash cannot be brought back, so ask first. A search can list it too.
  const deletesForever = checkedEmails.some((email) => email.folder === 'trash');
  const deleteForever = useSecondClick(checkedIds.join(' '));
  const moveFolders = folders.filter(
    (item) =>
      item.id !== 'starred' &&
      !(checkedEmails.length > 0 && checkedEmails.every((email) => email.folder === item.id)),
  );
  const canBulkSpam =
    folders.some((item) => item.id === 'spam') &&
    checkedEmails.length > 0 &&
    checkedEmails.every(
      (email) =>
        email.folder !== 'spam' &&
        email.folder !== 'trash' &&
        email.folder !== 'sent' &&
        email.folder !== 'drafts',
    );
  const canBulkNotSpam =
    folder === 'spam' &&
    checkedEmails.length > 0 &&
    checkedEmails.every((email) => email.folder === 'spam');
  const emptyFolder: 'trash' | 'spam' | null =
    folder === 'trash' ? 'trash' : folder === 'spam' ? 'spam' : null;
  // The server can hold messages that are outside the download range.
  const serverTotal = folders.find((item) => item.id === folder)?.total ?? 0;
  const canEmptyFolder = emptyFolder !== null && !query && (emails.length > 0 || serverTotal > 0);
  const confirmingEmpty = emptyFolder !== null && confirmEmptyFolder === emptyFolder;

  const groups = useMemo(() => {
    const result: { label: string; items: Email[] }[] = [];
    emails.forEach((email) => {
      const label = dateGroupLabel(email.timestamp);
      const last = result[result.length - 1];
      if (last && last.label === label) last.items.push(email);
      else result.push({ label, items: [email] });
    });
    return result;
  }, [emails]);

  const countsForTabs: Record<MailFilter, number> = {
    all: counts.all,
    unread: counts.unread,
    starred: counts.starred,
  };

  const EmptyIcon = query
    ? Search
    : filter === 'unread'
      ? Coffee
      : folderIcon(folder);

  let emptyTitle = 'No Messages Here';
  let emptyText = 'Nothing to show in this folder right now.';
  let emptyAction: { label: string; onClick: () => void } | null = null;

  if (query) {
    if (serverSearchStatus === 'searching' && emails.length === 0) {
      emptyTitle = 'Searching the Server';
      emptyText = `Searching mail folders for “${query}”.`;
    } else {
      emptyTitle = 'No Messages Found';
      emptyText = `Nothing matched “${query}”. Try a different name or subject.`;
      emptyAction = { label: 'Clear Search', onClick: onClearSearch };
    }
  } else if (filter !== 'all' && counts.all > 0) {
    emptyTitle = filter === 'unread' ? 'You Are All Caught Up' : 'No Starred Messages Here';
    emptyText =
      filter === 'unread'
        ? 'There is nothing unread in this view. Enjoy the quiet.'
        : 'Tap the star on a message to keep it close.';
    emptyAction = { label: 'View All', onClick: onResetFilter };
  } else if (folder === 'inbox') {
    emptyTitle = 'Inbox Zero';
    emptyText = 'Nothing new right now. Enjoy the quiet.';
  } else if (folder === 'starred') {
    emptyTitle = 'No Starred Messages';
    emptyText = 'Tap the star on any message to find it quickly here.';
  } else if (folder === 'drafts') {
    emptyTitle = 'No Drafts';
    emptyText = 'Messages you save will wait for you here.';
  } else if (folder === 'sent') {
    emptyTitle = 'Nothing Sent Yet';
    emptyText = 'Messages you send will appear here.';
  } else if (folder === 'archive') {
    emptyTitle = 'Archive Is Empty';
    emptyText = 'Messages you archive will rest here, out of the way.';
  } else if (folder === 'spam') {
    emptyTitle = 'No Spam Found';
    emptyText = 'The inbox is in good shape.';
  } else if (folder === 'trash') {
    emptyTitle = 'Trash Is Empty';
    emptyText = 'Deleted messages will stay here until you remove them.';
  }

  const handleRowKeyDown = (event: KeyboardEvent<HTMLDivElement>, id: string) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onOpenEmail(id);
    }
  };

  const handleRowDragStart = (event: DragEvent<HTMLDivElement>, id: string) => {
    const ids = checkedIds.includes(id) ? checkedIds : [id];
    setMailDrag(event.dataTransfer, ids);
  };

  return (
    <section className="list-card" aria-label={`${title} messages`}>
      <header className="list-header">
        <div className="list-heading">
          <h1 className="list-title">{title}</h1>
          <p className="list-subtitle">{subtitle}</p>
        </div>

        {checkedIds.length > 0 ? (
          <div className="bulk-bar">
            <span className="bulk-count">{checkedIds.length} selected</span>
            <div className="bulk-actions">
              {/* The question needs this space in a narrow list. */}
              {!deleteForever.confirming && (
                <button
                  type="button"
                  className="bulk-text-btn"
                  onClick={onCheckAll}
                  title={allChecked ? 'Clear Selection' : 'Select All Messages'}
                >
                  {allChecked ? 'Clear' : 'Select All'}
                </button>
              )}
              <MoveToFolderMenu
                folders={moveFolders}
                onMove={onBulkMove}
                buttonClassName="bulk-icon-btn"
                iconOnly
                title="Move to Folder"
                ariaLabel="Move Selected Messages to Folder"
                menuLabel="Move selected messages to folder"
                disabled={moveFolders.length === 0}
              />
              {canBulkNotSpam && (
                <button
                  type="button"
                  className="bulk-text-btn bulk-not-spam-btn"
                  onClick={onBulkNotSpam}
                  title="Not Spam — Move to Inbox"
                  aria-label="Move Selected Messages to Inbox (Not Spam)"
                >
                  <Inbox size={14} />
                  <span>Not Spam</span>
                </button>
              )}
              {canBulkSpam && (
                <button
                  type="button"
                  className="bulk-icon-btn"
                  onClick={onBulkSpam}
                  title="Mark as Spam"
                  aria-label="Mark Selected Messages as Spam"
                >
                  <ShieldAlert size={16} />
                </button>
              )}
              <button
                type="button"
                className="bulk-icon-btn"
                onClick={onBulkRead}
                title="Mark as Read"
                aria-label="Mark Selected Messages as Read"
              >
                <Check size={16} />
              </button>
              {folder !== 'archive' && folder !== 'trash' && folder !== 'spam' && (
                <button
                  type="button"
                  className="bulk-icon-btn"
                  onClick={onBulkArchive}
                  title="Archive"
                  aria-label="Archive Selected Messages"
                >
                  <Archive size={16} />
                </button>
              )}
              <button
                type="button"
                className={cx(
                  'bulk-icon-btn is-danger',
                  deleteForever.confirming && 'is-confirming',
                )}
                onClick={() => {
                  if (deletesForever) deleteForever.click(onBulkDelete);
                  else onBulkDelete();
                }}
                title={deletesForever ? 'Delete Forever' : 'Move to Trash'}
                aria-label={
                  deleteForever.confirming
                    ? 'Click Again to Delete Forever'
                    : deletesForever
                      ? 'Delete Selected Messages Forever'
                      : 'Move Selected Messages to Trash'
                }
              >
                {deleteForever.confirming ? 'Click Again' : <Trash2 size={16} />}
              </button>
              <button
                type="button"
                className="bulk-icon-btn"
                onClick={onCancelSelection}
                title="Cancel Selection"
                aria-label="Cancel Selection"
              >
                <X size={16} />
              </button>
            </div>
          </div>
        ) : selectionMode ? (
          <div className="selection-hint">
            <span>Tap to select, then use Move or drag to a folder.</span>
            <button type="button" onClick={onToggleSelectionMode}>
              Done
            </button>
          </div>
        ) : (
          <div className="list-tabs-row">
            <div className="filter-tabs" role="tablist" aria-label="Filter messages">
              {visibleFilters.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === item.id}
                  className={cx('filter-tab', filter === item.id && 'is-active')}
                  onClick={() => onFilterChange(item.id)}
                >
                  <span>{item.label}</span>
                  {countsForTabs[item.id] > 0 && (
                    <span className="filter-count">{countsForTabs[item.id]}</span>
                  )}
                </button>
              ))}
            </div>
            <div className="list-tools">
              {canEmptyFolder && (
                <button
                  type="button"
                  className={cx('empty-folder-btn', confirmingEmpty && 'is-confirming')}
                  onClick={() => {
                    if (confirmingEmpty) {
                      setConfirmEmptyFolder(null);
                      if (emptyFolder === 'spam') onEmptySpam();
                      else onEmptyTrash();
                    } else {
                      setConfirmEmptyFolder(emptyFolder);
                    }
                  }}
                  title={`Delete All Messages in ${emptyFolder === 'spam' ? 'Spam' : 'Trash'} Forever`}
                  aria-label={`Delete All Messages in ${emptyFolder === 'spam' ? 'Spam' : 'Trash'} Forever`}
                >
                  <Trash2 size={14} />
                  {confirmingEmpty
                    ? 'Click Again to Empty'
                    : emptyFolder === 'spam'
                      ? 'Empty Spam'
                      : 'Empty Trash'}
                </button>
              )}
              <button
                type="button"
                className="icon-button small subtle"
                onClick={onToggleSelectionMode}
                title="Select Messages"
                aria-label="Select Messages"
              >
                <CheckSquare size={17} />
              </button>
            </div>
          </div>
        )}
      </header>

      <div className="mail-list-scroll">
        {emails.length === 0 ? (
          <div className="list-empty">
            <div className="list-empty-art" aria-hidden="true">
              <span className="list-empty-halo" />
              <EmptyIcon size={26} strokeWidth={1.7} />
            </div>
            <h3>{emptyTitle}</h3>
            <p>{emptyText}</p>
            {emptyAction && (
              <button type="button" className="btn subtle small-btn" onClick={emptyAction.onClick}>
                {emptyAction.label}
              </button>
            )}
          </div>
        ) : (
          groups.map((group) => (
            <div className="mail-group" key={group.label}>
              <div className="mail-group-label">{group.label}</div>
              {group.items.map((email) => {
                const selected = email.id === selectedEmailId;
                const checked = checkedIds.includes(email.id);
                const senderName = email.from.name || email.from.email;
                return (
                  <div
                    key={email.id}
                    className={cx(
                      'mail-row',
                      !email.read && 'is-unread',
                      selected && 'is-selected',
                      checked && 'is-checked',
                      selectionMode && 'is-selecting',
                      !starredEnabled && 'no-star',
                      !contactCircles && 'no-circles',
                    )}
                    draggable
                    onDragStart={(event) => handleRowDragStart(event, email.id)}
                    onClick={() => onOpenEmail(email.id)}
                    onKeyDown={(event) => handleRowKeyDown(event, email.id)}
                    role="button"
                    tabIndex={0}
                    aria-label={`${senderName}: ${email.subject || '(no subject)'}${email.read ? '' : ', unread'}`}
                    aria-pressed={selectionMode ? checked : selected}
                  >
                    <div className="mail-row-lead">
                      {selectionMode ? (
                        <span className={cx('select-box', checked && 'is-checked')} aria-hidden="true">
                          {checked && <Check size={13} strokeWidth={3} />}
                        </span>
                      ) : (
                        <span className="mail-avatar-wrap">
                          {contactCircles && (
                            <Avatar name={senderName} email={email.from.email} size="md" />
                          )}
                          {!email.read && <i className="unread-dot" aria-hidden="true" />}
                        </span>
                      )}
                    </div>

                    <div className="mail-row-main">
                      <div className="mail-row-top">
                        <span className="mail-sender">{senderName}</span>
                        <span className="mail-time">
                          {formatListTime(email.timestamp, new Date(), dateFormat, timeFormat)}
                        </span>
                      </div>
                      <div className="mail-subject-line">
                        <span className="mail-subject-text">
                          {email.subject || '(no subject)'}
                        </span>
                        {email.attachments.length > 0 && (
                          <Paperclip size={13} className="mail-clip" aria-label="Has attachments" />
                        )}
                      </div>
                      {previewLines > 0 && (
                        <p className={cx('mail-snippet', `lines-${previewLines}`)}>
                          {email.snippet || 'No preview text.'}
                        </p>
                      )}
                      {showFolderTag && (
                        <div className="mail-row-tags">
                          <span className="folder-chip">
                            {folderLabel(email.folder, folderLabels)}
                          </span>
                        </div>
                      )}
                    </div>

                    {starredEnabled && (
                      <button
                        type="button"
                        className={cx('mail-star', email.starred && 'is-starred')}
                        onClick={(event) => {
                          event.stopPropagation();
                          onStar(email.id);
                        }}
                        onKeyDown={(event) => event.stopPropagation()}
                        draggable={false}
                        onDragStart={(event) => {
                          event.preventDefault();
                          event.stopPropagation();
                        }}
                        title={email.starred ? 'Remove Star' : 'Add Star'}
                        aria-label={email.starred ? 'Remove Star' : 'Add Star'}
                        aria-pressed={email.starred}
                      >
                        <Star size={16} fill={email.starred ? 'currentColor' : 'none'} />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
