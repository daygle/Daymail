import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import {
  Bold,
  BookUser,
  CircleAlert,
  Italic,
  Link2,
  List,
  ListOrdered,
  Mail,
  Maximize2,
  Minimize2,
  Minus,
  Paperclip,
  Send,
  Underline,
  X,
} from 'lucide-react';
import type { ComposeButtonId, ComposeState, Contact } from '../types';
import { cx, escapeHtml, formatContact, parseAddressList, sanitizeSignatureHtml } from '../lib/utils';
import { AttachmentGlyph } from './AttachmentGlyph';

interface ComposePanelProps {
  compose: ComposeState;
  error: string | null;
  onChange: (patch: Partial<ComposeState>) => void;
  onClose: () => void;
  onSend: () => void;
  onSaveDraft: () => void;
  onToggleMinimize: () => void;
  onToggleExpand: () => void;
  onAddAttachments: (files: FileList | File[]) => void;
  onRemoveAttachment: (id: string) => void;
  busy?: 'send' | 'draft' | null;
  standalone?: boolean;
  hiddenButtons?: ComposeButtonId[];
  contacts?: Contact[];
}

type RecipientField = 'to' | 'cc' | 'bcc';

function composeTitle(mode: ComposeState['mode']): string {
  switch (mode) {
    case 'reply':
      return 'Reply';
    case 'replyAll':
      return 'Reply All';
    case 'forward':
      return 'Forward Message';
    case 'draft':
      return 'Edit Draft';
    default:
      return 'New Message';
  }
}

export function ComposePanel({
  compose,
  error,
  onChange,
  onClose,
  onSend,
  onSaveDraft,
  onToggleMinimize,
  onToggleExpand,
  onAddAttachments,
  onRemoveAttachment,
  busy = null,
  standalone = false,
  hiddenButtons = [],
  contacts = [],
}: ComposePanelProps) {
  const title = composeTitle(compose.mode);
  const hidden = new Set(hiddenButtons);
  const showBold = !hidden.has('bold');
  const showItalic = !hidden.has('italic');
  const showUnderline = !hidden.has('underline');
  const showBulletList = !hidden.has('bulletList');
  const showNumberList = !hidden.has('numberList');
  const showLink = !hidden.has('link');
  const showAttach = !hidden.has('attach');
  const showSaveDraft = !hidden.has('saveDraft');
  const showTextStyle = showBold || showItalic || showUnderline;
  const showLists = showBulletList || showNumberList;
  const hasFormatting = showTextStyle || showLists || showLink;
  const editorRef = useRef<HTMLDivElement | null>(null);
  const toInputRef = useRef<HTMLInputElement | null>(null);
  const ccInputRef = useRef<HTMLInputElement | null>(null);
  const bccInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const linkInputRef = useRef<HTMLInputElement | null>(null);
  const savedRangeRef = useRef<Range | null>(null);

  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [activeRecipient, setActiveRecipient] = useState<RecipientField | null>(null);
  const [suggestionIndex, setSuggestionIndex] = useState(0);
  const [formats, setFormats] = useState({
    bold: false,
    italic: false,
    underline: false,
    unordered: false,
    ordered: false,
  });

  useEffect(() => {
    if (compose.minimized) {
      setActiveRecipient(null);
      return;
    }
    const editor = editorRef.current;
    if (!editor) return;
    // The editor is remounted when a minimized message is restored, so load
    // the latest saved body whenever the panel becomes visible.
    editor.innerHTML = sanitizeSignatureHtml(compose.body);

    if (compose.mode === 'reply' || compose.mode === 'replyAll') {
      editor.focus();
      const selection = window.getSelection();
      if (selection) {
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    } else if (!compose.to && compose.mode !== 'draft') {
      toInputRef.current?.focus();
    }
    // Runs on mount (keyed by sessionId) and when restored from minimized.
  }, [compose.minimized]);

  const emitBody = () => {
    if (editorRef.current) onChange({ body: editorRef.current.innerHTML });
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const clipboard = event.clipboardData;
    if (!clipboard) return;
    const html = clipboard.getData('text/html');
    if (!html) return;
    event.preventDefault();
    const clean = sanitizeSignatureHtml(html);
    try {
      document.execCommand('insertHTML', false, clean);
    } catch {
      // Fall back to plain text when the browser does not support insertHTML.
      const text = clipboard.getData('text/plain');
      if (text) document.execCommand('insertText', false, text);
    }
    emitBody();
    refreshFormats();
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    const types = Array.from(event.dataTransfer?.types || []);
    if (types.includes('text/html') || types.includes('Files')) event.preventDefault();
  };

  const refreshFormats = () => {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection || !selection.anchorNode || !editor.contains(selection.anchorNode)) {
      return;
    }
    try {
      setFormats({
        bold: document.queryCommandState('bold'),
        italic: document.queryCommandState('italic'),
        underline: document.queryCommandState('underline'),
        unordered: document.queryCommandState('insertUnorderedList'),
        ordered: document.queryCommandState('insertOrderedList'),
      });
    } catch {
      // Formatting state is optional; ignore unsupported commands.
    }
  };

  const runCommand = (command: string, value?: string) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    try {
      document.execCommand(command, false, value);
    } catch {
      // Ignore unsupported editing commands.
    }
    emitBody();
    refreshFormats();
  };

  const saveSelection = () => {
    const selection = window.getSelection();
    const editor = editorRef.current;
    if (
      selection &&
      selection.rangeCount > 0 &&
      editor &&
      selection.anchorNode &&
      editor.contains(selection.anchorNode)
    ) {
      savedRangeRef.current = selection.getRangeAt(0).cloneRange();
    }
  };

  const applyLink = () => {
    const raw = linkUrl.trim();
    if (!raw) return;
    let url = raw;
    if (!/^(https?:\/\/|mailto:)/i.test(url)) url = `https://${url}`;
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      if (savedRangeRef.current) {
        try {
          selection.addRange(savedRangeRef.current);
        } catch {
          // The saved range may no longer be valid.
        }
      }
    }
    const hasText = Boolean(selection && !selection.isCollapsed && selection.toString().trim());
    try {
      if (hasText) {
        document.execCommand('createLink', false, url);
      } else {
        document.execCommand(
          'insertHTML',
          false,
          `<a href="${escapeHtml(url)}">${escapeHtml(url)}</a>`,
        );
      }
    } catch {
      // Ignore unsupported editing commands.
    }
    emitBody();
    savedRangeRef.current = null;
    setLinkUrl('');
    setLinkOpen(false);
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files && event.target.files.length > 0) {
      onAddAttachments(event.target.files);
    }
    event.target.value = '';
  };

  const recipientValue = (field: RecipientField) =>
    field === 'to' ? compose.to : field === 'cc' ? compose.cc : compose.bcc;

  const recipientInput = (field: RecipientField) =>
    field === 'to' ? toInputRef.current : field === 'cc' ? ccInputRef.current : bccInputRef.current;

  const suggestionsFor = (field: RecipientField) => {
    if (contacts.length === 0) return [];
    const value = recipientValue(field);
    const input = recipientInput(field);
    const caret =
      input && typeof input.selectionStart === 'number'
        ? Math.min(input.selectionStart, value.length)
        : value.length;
    const before = value.slice(0, caret);
    const match = before.match(/(?:^|[,;])\s*([^,;]*)$/);
    const token = (match ? match[1] : '').trim();
    const completed = parseAddressList(
      before.slice(0, match ? before.length - match[1].length : before.length),
    ).contacts.map((contact) => contact.email.toLowerCase());
    const query = token.toLowerCase();
    const seen = new Set<string>();
    const out: Contact[] = [];
    for (const item of contacts) {
      const email = String(item.email || '').trim();
      if (!email) continue;
      const key = email.toLowerCase();
      if (seen.has(key) || completed.includes(key)) continue;
      const name = String(item.name || '').trim();
      if (query && !name.toLowerCase().includes(query) && !key.includes(query)) continue;
      seen.add(key);
      out.push({ name, email });
      if (out.length >= 8) break;
    }
    return out;
  };

  const activeSuggestions = activeRecipient ? suggestionsFor(activeRecipient) : [];
  const highlightedSuggestion =
    activeSuggestions.length > 0 ? Math.min(suggestionIndex, activeSuggestions.length - 1) : 0;

  const updateRecipient = (field: RecipientField, value: string) => {
    if (field === 'to') onChange({ to: value });
    else if (field === 'cc') onChange({ cc: value });
    else onChange({ bcc: value });
  };

  const selectSuggestion = (contact: Contact) => {
    const field = activeRecipient;
    if (!field) return;
    const value = recipientValue(field);
    const input = recipientInput(field);
    const caret =
      input && typeof input.selectionStart === 'number'
        ? Math.min(input.selectionStart, value.length)
        : value.length;
    const before = value.slice(0, caret);
    const after = value.slice(caret);
    const match = before.match(/(?:^|[,;])\s*([^,;]*)$/);
    const prefix = before
      .slice(0, match ? before.length - match[1].length : before.length)
      .replace(/[\s,;]+$/, '');
    const chosen = formatContact(contact);
    let next = prefix ? `${prefix}, ${chosen}` : chosen;
    if (after.trim()) next += `, ${after.replace(/^[\s,;]+/, '')}`;
    else next += ', ';
    updateRecipient(field, next);
    setActiveRecipient(null);
    setSuggestionIndex(0);
    window.requestAnimationFrame(() => {
      const target =
        field === 'to' ? toInputRef.current : field === 'cc' ? ccInputRef.current : bccInputRef.current;
      target?.focus();
      try {
        target?.setSelectionRange(next.length, next.length);
      } catch {
        // Ignore selection errors in older engines.
      }
    });
  };

  const handleRecipientChange = (field: RecipientField, value: string) => {
    updateRecipient(field, value);
    setActiveRecipient(field);
    setSuggestionIndex(0);
  };

  const handleRecipientKeyDown = (
    field: RecipientField,
    event: KeyboardEvent<HTMLInputElement>,
  ) => {
    if (activeRecipient !== field || activeSuggestions.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSuggestionIndex((highlightedSuggestion + 1) % activeSuggestions.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSuggestionIndex(
        (highlightedSuggestion - 1 + activeSuggestions.length) % activeSuggestions.length,
      );
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      selectSuggestion(activeSuggestions[highlightedSuggestion]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setActiveRecipient(null);
    }
  };

  const renderRecipientSuggestions = (field: RecipientField) => {
    if (activeRecipient !== field || activeSuggestions.length === 0) return null;
    return (
      <div
        className="recipient-suggestions"
        id={`compose-${field}-suggestions`}
        role="listbox"
        aria-label="Address book suggestions"
      >
        {activeSuggestions.map((contact, index) => (
          <button
            key={contact.email}
            type="button"
            role="option"
            aria-selected={index === highlightedSuggestion}
            className={cx('recipient-suggestion', index === highlightedSuggestion && 'is-active')}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => selectSuggestion(contact)}
          >
            <strong>{contact.name || contact.email}</strong>
            {contact.name && <span>{contact.email}</span>}
          </button>
        ))}
      </div>
    );
  };

  const handleSubjectKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();
      const selection = window.getSelection();
      if (selection) {
        const range = document.createRange();
        range.selectNodeContents(editor);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
  };

  if (compose.minimized) {
    return (
      <section className="compose-panel is-minimized" aria-label={title}>
        <div className="compose-head">
          <button
            type="button"
            className="compose-head-main"
            onClick={onToggleMinimize}
            title="Restore Message"
          >
            <Mail size={16} />
            <span>{title}</span>
            {compose.subject.trim() && <small>· {compose.subject.trim()}</small>}
          </button>
          <div className="compose-head-actions">
            <button
              type="button"
              onClick={onToggleMinimize}
              aria-label="Restore Message"
              title="Restore"
            >
              <Maximize2 size={15} />
            </button>
            <button
              type="button"
              className="compose-close"
              onClick={onClose}
              disabled={Boolean(busy)}
              aria-label="Close Message"
              title="Save and Close"
            >
              <X size={16} />
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section
      className={cx('compose-panel', compose.expanded && 'is-expanded')}
      aria-label={title}
    >
      <div className="compose-head">
        <div className="compose-title">
          <Mail size={16} />
          <span>{title}</span>
        </div>
        <div className="compose-head-actions">
          {!standalone && (
            <button
              type="button"
              onClick={onToggleMinimize}
              aria-label="Minimize Message"
              title="Minimize"
            >
              <Minus size={15} />
            </button>
          )}
          {!standalone && (
            <button
              type="button"
              onClick={onToggleExpand}
              aria-label={compose.expanded ? 'Restore Message Size' : 'Expand Message'}
              title={compose.expanded ? 'Restore Size' : 'Expand'}
            >
              {compose.expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </button>
          )}
          <button
            type="button"
            className="compose-close"
            onClick={onClose}
            disabled={Boolean(busy)}
            aria-label="Close Message"
            title="Save and Close"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <div className="compose-body">
        <div className="compose-fields">
          <div className="compose-field">
            <label htmlFor="compose-to">To</label>
            <input
              id="compose-to"
              ref={toInputRef}
              value={compose.to}
              onChange={(event) => handleRecipientChange('to', event.target.value)}
              onFocus={() => {
                setActiveRecipient('to');
                setSuggestionIndex(0);
              }}
              onBlur={() => setActiveRecipient((current) => (current === 'to' ? null : current))}
              onKeyDown={(event) => handleRecipientKeyDown('to', event)}
              placeholder="Name or email address"
              autoComplete="off"
              spellCheck={false}
              aria-autocomplete="list"
              aria-expanded={activeRecipient === 'to' && activeSuggestions.length > 0}
              aria-controls={
                activeRecipient === 'to' && activeSuggestions.length > 0
                  ? 'compose-to-suggestions'
                  : undefined
              }
            />
            {contacts.length > 0 && (
              <button
                type="button"
                className="compose-addressbook-toggle"
                aria-label="Open Address Book"
                title="Open Address Book"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  toInputRef.current?.focus();
                  setSuggestionIndex(0);
                  setActiveRecipient('to');
                }}
              >
                <BookUser size={15} />
              </button>
            )}
            {!compose.showCc && !compose.showBcc && (
              <button
                type="button"
                className="compose-cc-toggle"
                onClick={() => onChange({ showCc: true, showBcc: true })}
              >
                Cc Bcc
              </button>
            )}
            {renderRecipientSuggestions('to')}
          </div>

          {compose.showCc && (
            <div className="compose-field">
              <label htmlFor="compose-cc">Cc</label>
              <input
                id="compose-cc"
                ref={ccInputRef}
                value={compose.cc}
                onChange={(event) => handleRecipientChange('cc', event.target.value)}
                onFocus={() => {
                  setActiveRecipient('cc');
                  setSuggestionIndex(0);
                }}
                onBlur={() => setActiveRecipient((current) => (current === 'cc' ? null : current))}
                onKeyDown={(event) => handleRecipientKeyDown('cc', event)}
                placeholder="Add people to copy"
                autoComplete="off"
                spellCheck={false}
                aria-autocomplete="list"
                aria-expanded={activeRecipient === 'cc' && activeSuggestions.length > 0}
                aria-controls={
                  activeRecipient === 'cc' && activeSuggestions.length > 0
                    ? 'compose-cc-suggestions'
                    : undefined
                }
              />
              <button
                type="button"
                className="compose-field-clear"
                onClick={() => onChange({ cc: '', showCc: false })}
                aria-label="Hide Cc"
                title="Hide Cc"
              >
                <X size={14} />
              </button>
              {renderRecipientSuggestions('cc')}
            </div>
          )}

          {compose.showBcc && (
            <div className="compose-field">
              <label htmlFor="compose-bcc">Bcc</label>
              <input
                id="compose-bcc"
                ref={bccInputRef}
                value={compose.bcc}
                onChange={(event) => handleRecipientChange('bcc', event.target.value)}
                onFocus={() => {
                  setActiveRecipient('bcc');
                  setSuggestionIndex(0);
                }}
                onBlur={() => setActiveRecipient((current) => (current === 'bcc' ? null : current))}
                onKeyDown={(event) => handleRecipientKeyDown('bcc', event)}
                placeholder="Add people privately"
                autoComplete="off"
                spellCheck={false}
                aria-autocomplete="list"
                aria-expanded={activeRecipient === 'bcc' && activeSuggestions.length > 0}
                aria-controls={
                  activeRecipient === 'bcc' && activeSuggestions.length > 0
                    ? 'compose-bcc-suggestions'
                    : undefined
                }
              />
              <button
                type="button"
                className="compose-field-clear"
                onClick={() => onChange({ bcc: '', showBcc: false })}
                aria-label="Hide Bcc"
                title="Hide Bcc"
              >
                <X size={14} />
              </button>
              {renderRecipientSuggestions('bcc')}
            </div>
          )}

          <div className="compose-field subject-field">
            <input
              aria-label="Subject"
              value={compose.subject}
              onChange={(event) => onChange({ subject: event.target.value })}
              onKeyDown={handleSubjectKeyDown}
              placeholder="Subject"
              autoComplete="off"
            />
          </div>
        </div>

        {error && (
          <div className="compose-error" role="alert">
            <CircleAlert size={15} />
            <span>{error}</span>
          </div>
        )}

        {compose.attachments.length > 0 && (
          <div className="compose-attachments">
            {compose.attachments.map((attachment) => (
              <span className="compose-attachment" key={attachment.id}>
                <AttachmentGlyph name={attachment.name} mime={attachment.mime} size="sm" />
                <span className="compose-attachment-name">{attachment.name}</span>
                <button
                  type="button"
                  onClick={() => onRemoveAttachment(attachment.id)}
                  aria-label={`Remove ${attachment.name}`}
                  title="Remove Attachment"
                >
                  <X size={13} />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="compose-editor-wrap">
          <div
            ref={editorRef}
            className="compose-editor"
            contentEditable
            suppressContentEditableWarning
            role="textbox"
            aria-multiline="true"
            aria-label="Message body"
            data-placeholder="Write a message…"
            onInput={() => {
              emitBody();
              refreshFormats();
            }}
            onPaste={handlePaste}
            onDrop={handleDrop}
            onKeyUp={refreshFormats}
            onMouseUp={refreshFormats}
            onFocus={refreshFormats}
          />
        </div>
      </div>

      <div className="compose-toolbar-wrap">
        {linkOpen && showLink && (
          <form
            className="link-popover"
            onSubmit={(event) => {
              event.preventDefault();
              applyLink();
            }}
          >
            <Link2 size={15} />
            <input
              ref={linkInputRef}
              value={linkUrl}
              onChange={(event) => setLinkUrl(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setLinkOpen(false);
                  setLinkUrl('');
                  editorRef.current?.focus();
                }
              }}
              placeholder="Paste a link"
              aria-label="Link address"
              autoFocus
              spellCheck={false}
            />
            <button type="submit" className="link-apply-btn">
              Add
            </button>
            <button
              type="button"
              className="link-close-btn"
              onClick={() => {
                setLinkOpen(false);
                setLinkUrl('');
                editorRef.current?.focus();
              }}
              aria-label="Cancel link"
            >
              <X size={14} />
            </button>
          </form>
        )}

        {hasFormatting && (
          <div className="compose-toolbar" role="toolbar" aria-label="Text formatting">
            {showBold && (
              <button
                type="button"
                className={cx('format-btn', formats.bold && 'is-active')}
                title="Bold"
                aria-label="Bold"
                aria-pressed={formats.bold}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => runCommand('bold')}
              >
                <Bold size={16} />
              </button>
            )}
            {showItalic && (
              <button
                type="button"
                className={cx('format-btn', formats.italic && 'is-active')}
                title="Italic"
                aria-label="Italic"
                aria-pressed={formats.italic}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => runCommand('italic')}
              >
                <Italic size={16} />
              </button>
            )}
            {showUnderline && (
              <button
                type="button"
                className={cx('format-btn', formats.underline && 'is-active')}
                title="Underline"
                aria-label="Underline"
                aria-pressed={formats.underline}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => runCommand('underline')}
              >
                <Underline size={16} />
              </button>
            )}
            {showTextStyle && (showLists || showLink) && (
              <span className="format-divider" aria-hidden="true" />
            )}
            {showBulletList && (
              <button
                type="button"
                className={cx('format-btn', formats.unordered && 'is-active')}
                title="Bulleted List"
                aria-label="Bulleted List"
                aria-pressed={formats.unordered}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => runCommand('insertUnorderedList')}
              >
                <List size={16} />
              </button>
            )}
            {showNumberList && (
              <button
                type="button"
                className={cx('format-btn', formats.ordered && 'is-active')}
                title="Numbered List"
                aria-label="Numbered List"
                aria-pressed={formats.ordered}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => runCommand('insertOrderedList')}
              >
                <ListOrdered size={16} />
              </button>
            )}
            {showLists && showLink && <span className="format-divider" aria-hidden="true" />}
            {showLink && (
              <button
                type="button"
                className={cx('format-btn', linkOpen && 'is-active')}
                title="Add a Link"
                aria-label="Add a Link"
                aria-pressed={linkOpen}
                onMouseDown={(event) => {
                  event.preventDefault();
                  saveSelection();
                }}
                onClick={() => setLinkOpen((value) => !value)}
              >
                <Link2 size={16} />
              </button>
            )}
          </div>
        )}

        <div className="compose-footer">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="visually-hidden"
            onChange={handleFileChange}
            tabIndex={-1}
            aria-hidden="true"
          />
          {showAttach && (
            <button
              type="button"
              className="compose-attach-btn"
              onClick={() => fileInputRef.current?.click()}
              disabled={Boolean(busy)}
              title="Attach Files (Up to 1 MB Each)"
            >
              <Paperclip size={17} />
              <span>Attach</span>
            </button>
          )}
          <div className="compose-footer-right">
            {showSaveDraft && (
              <button
                type="button"
                className="btn ghost compose-draft-btn"
                onClick={onSaveDraft}
                disabled={Boolean(busy)}
              >
                {busy === 'draft' ? 'Saving…' : 'Save Draft'}
              </button>
            )}
            <button
              type="button"
              className="btn primary send-btn"
              onClick={onSend}
              disabled={Boolean(busy)}
            >
              <Send size={16} />
              <span>{busy === 'send' ? 'Sending…' : 'Send'}</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
