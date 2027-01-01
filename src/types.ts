export type View = 'mail' | 'calendar';

export type MailFolder = 'inbox' | 'sent' | 'drafts' | 'archive' | 'spam' | 'trash';
export type FolderId = MailFolder | 'starred' | (string & {});
export type MailFilter = 'all' | 'unread' | 'starred';

export interface Contact {
  name: string;
  email: string;
}

export interface Attachment {
  id: string;
  name: string;
  size: number;
  mime: string;
  url?: string;
  dataUrl?: string;
}

export interface Email {
  id: string;
  folder: FolderId;
  from: Contact;
  to: Contact[];
  cc?: Contact[];
  bcc?: Contact[];
  subject: string;
  snippet: string;
  body: string;
  timestamp: string;
  read: boolean;
  starred: boolean;
  attachments: Attachment[];
}

export interface Calendar {
  id: string;
  name: string;
  color: string;
}

export type EventEditScope = 'single' | 'series';

export interface CalendarEvent {
  id: string;
  title: string;
  date: string;
  endDate?: string;
  startTime: string;
  endTime: string;
  allDay: boolean;
  calendarId: string;
  location: string;
  notes: string;
  guests: string[];
  reminderMinutes?: number | null;
  recurring?: boolean;
  scope?: EventEditScope;
}

export type CalendarViewMode = 'month' | 'week' | 'agenda';

export type ComposeMode = 'new' | 'reply' | 'replyAll' | 'forward' | 'draft';

export interface ComposeBaseline {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  attachmentIds: string[];
}

export interface ComposeState {
  sessionId: string;
  draftId?: string;
  mode: ComposeMode;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
  attachments: Attachment[];
  showCc: boolean;
  showBcc: boolean;
  minimized: boolean;
  expanded: boolean;
  signatureHtml?: string;
  baseline?: ComposeBaseline;
}

export type ToastTone = 'success' | 'info' | 'error';

export interface ComposeCompletedEvent {
  message: string;
  tone: ToastTone;
}

export interface ComposeWindowState {
  compose: ComposeState;
  accountId: string;
}

/** A message that Daymail gives back to the editor. */
export interface ReturnedMessage {
  id: string;
  accountId: string;
  label: string;
  compose: ComposeState;
}

export interface OutgoingMessage {
  accountId: string;
  label: string;
  /** The files are only in `compose`, because they can be large. */
  message: Omit<ComposePayload, 'accountId' | 'attachments'>;
  compose: ComposeState;
}

export type OutboxEvent =
  | { status: 'waiting'; id: string; accountId: string; label: string; seconds: number }
  | { status: 'sending'; id: string; accountId: string; label: string }
  | {
      status: 'sent';
      id: string;
      accountId: string;
      label: string;
      draftId?: string;
      result: SentResult;
    }
  | ({ status: 'failed'; error: string } & ReturnedMessage);

export type EventDeleteChange =
  | { status: 'deleted'; id: string; accountId: string; result: CalendarChangeResult }
  | { status: 'failed'; id: string; accountId: string; error: string };

export interface RestoredMessage {
  label: string;
  accountId: string;
  /** False when the draft could not be saved. Daymail then tries again later. */
  saved: boolean;
}

export interface Toast {
  id: number;
  message: string;
  tone?: ToastTone;
  actionLabel?: string;
  onAction?: () => void;
  /** How long the message shows, in milliseconds. */
  duration?: number;
  /** Newer messages do not push this one out. */
  keep?: boolean;
}

export type EventModalState =
  | { mode: 'create'; date: string; startTime?: string; endTime?: string; allDay?: boolean }
  | { mode: 'edit'; eventId: string };

export interface FolderMeta {
  id: FolderId;
  label: string;
  name?: string;
  parent?: FolderId;
  total?: number;
}

// ---------------------------------------------------------------------------
// Real account types (IMAP, SMTP, CalDAV)
// ---------------------------------------------------------------------------

export interface AccountEndpoint {
  host: string;
  port: number;
  secure: boolean;
  username?: string;
  password?: string;
  hasPassword?: boolean;
}

export interface AccountDavEndpoint {
  url: string;
  username?: string;
  password?: string;
  hasPassword?: boolean;
}

export type AccountAuth = 'password' | 'oauth';
export type OAuthProvider = 'google' | 'microsoft';
export type MailRole = 'inbox' | 'sent' | 'drafts' | 'archive' | 'spam' | 'trash';
export type FolderRoleOverrides = Partial<Record<MailRole, string>>;

export interface AccountFolderChoice {
  path: string;
  label: string;
}

export interface SyncFolderChoice {
  id: FolderId;
  label: string;
  parent?: FolderId;
  required?: boolean;
}

export type EmailRuleField = 'from' | 'subject' | 'to';

export interface EmailRule {
  id: string;
  field: EmailRuleField;
  contains: string;
  target: string;
}

export type SignatureFormat = 'text' | 'html';

export interface OutOfOfficeSettings {
  enabled: boolean;
  subject: string;
  format: SignatureFormat;
  message: string;
  messageHtml: string;
  startDate: string;
  endDate: string;
}

export interface OAuthAppInfo {
  configured: boolean;
  clientId: string;
  hasSecret: boolean;
}

export interface OAuthAppsInfo {
  google: OAuthAppInfo;
  microsoft: OAuthAppInfo;
}

export interface OAuthSaveAppInput {
  provider: OAuthProvider;
  clientId: string;
  clientSecret?: string;
}

export interface AccountConfig {
  id?: string;
  name: string;
  email: string;
  auth?: AccountAuth;
  provider?: OAuthProvider;
  imap: AccountEndpoint;
  smtp: AccountEndpoint;
  caldav: AccountDavEndpoint;
  carddav?: AccountDavEndpoint;
  allowSelfSigned: boolean;
  folderRoles?: FolderRoleOverrides;
  syncFolders?: string[];
  signature?: string;
  signatureHtml?: string;
  signatureFormat?: SignatureFormat;
  favoriteFolders?: string[];
  rules?: EmailRule[];
  outOfOffice?: OutOfOfficeSettings;
}

export type AccountPublic = AccountConfig & {
  id: string;
  unread?: number;
  folderCounts?: Record<string, number>;
  folders?: FolderMeta[];
};

export interface AccountInput extends AccountConfig {
  password?: string;
}

export interface ConnectionCheck {
  ok: boolean;
  skipped?: boolean;
  detail?: string;
  error?: string;
}

export interface AccountTestResult {
  imap: ConnectionCheck;
  smtp: ConnectionCheck;
  caldav: ConnectionCheck;
  carddav: ConnectionCheck;
}

export interface MailSyncResult {
  folders: FolderMeta[];
  emails: Email[];
  matchedIds?: string[];
}

export interface FolderMutationResult extends MailSyncResult {
  account: AccountPublic;
  folderId?: FolderId;
  renamedFolders?: Record<string, string>;
}

export interface FolderActionOutcome {
  ok: boolean;
  error?: string;
  folderId?: FolderId;
}

export interface MailActionResult {
  folders?: FolderMeta[];
}

export interface EmptyFolderResult extends MailActionResult {
  emptied: number;
}

export type AccentColor = 'ember' | 'blue' | 'teal' | 'violet' | 'rose';
export type DateFormat =
  | 'mdy-abbr'
  | 'mdy-full'
  | 'mdy-slash'
  | 'mdy-nopad'
  | 'mdy-short'
  | 'dmy-abbr'
  | 'dmy-full'
  | 'dmy-slash'
  | 'dmy-nopad'
  | 'dmy-short'
  | 'ymd-dash'
  | 'ymd-slash';
export type TimeFormat = '12h' | '12h-pad' | '24h' | '24h-nopad';
export type MailCheckInterval = 0 | 15 | 30 | 60 | 300 | 900 | 1800 | 3600;
export type MailDownloadRange = '1m' | '2m' | '3m' | '6m' | 'all';
/** Size limit for all attachments of one message together, in MB. */
export type MaxAttachmentMb = 5 | 10 | 20 | 25 | 50 | 100;

export type UndoSendSeconds = 0 | 5 | 10 | 20 | 30;
export type MailListPreviewLines = 0 | 1 | 2 | 3;
export type MailViewButtonId =
  | 'reply'
  | 'replyAll'
  | 'forward'
  | 'archive'
  | 'spam'
  | 'restore'
  | 'move'
  | 'read'
  | 'star'
  | 'download'
  | 'source'
  | 'delete';
export type ComposeButtonId =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'bulletList'
  | 'numberList'
  | 'link'
  | 'attach'
  | 'saveDraft';

export interface AppSettings {
  closeToTray: boolean;
  startWithWindows: boolean;
  emptyTrashOnExit: boolean;
  emptySpamOnExit: boolean;
  accentColor: AccentColor;
  mailCheckInterval: MailCheckInterval;
  instantMail: boolean;
  mailListPreviewLines: MailListPreviewLines;
  mailDownloadRange: MailDownloadRange;
  maxAttachmentMb: MaxAttachmentMb;
  undoSendSeconds: UndoSendSeconds;
  dateFormat: DateFormat;
  timeFormat: TimeFormat;
  replyInNewWindow: boolean;
  showFolderCounts: boolean;
  starredEmails: boolean;
  contactCircles: boolean;
  spellCheck: boolean;
  /** "system", or the code of a dictionary such as "en-AU". */
  spellCheckLanguage: string;
  hiddenMailButtons: MailViewButtonId[];
  hiddenComposeButtons: ComposeButtonId[];
}

export interface SpellCheckLanguages {
  /** Codes of all dictionaries. Empty where the system picks the language (macOS). */
  available: string[];
  /** The dictionary for the system language, or an empty string without one. */
  system: string;
}

export type InstantMailAccountState =
  | 'connected'
  | 'connecting'
  | 'reconnecting'
  | 'unsupported'
  | 'off';

export interface InstantMailAccountStatus {
  accountId: string;
  name: string;
  email: string;
  status: InstantMailAccountState;
}

export interface InstantMailStatus {
  enabled: boolean;
  accounts: InstantMailAccountStatus[];
}

export interface MailtoLink {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  body: string;
}

export interface SetDefaultMailResult {
  settingsOpened: boolean;
}

export interface DesktopShortcutStatus {
  supported: boolean;
  exists: boolean;
  path: string;
  created?: boolean;
}

export interface SentResult extends MailActionResult {
  sentEmail?: Email;
  warning?: string | null;
}

export interface DraftResult extends MailActionResult {
  email: Email;
}

export interface ComposePayload {
  accountId?: string;
  draftId?: string;
  to: Contact[];
  cc: Contact[];
  bcc: Contact[];
  subject: string;
  html: string;
  attachments: Attachment[];
}

export interface CalendarSyncResult {
  calendars: Calendar[];
  events: CalendarEvent[];
  warnings?: string[];
}

export interface CalendarChangeResult {
  events: CalendarEvent[];
  calendarIds: string[];
}

export interface CreateCalendarResult {
  calendar: Calendar;
  calendars: Calendar[];
}
