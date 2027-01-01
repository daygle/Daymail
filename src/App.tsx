import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addDays,
  addMonths,
  addWeeks,
  differenceInCalendarDays,
  startOfDay,
  startOfMonth,
} from 'date-fns';
import type {
  AccentColor,
  AccountPublic,
  Attachment,
  Calendar,
  CalendarChangeResult,
  CalendarEvent,
  CalendarViewMode,
  ComposeButtonId,
  ComposeState,
  Contact,
  DateFormat,
  Email,
  EventEditScope,
  EventModalState,
  FolderActionOutcome,
  FolderId,
  FolderMeta,
  FolderMutationResult,
  MailFilter,
  MailListPreviewLines,
  MailViewButtonId,
  MailtoLink,
  TimeFormat,
  Toast,
  View,
} from './types';
import { folderLabel } from './data/folders';
import { DEFAULT_ACCENT, applyAccentColor, isAccentColor } from './data/accents';
import { DEFAULT_MAIL_LIST_PREVIEW_LINES, isMailListPreviewLines } from './data/options';
import {
  DEFAULT_DATE_FORMAT,
  DEFAULT_TIME_FORMAT,
  isDateFormat,
  isTimeFormat,
} from './data/datetime';
import {
  composePayload,
  isComposeDirty,
  MAX_FILE_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
  withComposeBaseline,
} from './lib/compose';
import { AccountModal } from './components/AccountModal';
import { AppLoading, DesktopRequired, OnboardingScreen } from './components/Onboarding';
import { CalendarView } from './components/CalendarView';
import { ComposePanel } from './components/ComposePanel';
import { EventModal } from './components/EventModal';
import { MailList } from './components/MailList';
import { ReaderPane } from './components/ReaderPane';
import { SettingsModal } from './components/SettingsModal';
import { Sidebar } from './components/Sidebar';
import { SourceModal } from './components/SourceModal';
import { ToastHost } from './components/ToastHost';
import { Topbar } from './components/Topbar';
import {
  cx,
  dateKey,
  downloadAttachment,
  downloadEmail,
  escapeHtml,
  formatContact,
  formatDateShort,
  formatFullDate,
  fromDateKey,
  parseAddressList,
  readFileAsDataUrl,
  sanitizeEmailHtml,
  sanitizeSignatureHtml,
  signatureToHtml,
  uid,
} from './lib/utils';

function mailtoBodyToHtml(body: string): string {
  const normalized = body.replace(/\r\n?/g, '\n');
  if (!normalized) return '';
  return normalized
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

function groupByFolder(emails: Email[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const email of emails) {
    if (!groups.has(email.folder)) groups.set(email.folder, []);
    groups.get(email.folder)!.push(email.id);
  }
  return groups;
}

function mergeEmailLists(current: Email[], incoming: Email[]): Email[] {
  if (incoming.length === 0) return current;
  const existing = new Set(current.map((email) => email.id));
  const added = incoming.filter((email) => !existing.has(email.id));
  if (added.length === 0) return current;
  return [...current, ...added];
}

function disconnectNotice(removed: AccountPublic | null, revoked: boolean | undefined) {
  if (!removed || removed.auth !== 'oauth' || !removed.provider) return null;
  if (removed.provider === 'microsoft') {
    return { message: 'Removed from this PC only. Microsoft cannot revoke sign-in tokens.', tone: 'info' as const };
  }
  return revoked
    ? { message: 'Removed from this PC. Google revoked the sign-in token.', tone: 'success' as const }
    : { message: 'Removed from this PC only. Google did not revoke the sign-in token.', tone: 'info' as const };
}

export default function App() {
  const desktop = typeof window !== 'undefined' ? window.daymail : undefined;

  const [account, setAccount] = useState<AccountPublic | null>(null);
  const [accounts, setAccounts] = useState<AccountPublic[]>([]);
  const [accountChecked, setAccountChecked] = useState(!desktop);
  const [accountModal, setAccountModal] = useState<'edit' | 'add' | null>(null);
  const [accountToEdit, setAccountToEdit] = useState<AccountPublic | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sourceEmail, setSourceEmail] = useState<Email | null>(null);
  const [downloadingEmail, setDownloadingEmail] = useState(false);
  const [accentColor, setAccentColor] = useState<AccentColor>(DEFAULT_ACCENT);
  const [mailListPreviewLines, setMailListPreviewLines] = useState<MailListPreviewLines>(
    DEFAULT_MAIL_LIST_PREVIEW_LINES,
  );
  const [dateFormat, setDateFormat] = useState<DateFormat>(DEFAULT_DATE_FORMAT);
  const [timeFormat, setTimeFormat] = useState<TimeFormat>(DEFAULT_TIME_FORMAT);
  const [replyInNewWindow, setReplyInNewWindow] = useState(false);
  const [showFolderCounts, setShowFolderCounts] = useState(false);
  const [starredEmails, setStarredEmails] = useState(false);
  const [hiddenMailButtons, setHiddenMailButtons] = useState<MailViewButtonId[]>([]);
  const [hiddenComposeButtons, setHiddenComposeButtons] = useState<ComposeButtonId[]>([]);
  const [mailFolders, setMailFolders] = useState<FolderMeta[]>([]);
  const accountRef = useRef<AccountPublic | null>(null);
  const initialSyncDoneRef = useRef(false);
  const syncSeqRef = useRef(0);
  const searchSeqRef = useRef(0);
  const favoriteSavingRef = useRef(false);

  const refreshAccounts = useCallback(() => {
    if (!desktop) return;
    desktop.account
      .list()
      .then((list) => setAccounts(list))
      .catch((error) => console.warn('Daymail could not refresh account counts.', error));
  }, [desktop]);

  const connected = Boolean(account && desktop);
  const calendarSynced = Boolean(connected && account?.caldav.url);
  const editingAccount = accountToEdit || account;

  useEffect(() => {
    if (!desktop) return undefined;
    let active = true;
    desktop.settings
      .get()
      .then((saved) => {
        if (active) {
          setAccentColor(isAccentColor(saved.accentColor) ? saved.accentColor : DEFAULT_ACCENT);
          setMailListPreviewLines(
            isMailListPreviewLines(saved.mailListPreviewLines)
              ? saved.mailListPreviewLines
              : DEFAULT_MAIL_LIST_PREVIEW_LINES,
          );
          setDateFormat(isDateFormat(saved.dateFormat) ? saved.dateFormat : DEFAULT_DATE_FORMAT);
          setTimeFormat(isTimeFormat(saved.timeFormat) ? saved.timeFormat : DEFAULT_TIME_FORMAT);
          setReplyInNewWindow(Boolean(saved.replyInNewWindow));
          setShowFolderCounts(Boolean(saved.showFolderCounts));
          setStarredEmails(Boolean(saved.starredEmails));
          setHiddenMailButtons(
            Array.isArray(saved.hiddenMailButtons) ? saved.hiddenMailButtons : [],
          );
          setHiddenComposeButtons(
            Array.isArray(saved.hiddenComposeButtons) ? saved.hiddenComposeButtons : [],
          );
        }
      })
      .catch((error) => console.warn('Daymail could not load the saved settings.', error));
    return () => {
      active = false;
    };
  }, [desktop]);

  useEffect(() => {
    applyAccentColor(accentColor);
  }, [accentColor]);

  const [emails, setEmails] = useState<Email[]>([]);
  const [calendars, setCalendars] = useState<Calendar[]>([]);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);

  const [view, setView] = useState<View>('mail');
  const [folder, setFolder] = useState<FolderId>('inbox');
  const [filter, setFilter] = useState<MailFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedEmailId, setSelectedEmailId] = useState<string | null>(null);
  const [selectedEmailBody, setSelectedEmailBody] = useState<{
    accountId: string;
    emailId: string;
    body: string;
  } | null>(null);
  const [searchMatches, setSearchMatches] = useState<{ query: string; ids: string[] }>({
    query: '',
    ids: [],
  });
  const [selectionMode, setSelectionMode] = useState(false);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);

  useEffect(() => {
    if (starredEmails) return;
    setFolder((previous) => (previous === 'starred' ? 'inbox' : previous));
    setFilter((previous) => (previous === 'starred' ? 'all' : previous));
  }, [starredEmails]);

  const [compose, setCompose] = useState<ComposeState | null>(null);
  const [pendingMailto, setPendingMailto] = useState<MailtoLink | null>(null);
  const [composeError, setComposeError] = useState<string | null>(null);
  const [composeBusy, setComposeBusy] = useState<'send' | 'draft' | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [hasOlder, setHasOlder] = useState<Record<string, boolean>>({});
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [serverSearchStatus, setServerSearchStatus] = useState<
    'idle' | 'searching' | 'done' | 'error'
  >('idle');

  const [calendarMode, setCalendarMode] = useState<CalendarViewMode>('month');
  const [calendarDate, setCalendarDate] = useState<Date>(() => startOfDay(new Date()));
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [visibleCalendarIds, setVisibleCalendarIds] = useState<string[]>(() =>
    calendars.map((calendar) => calendar.id),
  );
  const [eventModal, setEventModal] = useState<EventModalState | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const toastCounter = useRef(0);

  const dismissToast = useCallback((id: number) => {
    setToasts((previous) => previous.filter((toast) => toast.id !== id));
  }, []);

  const pushToast = useCallback(
    (message: string, options: Omit<Toast, 'id' | 'message'> = {}) => {
      const id = (toastCounter.current += 1);
      const toast: Toast = { id, message, ...options };
      setToasts((previous) => [...previous.slice(-2), toast]);
      window.setTimeout(
        () => setToasts((previous) => previous.filter((item) => item.id !== id)),
        toast.actionLabel ? 6500 : 4200,
      );
    },
    [],
  );

  const identity: Contact = account
    ? { name: account.name || account.email, email: account.email }
    : { name: '', email: '' };

  const foldersForSidebar: FolderMeta[] = useMemo(
    () => (starredEmails ? mailFolders : mailFolders.filter((item) => item.id !== 'starred')),
    [mailFolders, starredEmails],
  );

  const folderLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const item of foldersForSidebar) labels[item.id] = item.label;
    return labels;
  }, [foldersForSidebar]);

  const folderMessageCounts = useMemo<Record<string, number>>(() => {
    const counts: Record<string, number> = {};
    for (const item of foldersForSidebar) {
      if (item.id !== 'starred' && typeof item.total === 'number') counts[item.id] = item.total;
    }
    const local: Record<string, number> = {};
    for (const email of emails) local[email.folder] = (local[email.folder] ?? 0) + 1;
    for (const [folderId, count] of Object.entries(local)) {
      if (counts[folderId] === undefined) counts[folderId] = count;
    }
    return counts;
  }, [emails, foldersForSidebar]);

  const folderCounts = useMemo<Record<string, number>>(() => {
    const counts: Record<string, number> = {};
    if (showFolderCounts) {
      const savedCounts: Record<string, number> = {};
      for (const email of emails) {
        savedCounts[email.folder] = (savedCounts[email.folder] ?? 0) + 1;
        if (email.starred && email.folder !== 'trash' && email.folder !== 'spam') {
          savedCounts.starred = (savedCounts.starred ?? 0) + 1;
        }
      }
      for (const item of foldersForSidebar) {
        if (item.id !== 'starred' && typeof item.total === 'number') {
          counts[item.id] = item.total;
        } else {
          counts[item.id] = savedCounts[item.id] ?? 0;
        }
      }
      return counts;
    }
    for (const item of foldersForSidebar) counts[item.id] = 0;
    const standard = new Set(['inbox', 'starred', 'sent', 'drafts', 'archive', 'spam', 'trash']);
    for (const email of emails) {
      if (email.folder === 'inbox' && !email.read) counts.inbox = (counts.inbox ?? 0) + 1;
      else if (email.folder === 'drafts') counts.drafts = (counts.drafts ?? 0) + 1;
      else if (email.folder === 'spam' && !email.read) counts.spam = (counts.spam ?? 0) + 1;
      else if (!standard.has(email.folder) && !email.read) {
        counts[email.folder] = (counts[email.folder] ?? 0) + 1;
      }
      if (email.starred && email.folder !== 'trash' && email.folder !== 'spam') {
        counts.starred = (counts.starred ?? 0) + 1;
      }
    }
    return counts;
  }, [emails, foldersForSidebar, showFolderCounts]);

  const query = searchQuery.trim().toLowerCase();
  const searchMatchSet = useMemo(
    () => new Set(searchMatches.query === query ? searchMatches.ids : []),
    [query, searchMatches],
  );

  const scopeEmails = useMemo(() => {
    return emails
      .filter((email) => {
        if (query) {
          if (email.folder === 'trash' || email.folder === 'spam') return false;
          if (searchMatchSet.has(email.id)) return true;
          const haystack =
            `${email.subject} ${email.from.name} ${email.from.email} ${email.snippet} ${email.labels.join(' ')}`.toLowerCase();
          return haystack.includes(query);
        }
        if (folder === 'starred') {
          return starredEmails && email.starred && email.folder !== 'trash' && email.folder !== 'spam';
        }
        return email.folder === folder;
      })
      .sort(
        (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
      );
  }, [emails, folder, query, searchMatchSet, starredEmails]);

  const listEmails = useMemo(() => {
    if (filter === 'all' || (filter === 'starred' && !starredEmails)) return scopeEmails;
    if (filter === 'unread') {
      return scopeEmails.filter((email) => !email.read || email.id === selectedEmailId);
    }
    return scopeEmails.filter((email) => email.starred);
  }, [scopeEmails, filter, selectedEmailId, starredEmails]);

  const listCounts = useMemo(
    () => ({
      all: scopeEmails.length,
      unread: scopeEmails.filter((email) => !email.read).length,
      starred: scopeEmails.filter((email) => email.starred).length,
    }),
    [scopeEmails],
  );

  const activeAccountId = account?.id ?? '';
  const selectedEmail = useMemo(() => {
    const base = emails.find((email) => email.id === selectedEmailId) ?? null;
    if (!base) return null;
    if (
      selectedEmailBody &&
      selectedEmailBody.emailId === base.id &&
      selectedEmailBody.accountId === activeAccountId
    ) {
      return { ...base, body: selectedEmailBody.body };
    }
    return base;
  }, [activeAccountId, emails, selectedEmailBody, selectedEmailId]);
  const selectedBodyLoaded = Boolean(
    selectedEmailBody &&
      selectedEmailId &&
      selectedEmailBody.emailId === selectedEmailId &&
      selectedEmailBody.accountId === activeAccountId,
  );
  const readerBodyLoading = Boolean(selectedEmail) && !selectedBodyLoaded;

  const visibleEvents = useMemo(
    () => events.filter((event) => visibleCalendarIds.includes(event.calendarId)),
    [events, visibleCalendarIds],
  );

  const editingEvent =
    eventModal?.mode === 'edit'
      ? events.find((event) => event.id === eventModal.eventId)
      : undefined;

  const defaultCalendarId =
    calendars.find((calendar) => visibleCalendarIds.includes(calendar.id))?.id ??
    calendars[0]?.id ??
    '';

  // -------------------------------------------------------------------------
  // Account, cache, and sync
  // -------------------------------------------------------------------------

  const applyFolders = useCallback((folders?: FolderMeta[]) => {
    if (!folders) return;
    setMailFolders(folders);
    setFolder((previous) =>
      previous === 'starred' || folders.some((item) => item.id === previous) ? previous : 'inbox',
    );
  }, []);

  const applyCalendarChange = useCallback(
    (change: CalendarChangeResult) => {
      setEvents((previous) => [
        ...previous.filter((event) => !change.calendarIds.includes(event.calendarId)),
        ...change.events,
      ]);
    },
    [setEvents],
  );

  const syncEverything = useCallback(
    async (quiet: boolean) => {
      const bridge = typeof window !== 'undefined' ? window.daymail : undefined;
      const current = accountRef.current;
      if (!bridge || !current) return;
      const seq = (syncSeqRef.current += 1);
      const stale = () => accountRef.current?.id !== current.id || syncSeqRef.current !== seq;
      setSyncing(true);
      const problems: string[] = [];
      try {
        const result = await bridge.mail.sync(current.id);
        if (stale()) return;
        setMailFolders(result.folders);
        setEmails(result.emails);
        setHasOlder(result.hasOlder ?? {});
        setFolder((previous) =>
          previous === 'starred' || result.folders.some((item) => item.id === previous)
            ? previous
            : 'inbox',
        );
        try {
          const list = await bridge.account.list();
          if (!stale()) setAccounts(list);
        } catch (error) {
          console.warn('Daymail could not refresh account counts.', error);
        }
      } catch (error) {
        if (!stale()) problems.push(errorMessage(error, 'Could not sync mail.'));
      }
      if (stale()) return;
      if (current.caldav.url) {
        try {
          const result = await bridge.calendar.sync(current.id);
          if (stale()) return;
          setCalendars(result.calendars);
          setEvents(result.events);
          setVisibleCalendarIds((previous) => {
            const ids = result.calendars.map((calendar) => calendar.id);
            if (previous.length === 0) return ids;
            const kept = previous.filter((id) => ids.includes(id));
            return [...kept, ...ids.filter((id) => !kept.includes(id))];
          });
          if (result.warnings && result.warnings.length > 0) problems.push(...result.warnings);
        } catch (error) {
          if (!stale()) problems.push(errorMessage(error, 'Could not sync the calendar.'));
        }
      }
      if (stale()) return;
      if (current.carddav?.url) {
        try {
          const list = await bridge.contacts.sync(current.id);
          if (stale()) return;
          setContacts(list);
        } catch (error) {
          if (!stale()) problems.push(errorMessage(error, 'Could not sync the address book.'));
        }
      }
      if (stale()) return;
      setSyncing(false);
      if (problems.length > 0) {
        pushToast(problems.join(' '), { tone: 'error' });
      } else if (!quiet) {
        const hasCalendar = Boolean(current.caldav.url);
        const hasContacts = Boolean(current.carddav?.url);
        const message = hasCalendar && hasContacts
          ? 'Mail, calendar, and address book are up to date'
          : hasCalendar
            ? 'Mail and calendar are up to date'
            : hasContacts
              ? 'Mail and address book are up to date'
              : 'Mailbox is up to date';
        pushToast(message, { tone: 'success' });
      }
    },
    [pushToast, setCalendars, setContacts, setEmails, setEvents],
  );

  const resetWorkspace = () => {
    setMailFolders([]);
    setEmails([]);
    setSelectedEmailBody(null);
    setSearchMatches({ query: '', ids: [] });
    setHasOlder({});
    setLoadingOlder(false);
    setServerSearchStatus('idle');
    searchSeqRef.current += 1;
    setCalendars([]);
    setEvents([]);
    setContacts([]);
    setVisibleCalendarIds([]);
    setFolder('inbox');
    setFilter('all');
    setSearchQuery('');
    setSelectedEmailId(null);
    setSelectionMode(false);
    setCheckedIds([]);
    setSourceEmail(null);
    setCompose(null);
    setComposeError(null);
    setComposeBusy(null);
    setView('mail');
    setCalendarMode('month');
    setCalendarDate(startOfDay(new Date()));
    setSelectedDate(null);
    setEventModal(null);
    setSettingsOpen(false);
  };

  const loadCachedWorkspace = async (target: AccountPublic) => {
    if (!desktop) return;
    try {
      const cachedMail = await desktop.mail.cached(target.id);
      if (accountRef.current?.id !== target.id) return;
      if (cachedMail.folders.length > 0 || cachedMail.emails.length > 0) {
        setMailFolders(cachedMail.folders);
        setEmails(cachedMail.emails);
        setHasOlder(cachedMail.hasOlder ?? {});
      }
      if (target.caldav.url) {
        const cachedCalendar = await desktop.calendar.cached(target.id);
        if (accountRef.current?.id !== target.id) return;
        if (cachedCalendar.calendars.length > 0 || cachedCalendar.events.length > 0) {
          setCalendars(cachedCalendar.calendars);
          setEvents(cachedCalendar.events);
          setVisibleCalendarIds((previous) => {
            const ids = cachedCalendar.calendars.map((calendar) => calendar.id);
            if (previous.length === 0) return ids;
            const kept = previous.filter((id) => ids.includes(id));
            return [...kept, ...ids.filter((id) => !kept.includes(id))];
          });
        }
      }
      if (target.carddav?.url) {
        const cachedContacts = await desktop.contacts.cached(target.id);
        if (accountRef.current?.id !== target.id) return;
        setContacts(cachedContacts);
      }
    } catch (cacheError) {
      console.warn('Daymail could not read its local cache.', cacheError);
    }
  };

  useEffect(() => {
    if (!desktop) {
      setAccountChecked(true);
      return;
    }
    let active = true;
    (async () => {
      try {
        const [savedList, saved] = await Promise.all([
          desktop.account.list(),
          desktop.account.get(),
        ]);
        if (!active) return;
        setAccounts(savedList);
        if (saved) {
          accountRef.current = saved;
          setAccount(saved);
          await loadCachedWorkspace(saved);
        }
      } catch (error) {
        if (active) {
          pushToast(errorMessage(error, 'Could not load the account.'), { tone: 'error' });
        }
      } finally {
        if (active) setAccountChecked(true);
      }
    })();
    return () => {
      active = false;
    };
    // Runs once for the desktop bridge; state setters and pushToast are stable.
  }, [desktop]);

  useEffect(() => {
    if (!accountChecked || !account || !desktop || initialSyncDoneRef.current) return;
    initialSyncDoneRef.current = true;
    void syncEverything(false);
  }, [accountChecked, account, desktop, syncEverything]);

  useEffect(() => {
    if (!desktop) return undefined;
    const unsubscribe = desktop.sync.onUpdated((event) => {
      const active = accountRef.current;
      if (active && event.accountId === active.id) void loadCachedWorkspace(active);
      desktop.account
        .list()
        .then((list) => setAccounts(list))
        .catch((error) => console.warn('Daymail could not refresh account counts.', error));
    });
    return unsubscribe;
    // The listener reads the latest account through accountRef.
  }, [desktop]);

  useEffect(() => {
    if (!desktop?.mailto) return undefined;
    return desktop.mailto.onOpen((link) => setPendingMailto(link));
  }, [desktop]);

  useEffect(() => {
    if (!desktop?.compose?.onCompleted) return undefined;
    return desktop.compose.onCompleted((event) => {
      if (event.warning) pushToast(event.warning, { tone: 'error' });
      if (event.message) pushToast(event.message, { tone: event.tone || 'success' });
    });
  }, [desktop, pushToast]);

  useEffect(() => {
    if (!desktop || !account || !query) {
      searchSeqRef.current += 1;
      setServerSearchStatus('idle');
      return undefined;
    }
    const seq = (searchSeqRef.current += 1);
    const accountId = account.id;
    setServerSearchStatus('searching');
    const timer = window.setTimeout(() => {
      desktop.mail
        .search({ query, accountId })
        .then((result) => {
          if (searchSeqRef.current !== seq || accountRef.current?.id !== accountId) return;
          setMailFolders((previous) =>
            result.folders && result.folders.length > 0 ? result.folders : previous,
          );
          setHasOlder(result.hasOlder ?? {});
          setEmails((previous) => mergeEmailLists(previous, result.emails));
          setSearchMatches({ query, ids: result.matchedIds ?? result.emails.map((email) => email.id) });
          setServerSearchStatus('done');
          desktop.account
            .list()
            .then((list) => {
              if (accountRef.current?.id === accountId) setAccounts(list);
            })
            .catch(() => undefined);
        })
        .catch((error) => {
          if (searchSeqRef.current !== seq || accountRef.current?.id !== accountId) return;
          console.warn('Daymail server search failed:', error);
          setServerSearchStatus('error');
        });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [desktop, account, query]);

  const openAccountEditor = (target: AccountPublic | null = null) => {
    if (!desktop) return;
    setAccountToEdit(target);
    setAccountModal('edit');
  };

  const openAddAccount = () => {
    if (!desktop) return;
    setAccountToEdit(null);
    setAccountModal('add');
  };

  const closeAccountModal = () => {
    setAccountModal(null);
    setAccountToEdit(null);
  };

  const handleOpenAccount = () => {
    if (!desktop || !accountRef.current) return;
    openAccountEditor(null);
  };

  const handleOpenSettings = () => {
    if (!desktop) return;
    setSettingsOpen(true);
  };

  const activateAccount = (target: AccountPublic, initialFolder?: FolderId) => {
    accountRef.current = target;
    setAccount(target);
    setAccountModal(null);
    setAccountToEdit(null);
    initialSyncDoneRef.current = true;
    resetWorkspace();
    if (initialFolder) setFolder(initialFolder);
    setSyncing(false);
    setToasts([]);
    void (async () => {
      await loadCachedWorkspace(target);
      if (accountRef.current?.id === target.id) await syncEverything(false);
    })();
  };

  const handleConnected = (saved: AccountPublic) => {
    const wasExisting = accounts.some((item) => item.id === saved.id);
    const editedCurrent = accountRef.current?.id === saved.id;
    setAccounts((previous) =>
      previous.some((item) => item.id === saved.id)
        ? previous.map((item) => (item.id === saved.id ? saved : item))
        : [...previous, saved],
    );
    setAccountToEdit(null);
    if (!wasExisting || editedCurrent) {
      activateAccount(saved);
      pushToast(wasExisting ? 'Account updated' : `Connected as ${saved.email}`, {
        tone: 'success',
      });
    } else {
      setAccountModal(null);
      refreshAccounts();
      pushToast(`Updated ${saved.email}`, { tone: 'success' });
    }
  };

  const handleSwitchAccount = async (id: string, initialFolder?: FolderId) => {
    if (!desktop || !accountRef.current) return;
    if (id === accountRef.current.id) {
      if (initialFolder) setFolder(initialFolder);
      closeAccountModal();
      return;
    }
    const previousCompose = compose;
    if (previousCompose && isComposeDirty(previousCompose)) {
      try {
        await desktop.mail.saveDraft(
          composePayload(previousCompose, accountRef.current.id),
        );
      } catch (error) {
        pushToast(
          errorMessage(error, 'The draft could not be saved. The account was not switched.'),
          { tone: 'error' },
        );
        return;
      }
    }
    try {
      const switched = await desktop.account.switch({ id });
      activateAccount(switched, initialFolder);
      pushToast(`Switched to ${switched.email}`, { tone: 'info' });
    } catch (switchError) {
      pushToast(errorMessage(switchError, 'Could not switch the account.'), { tone: 'error' });
    }
  };

  const handleDisconnected = async (result?: { revoked?: boolean }) => {
    if (!desktop) return;
    const removed = accountToEdit || accountRef.current;
    const wasCurrent = Boolean(accountRef.current && accountRef.current.id === removed?.id);
    const notice = disconnectNotice(removed, result?.revoked);
    closeAccountModal();
    let nextList: AccountPublic[] = [];
    let nextAccount: AccountPublic | null = null;
    try {
      [nextList, nextAccount] = await Promise.all([desktop.account.list(), desktop.account.get()]);
    } catch (listError) {
      console.warn('Daymail could not list the accounts after disconnecting.', listError);
    }
    setAccounts(nextList);
    if (nextAccount) {
      if (wasCurrent || !accountRef.current || accountRef.current.id !== nextAccount.id) {
        activateAccount(nextAccount);
        pushToast(`Switched to ${nextAccount.email}`, { tone: 'info' });
      }
    } else {
      accountRef.current = null;
      initialSyncDoneRef.current = false;
      setAccount(null);
      resetWorkspace();
      setSyncing(false);
      setToasts([]);
    }
    if (notice) pushToast(notice.message, { tone: notice.tone });
    else if (!wasCurrent) pushToast(`Removed ${removed?.email || 'the account'}.`, { tone: 'info' });
  };

  const handleAccountUpdated = (saved: AccountPublic) => {
    setAccounts((previous) =>
      previous.some((item) => item.id === saved.id)
        ? previous.map((item) => (item.id === saved.id ? saved : item))
        : [...previous, saved],
    );
    if (accountRef.current?.id === saved.id) {
      accountRef.current = saved;
      setAccount(saved);
    }
  };

  const handleToggleFavoriteFolder = async (folderId: FolderId) => {
    if (!desktop || !accountRef.current || folderId === 'starred' || favoriteSavingRef.current) return;
    favoriteSavingRef.current = true;
    const current = accountRef.current;
    const currentFavorites = Array.isArray(current.favoriteFolders) ? current.favoriteFolders : [];
    const next = currentFavorites.includes(folderId)
      ? currentFavorites.filter((id) => id !== folderId)
      : [...currentFavorites, folderId];
    try {
      const saved = await desktop.account.saveFavoriteFolders({
        accountId: current.id,
        favoriteFolders: next,
      });
      handleAccountUpdated(saved);
    } catch (error) {
      pushToast(errorMessage(error, 'Could not save the favourite folders.'), { tone: 'error' });
    } finally {
      favoriteSavingRef.current = false;
    }
  };

  const applyFolderMutation = (result: FolderMutationResult, openFolder = false) => {
    if (result.account) handleAccountUpdated(result.account);
    setMailFolders(result.folders);
    setEmails(result.emails ?? []);
    setHasOlder(result.hasOlder ?? {});
    setFolder((previous) => {
      if (openFolder && result.folderId) return result.folderId;
      const mapped = result.renamedFolders?.[previous] ?? previous;
      if (mapped === 'starred' || result.folders.some((item) => item.id === mapped)) {
        return mapped;
      }
      return 'inbox';
    });
    refreshAccounts();
  };

  const handleCreateFolder = async (
    name: string,
    parentId: FolderId | null,
  ): Promise<FolderActionOutcome> => {
    if (!desktop || !accountRef.current) {
      return { ok: false, error: 'Connect an email account first.' };
    }
    const current = accountRef.current;
    try {
      const result = await desktop.mail.createFolder({
        accountId: current.id,
        name,
        parentId,
      });
      if (accountRef.current?.id !== current.id) {
        return { ok: true, folderId: result.folderId };
      }
      applyFolderMutation(result, true);
      const created = result.folders.find((item) => item.id === result.folderId);
      pushToast(`Folder “${created?.name || name.trim()}” created`, { tone: 'success' });
      return { ok: true, folderId: result.folderId };
    } catch (error) {
      return { ok: false, error: errorMessage(error, 'Could not create the folder.') };
    }
  };

  const handleRenameFolder = async (
    folderId: FolderId,
    name: string,
  ): Promise<FolderActionOutcome> => {
    if (!desktop || !accountRef.current) {
      return { ok: false, error: 'Connect an email account first.' };
    }
    const current = accountRef.current;
    try {
      const result = await desktop.mail.renameFolder({
        accountId: current.id,
        id: folderId,
        name,
      });
      if (accountRef.current?.id !== current.id) {
        return { ok: true, folderId: result.folderId };
      }
      applyFolderMutation(result);
      const renamed = result.folders.find((item) => item.id === result.folderId);
      pushToast(`Folder renamed to “${renamed?.name || name.trim()}”`, { tone: 'success' });
      return { ok: true, folderId: result.folderId };
    } catch (error) {
      return { ok: false, error: errorMessage(error, 'Could not rename the folder.') };
    }
  };

  const handleMoveFolder = async (
    folderId: FolderId,
    parentId: FolderId | null,
  ): Promise<FolderActionOutcome> => {
    if (!desktop || !accountRef.current) {
      return { ok: false, error: 'Connect an email account first.' };
    }
    const current = accountRef.current;
    try {
      const result = await desktop.mail.moveFolder({
        accountId: current.id,
        id: folderId,
        parentId,
      });
      if (accountRef.current?.id !== current.id) {
        return { ok: true, folderId: result.folderId };
      }
      applyFolderMutation(result);
      const moved = result.folders.find((item) => item.id === result.folderId);
      pushToast(`Folder “${moved?.name || 'Folder'}” moved`, { tone: 'success' });
      return { ok: true, folderId: result.folderId };
    } catch (error) {
      return { ok: false, error: errorMessage(error, 'Could not move the folder.') };
    }
  };

  const handleDeleteFolder = (folderId: FolderId, displayName?: string) => {
    const current = accountRef.current;
    if (!desktop || !current) return;
    const name = displayName?.trim() || 'Folder';
    void desktop.mail
      .deleteFolder({ accountId: current.id, id: folderId })
      .then((result) => {
        if (accountRef.current?.id !== current.id) return;
        applyFolderMutation(result);
        pushToast(`Folder “${name}” deleted`, { tone: 'success' });
      })
      .catch((error) => {
        pushToast(errorMessage(error, 'Could not delete the folder.'), { tone: 'error' });
      });
  };

  const handleAccountRemovedFromSettings = async (
    accountId: string,
    result: { revoked?: boolean },
  ) => {
    if (!desktop) return;
    const removed = accounts.find((item) => item.id === accountId) || null;
    const wasCurrent = accountRef.current?.id === accountId;
    let nextList: AccountPublic[] = [];
    let nextAccount: AccountPublic | null = null;
    try {
      [nextList, nextAccount] = await Promise.all([desktop.account.list(), desktop.account.get()]);
    } catch (listError) {
      console.warn('Daymail could not list the accounts after removing one.', listError);
    }
    setAccounts(nextList);
    if (nextAccount) {
      if (wasCurrent) {
        activateAccount(nextAccount);
        pushToast(`Switched to ${nextAccount.email}`, { tone: 'info' });
      }
    } else {
      accountRef.current = null;
      initialSyncDoneRef.current = false;
      setAccount(null);
      resetWorkspace();
      setSyncing(false);
      setToasts([]);
    }
    const notice = disconnectNotice(removed, result.revoked);
    if (notice) pushToast(notice.message, { tone: notice.tone });
    else if (!wasCurrent) pushToast(`Removed ${removed?.email || 'the account'}.`, { tone: 'info' });
  };

  // Keep a sensible message selected in the reading pane without changing its state.
  useEffect(() => {
    if (view !== 'mail') return;
    if (selectedEmailId && listEmails.some((email) => email.id === selectedEmailId)) {
      return;
    }
    const next = listEmails[0];
    if (!next && selectedEmailId !== null) {
      setSelectedEmailId(null);
      return;
    }
    if (next) setSelectedEmailId(next.id);
  }, [view, listEmails, selectedEmailId]);

  useEffect(() => {
    if (!desktop || !activeAccountId || !selectedEmailId) {
      setSelectedEmailBody(null);
      return undefined;
    }
    let active = true;
    const accountId = activeAccountId;
    const emailId = selectedEmailId;
    desktop.mail
      .getBody({ accountId, emailId })
      .then((result) => {
        if (!active) return;
        setSelectedEmailBody({ accountId, emailId, body: result.body || '' });
      })
      .catch((error) => {
        if (!active) return;
        setSelectedEmailBody({ accountId, emailId, body: '' });
        pushToast(errorMessage(error, 'Could not load the message.'), { tone: 'error' });
      });
    return () => {
      active = false;
    };
  }, [activeAccountId, desktop, pushToast, selectedEmailId]);

  // -------------------------------------------------------------------------
  // Compose, drafts, and sending
  // -------------------------------------------------------------------------

  const persistDraftFromCompose = useCallback(
    async (draftCompose: ComposeState, updateComposeId: boolean): Promise<void> => {
      const bridge = typeof window !== 'undefined' ? window.daymail : undefined;
      const current = accountRef.current;
      if (!bridge || !current) {
        throw new Error('Connect a mail server before saving a draft.');
      }
      const result = await bridge.mail.saveDraft(composePayload(draftCompose, current.id));
      const saved = result.email;
      setEmails((previous) => [
        saved,
        ...previous.filter(
          (email) => email.id !== saved.id && email.id !== draftCompose.draftId,
        ),
      ]);
      setSelectedEmailBody((previous) =>
        previous && previous.accountId === current.id && previous.emailId === saved.id
          ? { ...previous, body: draftCompose.body }
          : previous,
      );
      applyFolders(result.folders);
      if (updateComposeId) {
        setCompose((previous) =>
          previous && previous.sessionId === draftCompose.sessionId
            ? { ...previous, draftId: saved.id }
            : previous,
        );
      }
    },
    [applyFolders],
  );

  const openCompose = (next: ComposeState) => {
    if (compose && isComposeDirty(compose)) {
      const previousCompose = compose;
      void (async () => {
        try {
          await persistDraftFromCompose(previousCompose, false);
          pushToast('Previous message saved to Drafts', { tone: 'info' });
        } catch (error) {
          pushToast(
            errorMessage(error, 'The previous message could not be saved to Drafts.'),
            { tone: 'error' },
          );
        }
      })();
    }
    setComposeError(null);
    setCompose(withComposeBaseline(next));
  };

  useEffect(() => {
    if (!pendingMailto || !account || !desktop) return;
    const signatureHtml = signatureToHtml(
      account.signature,
      account.signatureHtml,
      account.signatureFormat,
    );
    const mailtoHtml = mailtoBodyToHtml(pendingMailto.body);
    openCompose({
      sessionId: uid('compose'),
      mode: 'new',
      to: pendingMailto.to,
      cc: pendingMailto.cc,
      bcc: pendingMailto.bcc,
      subject: pendingMailto.subject,
      body: `${mailtoHtml}${signatureHtml ? `<p><br></p>${signatureHtml}` : ''}`,
      signatureHtml: signatureHtml || undefined,
      attachments: [],
      showCc: Boolean(pendingMailto.cc),
      showBcc: Boolean(pendingMailto.bcc),
      minimized: false,
      expanded: false,
    });
    setPendingMailto(null);
    setView('mail');
    // openCompose uses the current compose draft and stable helpers.
  }, [pendingMailto, account, desktop]);

  const openNewCompose = () => {
    const signatureHtml = signatureToHtml(
      accountRef.current?.signature,
      accountRef.current?.signatureHtml,
      accountRef.current?.signatureFormat,
    );
    openCompose({
      sessionId: uid('compose'),
      mode: 'new',
      to: '',
      cc: '',
      bcc: '',
      subject: '',
      body: signatureHtml ? `<p><br></p>${signatureHtml}` : '',
      signatureHtml: signatureHtml || undefined,
      attachments: [],
      showCc: false,
      showBcc: false,
      minimized: false,
      expanded: false,
    });
  };

  const resolveEmailBody = async (email: Email): Promise<string> => {
    if (email.body) return email.body;
    if (
      selectedEmailBody &&
      selectedEmailBody.emailId === email.id &&
      selectedEmailBody.accountId === accountRef.current?.id
    ) {
      return selectedEmailBody.body;
    }
    const bridge = typeof window !== 'undefined' ? window.daymail : undefined;
    const current = accountRef.current;
    if (!bridge || !current) return '';
    const result = await bridge.mail.getBody({ accountId: current.id, emailId: email.id });
    const body = result.body || '';
    setSelectedEmailBody({ accountId: current.id, emailId: email.id, body });
    return body;
  };

  const openReply = async (email: Email, replyAll: boolean) => {
    let rawBody = '';
    try {
      rawBody = await resolveEmailBody(email);
    } catch (error) {
      pushToast(errorMessage(error, 'Could not load the message.'), { tone: 'error' });
      return;
    }
    const selfEmail = identity.email.toLowerCase();
    const fromSelf = email.from.email.toLowerCase() === selfEmail;
    let toContacts = [email.from];
    let ccContacts: Contact[] = [];

    if (fromSelf) {
      if (replyAll) {
        toContacts = email.to;
        ccContacts = (email.cc ?? []).filter(
          (contact) => contact.email.toLowerCase() !== selfEmail,
        );
      } else {
        toContacts = email.to.slice(0, 1);
      }
    } else if (replyAll) {
      toContacts = [email.from];
      ccContacts = [...email.to, ...(email.cc ?? [])].filter(
        (contact) =>
          contact.email.toLowerCase() !== selfEmail &&
          contact.email.toLowerCase() !== email.from.email.toLowerCase(),
      );
    }

    const trimmedSubject = email.subject.trim();
    const subject = /^re:/i.test(trimmedSubject)
      ? trimmedSubject
      : `Re: ${trimmedSubject}`.trim();
    const sanitized = sanitizeEmailHtml(rawBody);
    const intro = `On ${formatFullDate(email.timestamp, dateFormat, timeFormat)}, ${escapeHtml(formatContact(email.from))} wrote:`;
    const signatureHtml = signatureToHtml(
      accountRef.current?.signature,
      accountRef.current?.signatureHtml,
      accountRef.current?.signatureFormat,
    );
    const body = signatureHtml
      ? `${signatureHtml}<p><br></p><p><br></p><p class="compose-quote-intro">${intro}</p><blockquote class="compose-quote">${sanitized}</blockquote>`
      : `<p><br></p><p><br></p><p class="compose-quote-intro">${intro}</p><blockquote class="compose-quote">${sanitized}</blockquote>`;

    const next: ComposeState = withComposeBaseline({
      sessionId: uid('compose'),
      mode: replyAll ? 'replyAll' : 'reply',
      to: toContacts.map(formatContact).join(', '),
      cc: ccContacts.map(formatContact).join(', '),
      bcc: '',
      subject,
      body,
      signatureHtml: signatureHtml || undefined,
      attachments: [],
      showCc: ccContacts.length > 0,
      showBcc: false,
      minimized: false,
      expanded: false,
    });
    if (replyInNewWindow && desktop?.compose?.openReply && accountRef.current) {
      void desktop.compose
        .openReply({ compose: next, accountId: accountRef.current.id })
        .catch((error) =>
          pushToast(errorMessage(error, 'Daymail could not open the reply window.'), {
            tone: 'error',
          }),
        );
      return;
    }
    openCompose(next);
  };

  const openForward = async (email: Email) => {
    let rawBody = '';
    try {
      rawBody = await resolveEmailBody(email);
    } catch (error) {
      pushToast(errorMessage(error, 'Could not load the message.'), { tone: 'error' });
      return;
    }
    let attachments: Attachment[] = email.attachments.map((attachment) => ({
      ...attachment,
      id: uid('att'),
    }));
    const bridge = typeof window !== 'undefined' ? window.daymail : undefined;
    if (bridge && accountRef.current && email.attachments.length > 0) {
      const enriched: Attachment[] = [];
      for (const attachment of email.attachments) {
        if (attachment.dataUrl || attachment.url) {
          enriched.push({ ...attachment, id: uid('att') });
          continue;
        }
        try {
          const result = await bridge.mail.downloadAttachment({
            accountId: accountRef.current.id,
            emailId: email.id,
            attachmentId: attachment.id,
          });
          enriched.push({ ...result.attachment, id: uid('att') });
        } catch (error) {
          pushToast(
            `Could not include ${attachment.name}. ${errorMessage(error, 'Download failed.')}`,
            { tone: 'error' },
          );
        }
      }
      attachments = enriched;
    }
    const trimmedSubject = email.subject.trim();
    const subject = /^fwd?:/i.test(trimmedSubject)
      ? trimmedSubject
      : `Fwd: ${trimmedSubject}`.trim();
    const sanitized = sanitizeEmailHtml(rawBody);
    const forwardedHeader = `<p class="compose-quote-intro">---------- Forwarded message ----------<br>From: ${escapeHtml(formatContact(email.from))}<br>Date: ${formatFullDate(email.timestamp, dateFormat, timeFormat)}<br>Subject: ${escapeHtml(email.subject || '(no subject)')}<br>To: ${escapeHtml(email.to.map(formatContact).join(', '))}</p><blockquote class="compose-quote">${sanitized}</blockquote>`;
    const signatureHtml = signatureToHtml(
      accountRef.current?.signature,
      accountRef.current?.signatureHtml,
      accountRef.current?.signatureFormat,
    );
    openCompose({
      sessionId: uid('compose'),
      mode: 'forward',
      to: '',
      cc: '',
      bcc: '',
      subject,
      body: signatureHtml
        ? `<p><br></p>${signatureHtml}<p><br></p>${forwardedHeader}`
        : `<p><br></p><p><br></p>${forwardedHeader}`,
      signatureHtml: signatureHtml || undefined,
      attachments,
      showCc: false,
      showBcc: false,
      minimized: false,
      expanded: false,
    });
  };

  const openDraft = async (email: Email) => {
    let rawBody = '';
    try {
      rawBody = await resolveEmailBody(email);
    } catch (error) {
      pushToast(errorMessage(error, 'Could not load the message.'), { tone: 'error' });
      return;
    }
    openCompose({
      sessionId: uid('compose'),
      draftId: email.id,
      mode: 'draft',
      to: email.to.map(formatContact).join(', '),
      cc: (email.cc ?? []).map(formatContact).join(', '),
      bcc: (email.bcc ?? []).map(formatContact).join(', '),
      subject: email.subject,
      body: sanitizeSignatureHtml(rawBody),
      attachments: email.attachments,
      showCc: Boolean(email.cc && email.cc.length > 0),
      showBcc: Boolean(email.bcc && email.bcc.length > 0),
      minimized: false,
      expanded: false,
    });
  };

  const updateCompose = (patch: Partial<ComposeState>) => {
    setCompose((previous) => (previous ? { ...previous, ...patch } : previous));
    if (composeError && ('to' in patch || 'cc' in patch || 'bcc' in patch)) {
      setComposeError(null);
    }
  };

  const handleComposeClose = async () => {
    if (!compose || composeBusy) return;
    if (!isComposeDirty(compose)) {
      setCompose(null);
      setComposeError(null);
      return;
    }
    setComposeBusy('draft');
    try {
      await persistDraftFromCompose(compose, false);
      pushToast('Draft saved', { tone: 'success' });
      setCompose(null);
      setComposeError(null);
    } catch (error) {
      setComposeError(errorMessage(error, 'The draft could not be saved.'));
    } finally {
      setComposeBusy(null);
    }
  };

  const handleSaveDraft = async () => {
    if (!compose || composeBusy) return;
    if (!isComposeDirty(compose)) {
      setCompose(null);
      setComposeError(null);
      return;
    }
    setComposeBusy('draft');
    setComposeError(null);
    try {
      await persistDraftFromCompose(compose, false);
      pushToast('Draft saved', { tone: 'success' });
      setCompose(null);
      setComposeError(null);
    } catch (error) {
      setComposeError(errorMessage(error, 'The draft could not be saved.'));
    } finally {
      setComposeBusy(null);
    }
  };

  const handleSendCompose = async () => {
    if (!compose || composeBusy) return;
    const to = parseAddressList(compose.to);
    const cc = parseAddressList(compose.cc);
    const bcc = parseAddressList(compose.bcc);

    if (to.invalid.length > 0 || cc.invalid.length > 0 || bcc.invalid.length > 0) {
      setComposeError('Check the email addresses. Use commas to separate people.');
      return;
    }
    const recipients = [...to.contacts, ...cc.contacts, ...bcc.contacts];
    if (recipients.length === 0) {
      setComposeError('Add at least one recipient before sending.');
      return;
    }

    const firstRecipient = recipients[0];
    const recipientLabel = firstRecipient.name || firstRecipient.email;
    const suffix = recipients.length > 1 ? ` and ${recipients.length - 1} more` : '';
    const bridge = typeof window !== 'undefined' ? window.daymail : undefined;

    if (!bridge || !accountRef.current) {
      setComposeError('Connect a mail server before sending.');
      return;
    }

    setComposeBusy('send');
    setComposeError(null);
    const accountId = accountRef.current.id;
    try {
      const result = await bridge.mail.send(composePayload(compose, accountId));
      const draftId = compose.draftId;
      setEmails((previous) => {
        const withoutDraft = draftId
          ? previous.filter((email) => email.id !== draftId)
          : previous;
        if (result.sentEmail) {
          return [
            result.sentEmail,
            ...withoutDraft.filter((email) => email.id !== result.sentEmail!.id),
          ];
        }
        return withoutDraft;
      });
      applyFolders(result.folders);
      if (result.warning) pushToast(result.warning, { tone: 'error' });
      pushToast(`Message sent to ${recipientLabel}${suffix}`, { tone: 'success' });
      setCompose(null);
      setComposeError(null);
      setComposeBusy(null);
      if (!result.sentEmail) void syncEverything(true);
    } catch (error) {
      setComposeError(errorMessage(error, 'The message could not be sent.'));
      setComposeBusy(null);
    }
  };

  const handleAddAttachments = async (files: FileList | File[]) => {
    if (!compose) return;
    const sessionId = compose.sessionId;
    const incoming = Array.from(files);
    let runningSize = compose.attachments.reduce((sum, item) => sum + item.size, 0);
    const added: Attachment[] = [];

    for (const file of incoming) {
      if (file.size > MAX_FILE_BYTES) {
        pushToast(`${file.name} is too large. Files are limited to 1 MB each.`, {
          tone: 'error',
        });
        continue;
      }
      if (runningSize + file.size > MAX_TOTAL_ATTACHMENT_BYTES) {
        pushToast('Attachments are limited to 2.5 MB total.', {
          tone: 'error',
        });
        break;
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        added.push({
          id: uid('att'),
          name: file.name,
          size: file.size,
          mime: file.type || 'application/octet-stream',
          dataUrl,
        });
        runningSize += file.size;
      } catch {
        pushToast(`Could not attach ${file.name}.`, { tone: 'error' });
      }
    }

    if (added.length > 0) {
      setCompose((previous) =>
        previous && previous.sessionId === sessionId
          ? { ...previous, attachments: [...previous.attachments, ...added] }
          : previous,
      );
    }
  };

  const handleRemoveAttachment = (id: string) => {
    setCompose((previous) =>
      previous
        ? {
            ...previous,
            attachments: previous.attachments.filter((item) => item.id !== id),
          }
        : previous,
    );
  };

  const handleDownloadEmail = async (email: Email) => {
    const bridge = typeof window !== 'undefined' ? window.daymail : undefined;
    const current = accountRef.current;
    if (!bridge || !current) {
      pushToast('The email could not be downloaded.', { tone: 'error' });
      return;
    }
    if (downloadingEmail) return;
    setDownloadingEmail(true);
    try {
      const result = await bridge.mail.getSource({ emailId: email.id, accountId: current.id });
      if (!downloadEmail(typeof result?.source === 'string' ? result.source : '', email.subject)) {
        pushToast('The email could not be downloaded.', { tone: 'error' });
        return;
      }
      pushToast('Email downloaded as .eml.', { tone: 'success' });
    } catch (error) {
      pushToast(errorMessage(error, 'The email could not be downloaded.'), { tone: 'error' });
    } finally {
      setDownloadingEmail(false);
    }
  };

  const handleDownloadAttachment = async (attachment: Attachment) => {
    if (attachment.dataUrl || attachment.url) {
      const ok = downloadAttachment(attachment);
      if (!ok) pushToast('That attachment is not available to download.', { tone: 'error' });
      return;
    }
    const bridge = typeof window !== 'undefined' ? window.daymail : undefined;
    if (!bridge || !accountRef.current || !selectedEmail) {
      pushToast('That attachment is not available to download.', { tone: 'error' });
      return;
    }
    try {
      const result = await bridge.mail.downloadAttachment({
        accountId: accountRef.current.id,
        emailId: selectedEmail.id,
        attachmentId: attachment.id,
      });
      const ok = downloadAttachment(result.attachment);
      if (!ok) pushToast('That attachment is not available to download.', { tone: 'error' });
    } catch (error) {
      pushToast(errorMessage(error, 'The attachment could not be downloaded.'), {
        tone: 'error',
      });
    }
  };

  // -------------------------------------------------------------------------
  // Navigation and selection
  // -------------------------------------------------------------------------

  const handleViewChange = (nextView: View) => {
    setView(nextView);
    if (nextView === 'calendar') {
      setSearchQuery('');
      setSelectionMode(false);
      setCheckedIds([]);
    }
  };

  const handleSelectFolder = (nextFolder: FolderId) => {
    if (nextFolder === 'starred' && !starredEmails) return;
    setView('mail');
    setFolder(nextFolder);
    setFilter('all');
    setSearchQuery('');
    setSelectedEmailId(null);
    setSelectionMode(false);
    setCheckedIds([]);
    setLoadingOlder(false);
  };

  const handleLoadOlder = async () => {
    const bridge = typeof window !== 'undefined' ? window.daymail : undefined;
    const current = accountRef.current;
    if (!bridge || !current || loadingOlder || folder === 'starred') return;
    setLoadingOlder(true);
    try {
      const result = await bridge.mail.loadOlder({ folder, accountId: current.id });
      if (accountRef.current?.id !== current.id) return;
      setMailFolders(result.folders);
      setEmails((previous) => mergeEmailLists(previous, result.emails));
      setHasOlder(result.hasOlder ?? {});
      bridge.account
        .list()
        .then((list) => {
          if (accountRef.current?.id === current.id) setAccounts(list);
        })
        .catch(() => undefined);
    } catch (error) {
      if (accountRef.current?.id === current.id) {
        pushToast(errorMessage(error, 'Could not load older messages.'), { tone: 'error' });
      }
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleFilterChange = (nextFilter: MailFilter) => {
    if (nextFilter === 'starred' && !starredEmails) return;
    setFilter(nextFilter);
    setSelectedEmailId(null);
    setCheckedIds([]);
  };

  const handleSearchChange = (value: string) => {
    if (value.trim() && !searchQuery.trim()) {
      setFilter('all');
      setSelectionMode(false);
      setCheckedIds([]);
    }
    setSearchQuery(value);
    if (value.trim() && view !== 'mail') setView('mail');
  };

  const handleOpenEmail = (id: string) => {
    if (selectionMode) {
      setCheckedIds((previous) =>
        previous.includes(id)
          ? previous.filter((item) => item !== id)
          : [...previous, id],
      );
      return;
    }
    const email = emails.find((item) => item.id === id);
    if (!email || !desktop || !accountRef.current) return;
    setSelectedEmailId(id);
    if (!email.read) {
      setEmails((previous) =>
        previous.map((item) => (item.id === id ? { ...item, read: true } : item)),
      );
      desktop.mail
        .setFlags({ ids: [id], read: true })
        .then(() => refreshAccounts())
        .catch((error) => {
          setEmails((previous) =>
            previous.map((item) => (item.id === id ? { ...item, read: false } : item)),
          );
          pushToast(errorMessage(error, 'Could not mark the message as read.'), {
            tone: 'error',
          });
        });
    }
    if (email.folder === 'drafts') void openDraft(email);
  };

  const toggleStar = (id: string) => {
    if (!starredEmails) return;
    const target = emails.find((email) => email.id === id);
    if (!target || !desktop || !accountRef.current) return;
    const nextStarred = !target.starred;
    setEmails((previous) =>
      previous.map((email) =>
        email.id === id ? { ...email, starred: nextStarred } : email,
      ),
    );
    desktop.mail
      .setFlags({ ids: [id], starred: nextStarred })
      .then(() => undefined)
      .catch((error) => {
        setEmails((previous) =>
          previous.map((email) =>
            email.id === id ? { ...email, starred: target.starred } : email,
          ),
        );
        pushToast(errorMessage(error, 'Could not change the star.'), { tone: 'error' });
      });
  };

  const toggleRead = (id: string) => {
    const target = emails.find((email) => email.id === id);
    if (!target || !desktop || !accountRef.current) return;
    const nextRead = !target.read;
    setEmails((previous) =>
      previous.map((email) => (email.id === id ? { ...email, read: nextRead } : email)),
    );
    desktop.mail
      .setFlags({ ids: [id], read: nextRead })
      .then(() => refreshAccounts())
      .catch((error) => {
        setEmails((previous) =>
          previous.map((email) =>
            email.id === id ? { ...email, read: target.read } : email,
          ),
        );
        pushToast(errorMessage(error, 'Could not change the message state.'), {
          tone: 'error',
        });
      });
  };

  const toggleSelectionMode = () => {
    setSelectionMode((previous) => !previous);
    setCheckedIds([]);
  };

  const cancelSelection = () => {
    setSelectionMode(false);
    setCheckedIds([]);
  };

  const checkAll = () => {
    const ids = listEmails.map((email) => email.id);
    setCheckedIds((previous) =>
      previous.length === ids.length && ids.every((id) => previous.includes(id))
        ? []
        : ids,
    );
  };

  const bulkMarkRead = () => {
    if (!desktop || !accountRef.current) return;
    const idSet = new Set(checkedIds);
    const changed = emails
      .filter((email) => idSet.has(email.id) && !email.read)
      .map((email) => ({ ...email }));
    if (changed.length === 0) {
      setCheckedIds([]);
      setSelectionMode(false);
      return;
    }
    setEmails((previous) =>
      previous.map((email) => (idSet.has(email.id) ? { ...email, read: true } : email)),
    );
    setCheckedIds([]);
    setSelectionMode(false);
    const count = changed.length;
    const message = `${count} ${count === 1 ? 'message' : 'messages'} marked as read`;
    const ids = changed.map((email) => email.id);
    const changedIds = new Set(ids);

    desktop.mail
      .setFlags({ ids, read: true })
      .then(() => {
        refreshAccounts();
        pushToast(message, {
          tone: 'success',
          actionLabel: 'Undo',
          onAction: () => {
            setEmails((previous) =>
              previous.map((email) =>
                ids.includes(email.id) ? { ...email, read: false } : email,
              ),
            );
            desktop.mail
              .setFlags({ ids, read: false })
              .then(() => refreshAccounts())
              .catch((error) => {
                setEmails((previous) =>
                  previous.map((email) =>
                    ids.includes(email.id) ? { ...email, read: true } : email,
                  ),
                );
                pushToast(errorMessage(error, 'Could not undo that action.'), {
                  tone: 'error',
                });
              });
          },
        });
      })
      .catch((error) => {
        setEmails((previous) =>
          previous.map((email) =>
            changedIds.has(email.id) ? { ...email, read: false } : email,
          ),
        );
        pushToast(errorMessage(error, 'Could not mark the messages as read.'), {
          tone: 'error',
        });
      });
  };

  // -------------------------------------------------------------------------
  // Archive, delete, restore (with server sync and undo)
  // -------------------------------------------------------------------------

  const undoMoveGroups = (
    groups: Map<string, string[]>,
    snapshots: Email[],
    optimisticFolderForUndo: FolderId,
    onFolderApplied: (folders?: FolderMeta[]) => void,
    restoreOnUndoFailure: () => void,
  ) => {
    if (!desktop || !accountRef.current) return;
    const idSet = new Set(snapshots.map((email) => email.id));
    setEmails((previous) =>
      previous.map((email) => {
        const old = snapshots.find((item) => item.id === email.id);
        return old ? { ...email, folder: old.folder } : email;
      }),
    );
    void Promise.all(
      [...groups.entries()].map(([folderId, ids]) =>
        desktop.mail.move({ ids, target: folderId }),
      ),
    )
      .then((results) => {
        const folders = results
          .map((result) => result.folders)
          .filter((value): value is FolderMeta[] => Boolean(value))
          .pop();
        onFolderApplied(folders);
        refreshAccounts();
      })
      .catch((error) => {
        // Put the UI back to the state before Undo; the server still has the moved messages.
        setEmails((previous) =>
          previous.map((email) =>
            idSet.has(email.id) ? { ...email, folder: optimisticFolderForUndo } : email,
          ),
        );
        restoreOnUndoFailure();
        pushToast(errorMessage(error, 'Could not undo that action.'), { tone: 'error' });
      });
  };

  const moveEmailsToFolder = (ids: string[], target: FolderId) => {
    const current = accountRef.current;
    if (!desktop || !current || target === 'starred') return;
    const idSet = new Set(ids);
    const changed = emails.filter(
      (email) => idSet.has(email.id) && email.folder !== target,
    );
    if (changed.length === 0) return;
    const previous = changed.map((email) => ({ ...email }));
    const changedIds = new Set(previous.map((email) => email.id));
    const label = folderLabel(target, folderLabels);

    setEmails((prev) =>
      prev.map((email) =>
        changedIds.has(email.id) ? { ...email, folder: target } : email,
      ),
    );
    setCheckedIds([]);
    setSelectionMode(false);
    if (selectedEmailId && changedIds.has(selectedEmailId)) setSelectedEmailId(null);

    const message =
      previous.length === 1
        ? `Message moved to ${label}`
        : `${previous.length} messages moved to ${label}`;

    void desktop.mail
      .move({ ids: [...changedIds], target })
      .then((result) => {
        if (accountRef.current?.id !== current.id) return;
        applyFolders(result.folders);
        refreshAccounts();
        pushToast(message, {
          tone: 'success',
          actionLabel: 'Undo',
          onAction: () => {
            if (accountRef.current?.id !== current.id) return;
            undoMoveGroups(
              groupByFolder(previous),
              previous,
              target,
              applyFolders,
              () => undefined,
            );
          },
        });
      })
      .catch((error) => {
        if (accountRef.current?.id !== current.id) return;
        setEmails((prev) =>
          prev.map((email) => {
            const old = previous.find((item) => item.id === email.id);
            return old ? { ...email, folder: old.folder } : email;
          }),
        );
        pushToast(
          errorMessage(
            error,
            previous.length === 1
              ? 'Could not move the message.'
              : 'Could not move the messages.',
          ),
          { tone: 'error' },
        );
      });
  };

  const undoCrossAccountMove = (
    snapshots: Email[],
    sourceAccount: AccountPublic,
    targetAccountId: string,
  ) => {
    if (!desktop || accountRef.current?.id !== sourceAccount.id) return;
    const idSet = new Set(snapshots.map((email) => email.id));
    setEmails((previous) =>
      [...previous.filter((email) => !idSet.has(email.id)), ...snapshots].sort(
        (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
      ),
    );
    void Promise.all(
      [...groupByFolder(snapshots).entries()].map(([folderId, ids]) =>
        desktop.mail.moveBetweenAccounts({
          sourceAccountId: targetAccountId,
          targetAccountId: sourceAccount.id,
          ids,
          target: folderId,
        }),
      ),
    )
      .then(() => {
        refreshAccounts();
        if (accountRef.current?.id === sourceAccount.id) {
          void loadCachedWorkspace(sourceAccount);
        }
      })
      .catch((error) => {
        refreshAccounts();
        if (accountRef.current?.id !== sourceAccount.id) return;
        void loadCachedWorkspace(sourceAccount);
        pushToast(errorMessage(error, 'Could not undo that action.'), { tone: 'error' });
      });
  };

  const moveEmailsToAccount = (ids: string[], targetAccountId: string, target: FolderId) => {
    const current = accountRef.current;
    const targetAccount = accounts.find((item) => item.id === targetAccountId);
    if (!desktop || !current || target === 'starred') return;
    if (!targetAccount) {
      pushToast('That account is no longer connected.', { tone: 'error' });
      return;
    }
    const idSet = new Set(ids);
    const changed = emails.filter((email) => idSet.has(email.id));
    if (changed.length === 0) return;
    const previous = changed.map((email) => ({ ...email }));
    const changedIds = new Set(previous.map((email) => email.id));
    const targetLabels: Record<string, string> = {};
    for (const item of targetAccount.folders ?? []) targetLabels[item.id] = item.label;
    const label = folderLabel(target, targetLabels);
    const accountName = targetAccount.email;

    setEmails((prev) => prev.filter((email) => !changedIds.has(email.id)));
    setCheckedIds([]);
    setSelectionMode(false);
    if (selectedEmailId && changedIds.has(selectedEmailId)) setSelectedEmailId(null);

    const message =
      previous.length === 1
        ? `Message moved to ${label} in ${accountName}`
        : `${previous.length} messages moved to ${label} in ${accountName}`;

    void desktop.mail
      .moveBetweenAccounts({
        sourceAccountId: current.id,
        targetAccountId,
        ids: [...changedIds],
        target,
      })
      .then((result) => {
        refreshAccounts();
        if (accountRef.current?.id !== current.id) return;
        applyFolders(result.folders);
        pushToast(message, {
          tone: 'success',
          actionLabel: 'Undo',
          onAction: () => undoCrossAccountMove(previous, current, targetAccountId),
        });
      })
      .catch((error) => {
        refreshAccounts();
        if (accountRef.current?.id !== current.id) return;
        void loadCachedWorkspace(current);
        pushToast(
          errorMessage(
            error,
            previous.length === 1
              ? 'Could not move the message.'
              : 'Could not move the messages.',
          ),
          { tone: 'error' },
        );
      });
  };

  const handleDropEmails = (
    ids: string[],
    targetAccountId: string,
    target: FolderId,
  ) => {
    const current = accountRef.current;
    if (!current || target === 'starred') return;
    if (targetAccountId === current.id) moveEmailsToFolder(ids, target);
    else moveEmailsToAccount(ids, targetAccountId, target);
  };

  const archiveEmails = (ids: string[]) => {
    if (!desktop || !accountRef.current) return;
    const idSet = new Set(ids);
    const changed = emails.filter(
      (email) => idSet.has(email.id) && email.folder !== 'archive',
    );
    if (changed.length === 0) return;
    const previous = changed.map((email) => ({ ...email }));

    setEmails((prev) =>
      prev.map((email) =>
        idSet.has(email.id) && email.folder !== 'archive'
          ? { ...email, folder: 'archive' }
          : email,
      ),
    );
    setCheckedIds([]);
    setSelectionMode(false);
    if (selectedEmailId && idSet.has(selectedEmailId)) setSelectedEmailId(null);

    const message =
      previous.length === 1 ? 'Message archived' : `${previous.length} messages archived`;
    const targetIds = previous.map((email) => email.id);

    desktop.mail
      .move({ ids: targetIds, target: 'archive' })
      .then((result) => {
        applyFolders(result.folders);
        refreshAccounts();
        pushToast(message, {
          tone: 'success',
          actionLabel: 'Undo',
          onAction: () =>
            undoMoveGroups(
              groupByFolder(previous),
              previous,
              'archive',
              applyFolders,
              () => undefined,
            ),
        });
      })
      .catch((error) => {
        setEmails((prev) =>
          prev.map((email) => {
            const old = previous.find((item) => item.id === email.id);
            return old ? { ...email, folder: old.folder } : email;
          }),
        );
        pushToast(errorMessage(error, 'Could not archive the message.'), {
          tone: 'error',
        });
      });
  };

  const deleteEmails = (ids: string[]) => {
    if (!desktop || !accountRef.current) return;
    const idSet = new Set(ids);
    const changed = emails.filter((email) => idSet.has(email.id));
    if (changed.length === 0) return;
    const previous = changed.map((email) => ({ ...email }));
    const allPermanent = changed.every((email) => email.folder === 'trash');

    setEmails((prev) =>
      prev.flatMap((email) => {
        if (!idSet.has(email.id)) return [email];
        if (email.folder === 'trash') return [];
        return [{ ...email, folder: 'trash' as const }];
      }),
    );
    setCheckedIds([]);
    setSelectionMode(false);
    if (selectedEmailId && idSet.has(selectedEmailId)) setSelectedEmailId(null);

    const message = allPermanent
      ? previous.length === 1
        ? 'Message deleted forever'
        : `${previous.length} messages deleted forever`
      : previous.length === 1
        ? 'Message moved to Trash'
        : `${previous.length} messages moved to Trash`;

    const restoreSnapshot = () => {
      setEmails((prev) => {
        const restored = prev.map((email) => {
          const old = previous.find((item) => item.id === email.id);
          return old ?? email;
        });
        const missing = previous.filter((old) => !prev.some((email) => email.id === old.id));
        return [...restored, ...missing];
      });
    };

    if (allPermanent) {
      void desktop.mail
        .remove({ ids: previous.map((email) => email.id), permanent: true })
        .then((result) => {
          applyFolders(result.folders);
          pushToast(message, { tone: 'success' });
        })
        .catch((error) => {
          restoreSnapshot();
          pushToast(errorMessage(error, 'Could not delete the message.'), {
            tone: 'error',
          });
        });
      return;
    }

    const toTrash = changed.filter((email) => email.folder !== 'trash');
    const alreadyTrash = changed.filter((email) => email.folder === 'trash');
    const tasks: Promise<{ folders?: FolderMeta[] }>[] = [];
    if (toTrash.length > 0) {
      tasks.push(
        desktop.mail.remove({
          ids: toTrash.map((email) => email.id),
          permanent: false,
        }),
      );
    }
    if (alreadyTrash.length > 0) {
      tasks.push(
        desktop.mail.remove({
          ids: alreadyTrash.map((email) => email.id),
          permanent: true,
        }),
      );
    }
    void Promise.all(tasks)
      .then((results) => {
        const folders = results
          .map((result) => result.folders)
          .filter((value): value is FolderMeta[] => Boolean(value))
          .pop();
        applyFolders(folders);
        refreshAccounts();
        const trashSnapshots = toTrash.map((email) => ({ ...email }));
        if (trashSnapshots.length > 0) {
          pushToast(message, {
            tone: 'success',
            actionLabel: 'Undo',
            onAction: () =>
              undoMoveGroups(
                groupByFolder(trashSnapshots),
                trashSnapshots,
                'trash',
                applyFolders,
                () => undefined,
              ),
          });
        } else {
          pushToast(message, { tone: 'success' });
        }
      })
      .catch((error) => {
        restoreSnapshot();
        pushToast(errorMessage(error, 'Could not move the message to Trash.'), {
          tone: 'error',
        });
      });
  };

  const handleEmptyFolder = (folder: 'trash' | 'spam') => {
    const current = accountRef.current;
    if (!desktop || !current) return;
    const label = folder === 'trash' ? 'Trash' : 'Spam';
    const folderEmails = emails.filter((email) => email.folder === folder);
    if (folderEmails.length === 0) return;
    const folderIds = new Set(folderEmails.map((email) => email.id));
    const clearFolderFromView = () => {
      setEmails((prev) => prev.filter((email) => email.folder !== folder));
      setHasOlder((prev) => ({ ...prev, [folder]: false }));
    };
    clearFolderFromView();
    setCheckedIds([]);
    setSelectionMode(false);
    if (selectedEmailId && folderIds.has(selectedEmailId)) setSelectedEmailId(null);
    const request =
      folder === 'trash'
        ? desktop.mail.emptyTrash({ accountId: current.id })
        : desktop.mail.emptySpam({ accountId: current.id });
    void request
      .then((result) => {
        if (accountRef.current?.id !== current.id) return;
        clearFolderFromView();
        applyFolders(result.folders);
        pushToast(`${label} emptied`, { tone: 'success' });
      })
      .catch((error) => {
        pushToast(errorMessage(error, `Could not empty ${label}.`), { tone: 'error' });
        if (accountRef.current?.id === current.id) void loadCachedWorkspace(current);
      });
  };
  const handleEmptyTrash = () => handleEmptyFolder('trash');
  const handleEmptySpam = () => handleEmptyFolder('spam');

  const handleMarkFolderRead = (targetFolder: FolderId, folderName?: string) => {
    if (!desktop || !accountRef.current) return;
    const changed = emails
      .filter((email) => email.folder === targetFolder && !email.read)
      .map((email) => ({ ...email }));
    if (changed.length === 0) {
      pushToast(
        folderName
          ? `${folderName} has no unread messages.`
          : 'This folder has no unread messages.',
        { tone: 'info' },
      );
      return;
    }
    const ids = changed.map((email) => email.id);
    const idSet = new Set(ids);
    setEmails((previous) =>
      previous.map((email) => (idSet.has(email.id) ? { ...email, read: true } : email)),
    );
    const count = changed.length;
    const message = `${count} ${count === 1 ? 'message' : 'messages'} marked as read`;
    desktop.mail
      .setFlags({ ids, read: true })
      .then(() => {
        refreshAccounts();
        pushToast(message, {
          tone: 'success',
          actionLabel: 'Undo',
          onAction: () => {
            setEmails((previous) =>
              previous.map((email) =>
                idSet.has(email.id) ? { ...email, read: false } : email,
              ),
            );
            desktop.mail
              .setFlags({ ids, read: false })
              .then(() => refreshAccounts())
              .catch((error) => {
                setEmails((previous) =>
                  previous.map((email) =>
                    idSet.has(email.id) ? { ...email, read: true } : email,
                  ),
                );
                pushToast(errorMessage(error, 'Could not undo that action.'), {
                  tone: 'error',
                });
              });
          },
        });
      })
      .catch((error) => {
        setEmails((previous) =>
          previous.map((email) =>
            idSet.has(email.id) ? { ...email, read: false } : email,
          ),
        );
        pushToast(errorMessage(error, 'Could not mark the folder as read.'), {
          tone: 'error',
        });
      });
  };

  const restoreEmails = (ids: string[], message: string) => {
    if (!desktop || !accountRef.current) return;
    const idSet = new Set(ids);
    const changed = emails.filter(
      (email) => idSet.has(email.id) && email.folder !== 'inbox',
    );
    if (changed.length === 0) return;
    const previous = changed.map((email) => ({ ...email }));

    setEmails((prev) =>
      prev.map((email) =>
        idSet.has(email.id) && email.folder !== 'inbox'
          ? { ...email, folder: 'inbox' }
          : email,
      ),
    );
    setCheckedIds([]);
    setSelectionMode(false);
    if (selectedEmailId && idSet.has(selectedEmailId)) setSelectedEmailId(null);

    const toastMessage =
      previous.length === 1 ? message : `${previous.length} messages moved to Inbox`;
    desktop.mail
      .move({ ids: previous.map((email) => email.id), target: 'inbox' })
      .then((result) => {
        applyFolders(result.folders);
        refreshAccounts();
        pushToast(toastMessage, {
          tone: 'success',
          actionLabel: 'Undo',
          onAction: () =>
            undoMoveGroups(
              groupByFolder(previous),
              previous,
              'inbox',
              applyFolders,
              () => undefined,
            ),
        });
      })
      .catch((error) => {
        setEmails((prev) =>
          prev.map((email) => {
            const old = previous.find((item) => item.id === email.id);
            return old ? { ...email, folder: old.folder } : email;
          }),
        );
        pushToast(errorMessage(error, 'Could not move the message.'), {
          tone: 'error',
        });
      });
  };

  // -------------------------------------------------------------------------
  // Calendar
  // -------------------------------------------------------------------------

  const openCreateEvent = (
    date: string,
    startTime?: string,
    endTime?: string,
    allDay = false,
  ) => {
    if (!calendarSynced) {
      pushToast('Calendar is not connected. Add a CalDAV address in Account Settings.', {
        tone: 'info',
      });
      return;
    }
    setEventModal({
      mode: 'create',
      date,
      startTime: startTime ?? '09:00',
      endTime: endTime ?? '10:00',
      allDay,
    });
  };

  const handleSidebarPrimary = () => {
    if (view === 'mail') {
      openNewCompose();
    } else if (!calendarSynced) {
      openAccountEditor(null);
    } else {
      openCreateEvent(selectedDate ?? dateKey(new Date()));
    }
  };

  const openEditEvent = (id: string) => {
    setEventModal({ mode: 'edit', eventId: id });
  };

  const handleSaveEvent = async (nextEvent: CalendarEvent): Promise<string | null> => {
    if (!calendarSynced || !desktop || !accountRef.current) {
      return 'Calendar is not connected. Add a CalDAV address in Account Settings.';
    }
    const previous = events.find((event) => event.id === nextEvent.id);
    const scope = nextEvent.scope === 'series' ? 'series' : 'single';
    const movedCalendar = Boolean(previous && previous.calendarId !== nextEvent.calendarId);
    try {
      const result = await desktop.calendar.saveEvent({
        ...nextEvent,
        accountId: accountRef.current.id,
      });
      applyCalendarChange(result);
      if (!visibleCalendarIds.includes(nextEvent.calendarId)) {
        setVisibleCalendarIds((previousIds) =>
          previousIds.includes(nextEvent.calendarId)
            ? previousIds
            : [...previousIds, nextEvent.calendarId],
        );
      }
      setCalendarDate(fromDateKey(nextEvent.date));
      setSelectedDate(nextEvent.date);
      setEventModal(null);
      pushToast(
        !previous
          ? 'Event created'
          : scope === 'series'
            ? 'Series updated'
            : movedCalendar
              ? 'Event moved'
              : 'Event updated',
        { tone: 'success' },
      );
      return null;
    } catch (error) {
      return errorMessage(error, 'The event could not be saved.');
    }
  };

  const handleDeleteEvent = async (
    id: string,
    scope: EventEditScope = 'single',
  ): Promise<string | null> => {
    if (!calendarSynced || !desktop || !accountRef.current) {
      return 'Calendar is not connected. Add a CalDAV address in Account Settings.';
    }
    try {
      const result = await desktop.calendar.deleteEvent({
        id,
        scope,
        accountId: accountRef.current.id,
      });
      applyCalendarChange(result);
      setEventModal(null);
      pushToast(scope === 'series' ? 'Series deleted' : 'Event deleted', { tone: 'success' });
      return null;
    } catch (error) {
      return errorMessage(error, 'The event could not be deleted.');
    }
  };

  const handleMoveEvent = async (id: string, nextDate: string) => {
    const existing = events.find((event) => event.id === id);
    if (!existing || existing.date === nextDate) return;
    if (!calendarSynced || !desktop || !accountRef.current) {
      pushToast('Calendar is not connected. Add a CalDAV address in Account Settings.', {
        tone: 'error',
      });
      return;
    }
    const previous = { ...existing };
    const updated: CalendarEvent = { ...existing, date: nextDate };
    if (existing.allDay && existing.endDate) {
      const span = Math.max(
        0,
        differenceInCalendarDays(fromDateKey(existing.endDate), fromDateKey(existing.date)),
      );
      updated.endDate = dateKey(addDays(fromDateKey(nextDate), span));
    }
    const label = `Moved “${existing.title}” to ${formatDateShort(fromDateKey(nextDate), dateFormat)}`;

    const accountId = accountRef.current.id;
    setEvents((prev) => prev.map((event) => (event.id === id ? updated : event)));
    try {
      const result = await desktop.calendar.saveEvent({ ...updated, accountId });
      applyCalendarChange(result);
    } catch (error) {
      setEvents((prev) => prev.map((event) => (event.id === id ? previous : event)));
      pushToast(errorMessage(error, 'Could not move the event.'), { tone: 'error' });
      return;
    }
    pushToast(label, {
      tone: 'success',
      actionLabel: 'Undo',
      onAction: () => {
        void (async () => {
          try {
            const result = await desktop.calendar.saveEvent({ ...previous, accountId });
            applyCalendarChange(result);
          } catch (error) {
            pushToast(errorMessage(error, 'Could not undo that move.'), { tone: 'error' });
          }
        })();
      },
    });
  };

  const handleAddCalendar = async (
    name: string,
    color: string,
  ): Promise<{ ok: boolean; error?: string }> => {
    const cleanName = name.trim();
    if (!cleanName) return { ok: false, error: 'Give the calendar a name.' };
    if (calendars.some((calendar) => calendar.name.toLowerCase() === cleanName.toLowerCase())) {
      return { ok: false, error: 'A calendar with that name already exists.' };
    }

    if (!calendarSynced || !desktop || !accountRef.current) {
      return { ok: false, error: 'Add a CalDAV address in Account Settings to create calendars.' };
    }

    try {
      const result = await desktop.calendar.createCalendar({
        name: cleanName,
        color,
        accountId: accountRef.current.id,
      });
      setCalendars(result.calendars);
      setVisibleCalendarIds((previous) => {
        const ids = result.calendars.map((calendar) => calendar.id);
        const kept = previous.filter((id) => ids.includes(id));
        return [...kept, ...ids.filter((id) => !kept.includes(id))];
      });
      pushToast(`Calendar “${cleanName}” created`, { tone: 'success' });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: errorMessage(error, 'Could not create the calendar.') };
    }
  };

  const toggleCalendar = (id: string) => {
    setVisibleCalendarIds((previous) =>
      previous.includes(id)
        ? previous.filter((item) => item !== id)
        : [...previous, id],
    );
  };

  const handleSelectDate = (day: Date) => {
    setCalendarDate(day);
    setSelectedDate(dateKey(day));
  };

  const handleShiftCalendarMonth = (delta: number) => {
    const anchor = startOfMonth(addMonths(calendarDate, delta));
    setCalendarDate(anchor);
    setSelectedDate(calendarMode === 'agenda' ? dateKey(anchor) : null);
  };

  const handleCalendarModeChange = (nextMode: CalendarViewMode) => {
    setCalendarMode(nextMode);
    if (nextMode !== 'agenda' && selectedDate) {
      setCalendarDate(fromDateKey(selectedDate));
    }
  };

  const handleCalendarStep = (delta: number) => {
    setSelectedDate(null);
    if (calendarMode === 'month') {
      setCalendarDate((previous) => startOfMonth(addMonths(previous, delta)));
    } else if (calendarMode === 'week') {
      setCalendarDate((previous) => addWeeks(previous, delta));
    }
  };

  const handleCalendarToday = () => {
    setCalendarDate(startOfDay(new Date()));
    setSelectedDate(null);
  };

  const handleShowDateInAgenda = (key: string) => {
    setSelectedDate(key);
    setCalendarDate(fromDateKey(key));
    setCalendarMode('agenda');
  };

  const handleSync = () => {
    if (syncing || !connected) return;
    void syncEverything(false);
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable),
      );

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (typing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (
        event.key.toLowerCase() === 'c' &&
        !eventModal &&
        !accountModal &&
        !settingsOpen &&
        !sourceEmail
      ) {
        event.preventDefault();
        if (view === 'calendar') {
          openCreateEvent(selectedDate ?? dateKey(new Date()));
        } else {
          openNewCompose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
    // Handlers below intentionally use the latest compose/selection state.
  }, [view, eventModal, compose, selectedDate, accountModal, settingsOpen, sourceEmail]);

  if (!desktop) return <DesktopRequired />;
  if (!accountChecked) return <AppLoading />;
  if (!account) {
    return (
      <>
        <OnboardingScreen onConnected={handleConnected} />
        <ToastHost toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  return (
    <div className={cx('app-shell', view === 'calendar' && 'is-calendar')}>
      <Sidebar
        view={view}
        onViewChange={handleViewChange}
        folder={folder}
        onSelectFolder={handleSelectFolder}
        onMoveEmails={handleDropEmails}
        counts={folderCounts}
        messageCounts={folderMessageCounts}
        showFolderCounts={showFolderCounts}
        dateFormat={dateFormat}
        folders={foldersForSidebar}
        favoriteFolders={Array.isArray(account.favoriteFolders) ? account.favoriteFolders : []}
        onToggleFavorite={handleToggleFavoriteFolder}
        onCreateFolder={handleCreateFolder}
        onRenameFolder={handleRenameFolder}
        onMoveFolder={handleMoveFolder}
        onDeleteFolder={handleDeleteFolder}
        onMarkFolderRead={handleMarkFolderRead}
        onEmptyFolder={handleEmptyFolder}
        onSync={handleSync}
        syncing={syncing}
        account={identity}
        accountId={account.id}
        accounts={accounts}
        onRefreshAccounts={refreshAccounts}
        onSwitchAccount={handleSwitchAccount}
        onAddAccount={openAddAccount}
        calendarEnabled={calendarSynced}
        onOpenAccount={handleOpenAccount}
        onOpenSettings={handleOpenSettings}
        onCompose={handleSidebarPrimary}
        calendars={calendars}
        events={events}
        visibleCalendarIds={visibleCalendarIds}
        selectedDate={selectedDate}
        calendarDate={calendarDate}
        onToggleCalendar={toggleCalendar}
        onAddCalendar={handleAddCalendar}
        onSelectDate={handleSelectDate}
        onShiftCalendarMonth={handleShiftCalendarMonth}
      />

      <div className="app-main">
        <Topbar
          searchQuery={searchQuery}
          onSearchChange={handleSearchChange}
          searchInputRef={searchInputRef}
          onSync={handleSync}
          syncing={syncing}
          account={identity}
          onOpenAccount={handleOpenAccount}
          onOpenSettings={handleOpenSettings}
        />

        <main className="workspace">
          {view === 'mail' ? (
            <div className="mail-view">
              <MailList
                folder={folder}
                searchQuery={searchQuery}
                filter={filter}
                onFilterChange={handleFilterChange}
                emails={listEmails}
                counts={listCounts}
                selectedEmailId={selectedEmailId}
                onOpenEmail={handleOpenEmail}
                onStar={toggleStar}
                starredEnabled={starredEmails}
                selectionMode={selectionMode}
                onToggleSelectionMode={toggleSelectionMode}
                checkedIds={checkedIds}
                onCheckAll={checkAll}
                onBulkRead={bulkMarkRead}
                onBulkArchive={() => archiveEmails(checkedIds)}
                onBulkSpam={() => moveEmailsToFolder(checkedIds, 'spam')}
                onBulkNotSpam={() => restoreEmails(checkedIds, 'Moved to Inbox')}
                onBulkDelete={() => deleteEmails(checkedIds)}
                onBulkMove={(target) => moveEmailsToFolder(checkedIds, target)}
                onEmptyTrash={handleEmptyTrash}
                onEmptySpam={handleEmptySpam}
                onCancelSelection={cancelSelection}
                onResetFilter={() => handleFilterChange('all')}
                onClearSearch={() => handleSearchChange('')}
                hasOlder={Boolean(hasOlder[folder])}
                loadingOlder={loadingOlder}
                onLoadOlder={handleLoadOlder}
                serverSearchStatus={serverSearchStatus}
                folders={foldersForSidebar}
                folderLabels={folderLabels}
                previewLines={mailListPreviewLines}
                dateFormat={dateFormat}
                timeFormat={timeFormat}
              />
              <ReaderPane
                email={selectedEmail}
                onArchive={(id) => archiveEmails([id])}
                onDelete={(id) => deleteEmails([id])}
                onRestore={(id) => restoreEmails([id], 'Moved to Inbox')}
                onSpam={(id) => moveEmailsToFolder([id], 'spam')}
                onToggleRead={toggleRead}
                onToggleStar={toggleStar}
                starredEnabled={starredEmails}
                onMove={(id, target) => moveEmailsToFolder([id], target)}
                onReply={(email) => void openReply(email, false)}
                onReplyAll={(email) => void openReply(email, true)}
                onForward={(email) => void openForward(email)}
                onEditDraft={(email) => void openDraft(email)}
                bodyLoading={readerBodyLoading}
                onDownload={handleDownloadAttachment}
                onDownloadEmail={handleDownloadEmail}
                downloadingEmail={downloadingEmail}
                onViewSource={setSourceEmail}
                hiddenButtons={hiddenMailButtons}
                self={identity}
                folders={foldersForSidebar}
                folderLabels={folderLabels}
                dateFormat={dateFormat}
                timeFormat={timeFormat}
              />
            </div>
          ) : (
            <CalendarView
              calendarEnabled={calendarSynced}
              onOpenAccount={handleOpenAccount}
              calendars={calendars}
              events={visibleEvents}
              calendarDate={calendarDate}
              selectedDate={selectedDate}
              mode={calendarMode}
              onModeChange={handleCalendarModeChange}
              onPrev={() => handleCalendarStep(-1)}
              onNext={() => handleCalendarStep(1)}
              onToday={handleCalendarToday}
              onOpenEvent={openEditEvent}
              onCreateEvent={openCreateEvent}
              onMoveEvent={handleMoveEvent}
              onShowDateInAgenda={handleShowDateInAgenda}
              dateFormat={dateFormat}
              timeFormat={timeFormat}
            />
          )}
        </main>
      </div>

      {compose && (
        <ComposePanel
          key={compose.sessionId}
          compose={compose}
          error={composeError}
          onChange={updateCompose}
          onClose={handleComposeClose}
          onSend={handleSendCompose}
          onSaveDraft={handleSaveDraft}
          onToggleMinimize={() =>
            setCompose((previous) =>
              previous ? { ...previous, minimized: !previous.minimized } : previous,
            )
          }
          onToggleExpand={() =>
            setCompose((previous) =>
              previous
                ? { ...previous, expanded: !previous.expanded, minimized: false }
                : previous,
            )
          }
          onAddAttachments={handleAddAttachments}
          onRemoveAttachment={handleRemoveAttachment}
          hiddenButtons={hiddenComposeButtons}
          contacts={contacts}
          busy={composeBusy}
        />
      )}

      {eventModal && (eventModal.mode === 'create' || editingEvent) && (
        <EventModal
          key={
            eventModal.mode === 'edit'
              ? eventModal.eventId
              : `create-${eventModal.date}-${eventModal.startTime ?? ''}-${eventModal.allDay ? 'all' : 'timed'}`
          }
          state={eventModal}
          event={editingEvent}
          calendars={calendars}
          defaultCalendarId={defaultCalendarId}
          onClose={() => setEventModal(null)}
          onSave={handleSaveEvent}
          onDelete={handleDeleteEvent}
        />
      )}

      {accountModal && desktop && (
        accountModal === 'edit' && editingAccount ? (
          <AccountModal
            key={`edit-${editingAccount.id}`}
            account={editingAccount}
            onClose={closeAccountModal}
            onConnected={handleConnected}
            onDisconnected={handleDisconnected}
            onAddAccount={openAddAccount}
          />
        ) : (
          <AccountModal
            key="add"
            account={null}
            onClose={closeAccountModal}
            onConnected={handleConnected}
            onDisconnected={handleDisconnected}
          />
        )
      )}

      {settingsOpen && desktop && (
        <SettingsModal
          accentColor={accentColor}
          onAccentChange={setAccentColor}
          mailListPreviewLines={mailListPreviewLines}
          onMailListPreviewLinesChange={setMailListPreviewLines}
          dateFormat={dateFormat}
          onDateFormatChange={setDateFormat}
          timeFormat={timeFormat}
          onTimeFormatChange={setTimeFormat}
          onReplyInNewWindowChange={setReplyInNewWindow}
          onShowFolderCountsChange={setShowFolderCounts}
          onStarredEmailsChange={setStarredEmails}
          onMailDownloadRangeChange={() => {
            void syncEverything(true);
          }}
          onHiddenMailButtonsChange={setHiddenMailButtons}
          onHiddenComposeButtonsChange={setHiddenComposeButtons}
          onClose={() => setSettingsOpen(false)}
          onAddAccount={() => {
            setSettingsOpen(false);
            openAddAccount();
          }}
          onEditAccount={(target) => {
            setSettingsOpen(false);
            openAccountEditor(target);
          }}
          onAccountRemoved={handleAccountRemovedFromSettings}
          onAccountUpdated={handleAccountUpdated}
        />
      )}

      {sourceEmail && <SourceModal email={sourceEmail} onClose={() => setSourceEmail(null)} />}

      <ToastHost toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
