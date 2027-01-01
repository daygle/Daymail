import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ChevronDown,
  Code2,
  Download,
  Forward,
  Inbox,
  Mail,
  MailOpen,
  PencilLine,
  Reply,
  ReplyAll,
  ShieldAlert,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import type {
  Attachment,
  Contact,
  DateFormat,
  Email,
  FolderId,
  FolderMeta,
  MailViewButtonId,
  TimeFormat,
} from '../types';
import {
  cx,
  contactLabel,
  formatFileSize,
  formatFullDate,
  prepareEmailHtml,
} from '../lib/utils';
import { useSecondClick } from '../lib/second-click';
import { AttachmentGlyph } from './AttachmentGlyph';
import { Avatar } from './Avatar';
import { MoveToFolderMenu } from './MoveToFolderMenu';

interface ReaderPaneProps {
  email: Email | null;
  onArchive: (id: string) => void;
  onDelete: (id: string) => void;
  onRestore: (id: string) => void;
  onSpam: (id: string) => void;
  onToggleRead: (id: string) => void;
  onToggleStar: (id: string) => void;
  starredEnabled: boolean;
  contactCircles: boolean;
  onMove: (id: string, target: FolderId) => void;
  onReply: (email: Email) => void;
  onReplyAll: (email: Email) => void;
  onForward: (email: Email) => void;
  onEditDraft: (email: Email) => void;
  onDownload: (attachment: Attachment) => void;
  onDownloadEmail: (email: Email) => void;
  downloadingEmail?: boolean;
  onViewSource: (email: Email) => void;
  hiddenButtons: MailViewButtonId[];
  self: Contact;
  folders: FolderMeta[];
  folderLabels: Record<string, string>;
  dateFormat: DateFormat;
  timeFormat: TimeFormat;
  bodyLoading?: boolean;
}

export function ReaderPane({
  email,
  onArchive,
  onDelete,
  onRestore,
  onSpam,
  onToggleRead,
  onToggleStar,
  starredEnabled,
  contactCircles,
  onMove,
  onReply,
  onReplyAll,
  onForward,
  onEditDraft,
  onDownload,
  onDownloadEmail,
  downloadingEmail = false,
  onViewSource,
  hiddenButtons,
  self,
  folders,
  folderLabels,
  dateFormat,
  timeFormat,
  bodyLoading = false,
}: ReaderPaneProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [showRemoteImages, setShowRemoteImages] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const deleteForever = useSecondClick(email?.id ?? '');

  useEffect(() => {
    setDetailsOpen(false);
    setShowRemoteImages(false);
    scrollRef.current?.scrollTo({ top: 0 });
  }, [email?.id]);

  const rawBody = email?.body ?? '';
  const { html: sanitizedBody, hasRemoteContent } = useMemo(
    () => prepareEmailHtml(rawBody, { allowRemoteImages: showRemoteImages }),
    [rawBody, showRemoteImages],
  );

  if (!email) {
    return (
      <section className="reader-card reader-empty" aria-label="Message Preview">
        <div className="empty-art" aria-hidden="true">
          <span className="empty-ring ring-a" />
          <span className="empty-ring ring-b" />
          <div className="empty-tile">
            <Mail size={38} strokeWidth={1.6} />
          </div>
          <span className="empty-spark spark-a">
            <Sparkles size={17} />
          </span>
          <span className="empty-spark spark-b">
            <Star size={13} />
          </span>
        </div>
        <h2>Select a Message</h2>
        <p>
          Choose a message from the list to read it here. Reply or forward without leaving the
          page when you are ready.
        </p>
        <div className="empty-tip">
          <kbd>C</kbd>
          <span>Start a new message from anywhere</span>
        </div>
      </section>
    );
  }

  const folder = email.folder;
  const isDraft = folder === 'drafts';
  const canArchive = folder === 'inbox' || folder === 'sent';
  const canSpam =
    folders.some((item) => item.id === 'spam') &&
    !isDraft &&
    folder !== 'spam' &&
    folder !== 'trash' &&
    folder !== 'sent';
  const showRestore = folder === 'archive' || folder === 'spam' || folder === 'trash';
  const restoreLabel = folder === 'spam' ? 'Not Spam' : folder === 'trash' ? 'Restore' : 'Move to Inbox';
  const deleteLabel = folder === 'trash' ? 'Delete Forever' : isDraft ? 'Delete Draft' : 'Delete';
  const selfEmail = self.email.toLowerCase();
  const otherTo = email.to.filter((contact) => contact.email.toLowerCase() !== selfEmail);
  const ccCount = email.cc?.length ?? 0;
  const senderName = email.from.name || email.from.email;
  const recipientSummary =
    otherTo.length === 0
      ? email.to.length === 0
        ? 'to undisclosed recipients'
        : 'to me'
      : `to ${otherTo
          .slice(0, 2)
          .map((contact) => contact.name || contact.email)
          .join(', ')}${otherTo.length > 2 ? ` +${otherTo.length - 2}` : ''}${
          ccCount > 0 ? ` · ${ccCount} cc` : ''
        }`;

  const replyAllOthers = [...email.to, ...(email.cc ?? [])].filter(
    (contact) =>
      contact.email.toLowerCase() !== selfEmail &&
      contact.email.toLowerCase() !== email.from.email.toLowerCase(),
  );
  const canReplyAll = replyAllOthers.length > 0;
  const canReply = !isDraft && folder !== 'trash' && folder !== 'spam';
  const hidden = new Set(hiddenButtons);
  const showReply = canReply && !hidden.has('reply');
  const showReplyAll = canReply && canReplyAll && !hidden.has('replyAll');
  const showForward = canReply && !hidden.has('forward');
  const showReplyFooter = showReply || showReplyAll || showForward;
  const showRestoreFooter = !isDraft && !canReply && showRestore && !hidden.has('restore');
  const hasFooter = isDraft || showReplyFooter || showRestoreFooter;
  const moveFolders = folders.filter((item) => item.id !== 'starred' && item.id !== email.folder);

  return (
    <section className="reader-card" aria-label="Message Preview">
      <div className="reader-toolbar">
        <span className="reader-folder-badge">{folderLabels[folder] ?? folder}</span>
        <div className="reader-actions">
          {canArchive && !hidden.has('archive') && (
            <button
              type="button"
              className="reader-action"
              onClick={() => onArchive(email.id)}
              title="Archive"
            >
              <Archive size={16} />
              <span>Archive</span>
            </button>
          )}
          {canSpam && !hidden.has('spam') && (
            <button
              type="button"
              className="reader-action"
              onClick={() => onSpam(email.id)}
              title="Mark as Spam"
            >
              <ShieldAlert size={16} />
              <span>Spam</span>
            </button>
          )}
          {showRestore && !hidden.has('restore') && (
            <button
              type="button"
              className="reader-action"
              onClick={() => onRestore(email.id)}
              title={restoreLabel}
            >
              <Inbox size={16} />
              <span>{restoreLabel}</span>
            </button>
          )}
          {!hidden.has('move') && (
            <MoveToFolderMenu
              folders={moveFolders}
              onMove={(target) => onMove(email.id, target)}
              buttonClassName="reader-action"
              title="Move to Folder"
              ariaLabel="Move message to folder"
              menuLabel="Move message to folder"
              disabled={moveFolders.length === 0}
            />
          )}
          {!isDraft && !hidden.has('read') && (
            <button
              type="button"
              className="reader-action"
              onClick={() => onToggleRead(email.id)}
              title={email.read ? 'Mark as Unread' : 'Mark as Read'}
            >
              {email.read ? <MailOpen size={16} /> : <Mail size={16} />}
              <span>{email.read ? 'Mark Unread' : 'Mark Read'}</span>
            </button>
          )}
          {starredEnabled && !hidden.has('star') && (
            <button
              type="button"
              className={cx('reader-action', email.starred && 'is-starred')}
              onClick={() => onToggleStar(email.id)}
              title={email.starred ? 'Remove Star' : 'Add Star'}
              aria-pressed={email.starred}
            >
              <Star size={16} fill={email.starred ? 'currentColor' : 'none'} />
              <span>{email.starred ? 'Starred' : 'Star'}</span>
            </button>
          )}
          {!hidden.has('download') && (
            <button
              type="button"
              className="reader-action"
              onClick={() => onDownloadEmail(email)}
              disabled={downloadingEmail}
              title="Download Email (.eml)"
              aria-label={downloadingEmail ? 'Downloading Email' : 'Download Email (.eml)'}
            >
              <Download size={16} />
              <span>{downloadingEmail ? 'Downloading…' : 'Download'}</span>
            </button>
          )}
          {!hidden.has('source') && (
            <button
              type="button"
              className="reader-action"
              onClick={() => onViewSource(email)}
              title="View Source"
              aria-label="View Source"
            >
              <Code2 size={16} />
              <span>Source</span>
            </button>
          )}
          {!hidden.has('delete') && (
            <button
              type="button"
              className={cx(
                'reader-action is-danger',
                deleteForever.confirming && 'is-confirming',
              )}
              onClick={() => {
                // Mail in Trash cannot be brought back, so ask first.
                if (folder === 'trash') deleteForever.click(() => onDelete(email.id));
                else onDelete(email.id);
              }}
              title={deleteLabel}
            >
              <Trash2 size={16} />
              <span>{deleteForever.confirming ? 'Click Again to Delete' : deleteLabel}</span>
            </button>
          )}
        </div>
      </div>

      <div className="reader-scroll" ref={scrollRef}>
        <article className="reader-inner">
          {isDraft && (
            <div className="reader-topline">
              <span className="label-chip label-draft">Draft</span>
            </div>
          )}

          <h1 className="reader-subject">{email.subject || '(no subject)'}</h1>

          <div className="reader-sender">
            {contactCircles && <Avatar name={senderName} email={email.from.email} size="lg" />}
            <div className="reader-sender-main">
              <div className="reader-sender-name">
                <strong>{senderName}</strong>
                {email.from.name && <span>&lt;{email.from.email}&gt;</span>}
              </div>
              <button
                type="button"
                className="recipient-toggle"
                onClick={() => setDetailsOpen((value) => !value)}
                aria-expanded={detailsOpen}
              >
                <span>{recipientSummary}</span>
                <ChevronDown size={14} className={cx(detailsOpen && 'is-open')} />
              </button>
            </div>
            <time className="reader-date" dateTime={email.timestamp}>
              {formatFullDate(email.timestamp, dateFormat, timeFormat)}
            </time>
          </div>

          {detailsOpen && (
            <dl className="recipient-details">
              <div>
                <dt>From</dt>
                <dd>{contactLabel(email.from)}</dd>
              </div>
              <div>
                <dt>To</dt>
                <dd>
                  {email.to.length > 0
                    ? email.to.map(contactLabel).join(', ')
                    : 'Undisclosed recipients'}
                </dd>
              </div>
              {email.cc && email.cc.length > 0 && (
                <div>
                  <dt>Cc</dt>
                  <dd>{email.cc.map(contactLabel).join(', ')}</dd>
                </div>
              )}
              {email.bcc && email.bcc.length > 0 && (
                <div>
                  <dt>Bcc</dt>
                  <dd>{email.bcc.map(contactLabel).join(', ')}</dd>
                </div>
              )}
              <div>
                <dt>Date</dt>
                <dd>{formatFullDate(email.timestamp, dateFormat, timeFormat)}</dd>
              </div>
            </dl>
          )}

          {bodyLoading ? (
            <p className="email-empty">Loading message...</p>
          ) : (
            <>
              {hasRemoteContent && !showRemoteImages && (
                <div className="remote-images-bar" role="status">
                  <ShieldAlert size={17} aria-hidden="true" />
                  <div className="remote-images-copy">
                    <strong>Remote images are blocked</strong>
                    <span>Remote images can track when a message is opened.</span>
                  </div>
                  <button
                    type="button"
                    className="btn subtle small-btn"
                    onClick={() => setShowRemoteImages(true)}
                  >
                    Show Images
                  </button>
                </div>
              )}
              <div
                className="email-body"
                // Body HTML is sanitized above with DOMPurify. Remote media is
                // removed unless the reader chooses to show it.
                dangerouslySetInnerHTML={{
                  __html: sanitizedBody || '<p class="email-empty">This message has no content.</p>',
                }}
              />
            </>
          )}

          {email.attachments.length > 0 && (
            <div className="attachments-block">
              <div className="attachments-head">
                <span>Attachments</span>
                <span className="attachments-count">{email.attachments.length}</span>
              </div>
              <div className="attachments-grid">
                {email.attachments.map((attachment) => (
                  <button
                    key={attachment.id}
                    type="button"
                    className="attachment-card"
                    onClick={() => onDownload(attachment)}
                    title={`Download ${attachment.name}`}
                  >
                    <AttachmentGlyph name={attachment.name} mime={attachment.mime} />
                    <span className="attachment-info">
                      <span className="attachment-name">{attachment.name}</span>
                      <span className="attachment-size">{formatFileSize(attachment.size)}</span>
                    </span>
                    <span className="attachment-download" aria-hidden="true">
                      <Download size={16} />
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </article>
      </div>

      {hasFooter && (
        <footer className="reader-footer">
          {isDraft ? (
            <>
              <button
                type="button"
                className="btn primary"
                onClick={() => onEditDraft(email)}
              >
                <PencilLine size={16} />
                Continue Writing
              </button>
              <span className="reader-footer-note">Saved in Drafts · not sent yet</span>
            </>
          ) : canReply ? (
            <>
              <div className="reply-actions">
                {showReply && (
                  <button
                    type="button"
                    className="btn reply-primary"
                    onClick={() => onReply(email)}
                  >
                    <Reply size={16} />
                    Reply
                  </button>
                )}
                {showReplyAll && (
                  <button
                    type="button"
                    className="btn ghost reply-secondary"
                    onClick={() => onReplyAll(email)}
                  >
                    <ReplyAll size={16} />
                    Reply All
                  </button>
                )}
                {showForward && (
                  <button
                    type="button"
                    className="btn ghost reply-secondary"
                    onClick={() => onForward(email)}
                  >
                    <Forward size={16} />
                    Forward
                  </button>
                )}
              </div>
              <span className="reader-footer-note">Replying as {self.name || self.email}</span>
            </>
          ) : (
            <>
              <button
                type="button"
                className="btn ghost"
                onClick={() => onRestore(email.id)}
              >
                <Inbox size={16} />
                {restoreLabel}
              </button>
              <span className="reader-footer-note">
                {folder === 'trash'
                  ? 'Restore this message to reply or forward it.'
                  : 'Move this message to Inbox to reply or forward it.'}
              </span>
            </>
          )}
        </footer>
      )}
    </section>
  );
}
