import { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  CheckSquare,
  CircleAlert,
  Clock,
  Download,
  Filter,
  FolderOpen,
  Mail,
  Palette,
  Pencil,
  PlaneTakeoff,
  Plus,
  RefreshCw,
  Settings,
  SpellCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import type {
  AccentColor,
  AccountFolderChoice,
  AccountPublic,
  AppSettings,
  ComposeButtonId,
  DateFormat,
  DesktopShortcutStatus,
  EmailRule,
  EmailRuleField,
  FolderRoleOverrides,
  InstantMailAccountState,
  InstantMailStatus,
  MailCheckInterval,
  MailDownloadRange,
  MailListPreviewLines,
  MailRole,
  MailViewButtonId,
  OutOfOfficeSettings,
  SignatureFormat,
  SpellCheckLanguages,
  TimeFormat,
  SyncFolderChoice,
} from '../types';
import { ACCENT_CHOICES } from '../data/accents';
import {
  MAIL_CHECK_INTERVAL_CHOICES,
  MAIL_DOWNLOAD_RANGE_CHOICES,
  isMailCheckInterval,
} from '../data/sync';
import {
  MAIL_LIST_PREVIEW_CHOICES,
  MAX_ATTACHMENT_MB_CHOICES,
  isMailListPreviewLines,
} from '../data/options';
import {
  DATE_FORMAT_CHOICES,
  DEFAULT_DATE_FORMAT,
  DEFAULT_TIME_FORMAT,
  TIME_FORMAT_CHOICES,
  isDateFormat,
  isTimeFormat,
} from '../data/datetime';
import { COMPOSE_BUTTON_CHOICES, MAIL_VIEW_BUTTON_CHOICES } from '../data/buttons';
import {
  cx,
  formatFullDate,
  htmlToText,
  sanitizeSignatureHtml,
  signatureToHtml,
  textToHtml,
} from '../lib/utils';

interface SettingsModalProps {
  onClose: () => void;
  accentColor: AccentColor;
  onAccentChange: (accent: AccentColor) => void;
  mailListPreviewLines: MailListPreviewLines;
  onMailListPreviewLinesChange: (lines: MailListPreviewLines) => void;
  dateFormat: DateFormat;
  onDateFormatChange: (format: DateFormat) => void;
  timeFormat: TimeFormat;
  onTimeFormatChange: (format: TimeFormat) => void;
  onReplyInNewWindowChange?: (enabled: boolean) => void;
  onShowFolderCountsChange?: (enabled: boolean) => void;
  onStarredEmailsChange?: (enabled: boolean) => void;
  onMailDownloadRangeChange?: () => void;
  onHiddenMailButtonsChange?: (hidden: MailViewButtonId[]) => void;
  onHiddenComposeButtonsChange?: (hidden: ComposeButtonId[]) => void;
  onAddAccount?: () => void;
  onEditAccount?: (account: AccountPublic) => void;
  onAccountRemoved?: (accountId: string, result: { revoked: boolean }) => void | Promise<void>;
  onAccountUpdated?: (account: AccountPublic) => void;
}

const MAIL_ROLE_FIELDS: { role: MailRole; label: string }[] = [
  { role: 'inbox', label: 'Inbox' },
  { role: 'sent', label: 'Sent' },
  { role: 'drafts', label: 'Drafts' },
  { role: 'archive', label: 'Archive' },
  { role: 'spam', label: 'Spam' },
  { role: 'trash', label: 'Trash' },
];

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' });

type SettingsTab = 'accounts' | 'mail' | 'appearance' | 'sync' | 'system';

const SETTINGS_TABS: { id: SettingsTab; label: string; icon: typeof Users }[] = [
  { id: 'accounts', label: 'Accounts', icon: Users },
  { id: 'mail', label: 'Mail & Writing', icon: Mail },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'sync', label: 'Sync & Background', icon: RefreshCw },
  { id: 'system', label: 'System', icon: Settings },
];

function normalizeFolderRoles(value?: FolderRoleOverrides): FolderRoleOverrides {
  const out: FolderRoleOverrides = {};
  if (!value) return out;
  for (const field of MAIL_ROLE_FIELDS) {
    const rawValue = value[field.role];
    const folderPath = typeof rawValue === 'string' ? rawValue.trim() : '';
    if (folderPath) out[field.role] = folderPath;
  }
  return out;
}

function folderRolesEqual(a?: FolderRoleOverrides, b?: FolderRoleOverrides): boolean {
  const left = normalizeFolderRoles(a);
  const right = normalizeFolderRoles(b);
  return MAIL_ROLE_FIELDS.every((field) => (left[field.role] || '') === (right[field.role] || ''));
}

function normalizeSyncSelection(value?: string[] | null): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (!id || id === 'starred' || out.includes(id)) continue;
    out.push(id);
  }
  if (!out.includes('inbox')) out.unshift('inbox');
  return out.sort();
}

function syncSelectionsEqual(a?: string[] | null, b?: string[] | null): boolean {
  const left = normalizeSyncSelection(a);
  const right = normalizeSyncSelection(b);
  if (left === null || right === null) return left === right;
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

interface SignatureDraft {
  format: SignatureFormat;
  text: string;
  html: string;
}

type SignatureLike =
  | SignatureDraft
  | {
      signature?: string;
      signatureHtml?: string;
      signatureFormat?: SignatureFormat;
    };

function normalizeText(value?: string): string {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
}

function normalizeSignatureDraft(value?: SignatureLike): SignatureDraft {
  const format = value ? ('format' in value ? value.format : value.signatureFormat) : 'text';
  const text = value ? ('text' in value ? value.text : value.signature) : '';
  const html = value ? ('html' in value ? value.html : value.signatureHtml) : '';
  return {
    format: format === 'html' ? 'html' : 'text',
    text: normalizeText(text),
    html: normalizeText(html),
  };
}

function signatureDraftEqual(a?: SignatureLike, b?: SignatureLike): boolean {
  return JSON.stringify(normalizeSignatureDraft(a)) === JSON.stringify(normalizeSignatureDraft(b));
}

function normalizeOutOfOffice(value?: OutOfOfficeSettings): OutOfOfficeSettings {
  return {
    enabled: Boolean(value?.enabled),
    subject: typeof value?.subject === 'string' ? value.subject.trim() : '',
    format: value?.format === 'html' ? 'html' : 'text',
    message: normalizeText(value?.message),
    messageHtml: normalizeText(value?.messageHtml),
    startDate: typeof value?.startDate === 'string' ? value.startDate : '',
    endDate: typeof value?.endDate === 'string' ? value.endDate : '',
  };
}

function outOfOfficeEqual(a?: OutOfOfficeSettings, b?: OutOfOfficeSettings): boolean {
  return JSON.stringify(normalizeOutOfOffice(a)) === JSON.stringify(normalizeOutOfOffice(b));
}

const RULE_FIELD_OPTIONS: { value: EmailRuleField; label: string }[] = [
  { value: 'from', label: 'From' },
  { value: 'subject', label: 'Subject' },
  { value: 'to', label: 'To' },
];

interface RuleFormState {
  field: EmailRuleField;
  contains: string;
  target: string;
}

interface RuleEditState extends RuleFormState {
  ruleId: string;
}

const EMPTY_RULE_FORM: RuleFormState = { field: 'from', contains: '', target: '' };

function newRuleId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `rule-${crypto.randomUUID()}`;
  }
  return `rule-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeRules(value?: EmailRule[]): EmailRule[] {
  if (!Array.isArray(value)) return [];
  const out: EmailRule[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const field = RULE_FIELD_OPTIONS.find((option) => option.value === item.field)?.value;
    const contains = typeof item.contains === 'string' ? item.contains.trim().slice(0, 200) : '';
    const target = typeof item.target === 'string' ? item.target.trim() : '';
    if (!field || !contains || !target || target === 'starred' || target === 'inbox') continue;
    let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : newRuleId();
    while (seen.has(id)) id = newRuleId();
    seen.add(id);
    out.push({ id, field, contains, target });
  }
  return out;
}

function rulesEqual(a?: EmailRule[], b?: EmailRule[]): boolean {
  const simplify = (list?: EmailRule[]) =>
    normalizeRules(list).map(({ field, contains, target }) => ({ field, contains, target }));
  return JSON.stringify(simplify(a)) === JSON.stringify(simplify(b));
}

function ruleTargetLabel(target: string, folders?: { id: string; label: string }[]): string {
  const found = (folders || []).find((folder) => String(folder.id) === target);
  if (found) return found.label;
  const roles: Record<string, string> = {
    sent: 'Sent',
    drafts: 'Drafts',
    archive: 'Archive',
    spam: 'Spam',
    trash: 'Trash',
  };
  if (roles[target]) return roles[target];
  if (target.startsWith('box:')) return target.slice(4);
  return target;
}

function instantMailStatusLabel(status: InstantMailAccountState): string {
  switch (status) {
    case 'connected':
      return 'Connected';
    case 'connecting':
      return 'Connecting…';
    case 'reconnecting':
      return 'Reconnecting…';
    case 'unsupported':
      return 'Server does not support IMAP push';
    default:
      return 'Off';
  }
}

export function SettingsModal({
  onClose,
  accentColor,
  onAccentChange,
  mailListPreviewLines,
  onMailListPreviewLinesChange,
  dateFormat,
  onDateFormatChange,
  timeFormat,
  onTimeFormatChange,
  onReplyInNewWindowChange,
  onShowFolderCountsChange,
  onStarredEmailsChange,
  onMailDownloadRangeChange,
  onHiddenMailButtonsChange,
  onHiddenComposeButtonsChange,
  onAddAccount,
  onEditAccount,
  onAccountRemoved,
  onAccountUpdated,
}: SettingsModalProps) {
  const desktop = typeof window !== 'undefined' ? window.daymail : undefined;
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [tab, setTab] = useState<SettingsTab>('accounts');
  const [spellCheckLanguages, setSpellCheckLanguages] = useState<SpellCheckLanguages>({
    available: [],
    system: '',
  });
  const [busy, setBusy] = useState(false);
  const [defaultBusy, setDefaultBusy] = useState(false);
  const [defaultNote, setDefaultNote] = useState<string | null>(null);
  const [shortcutStatus, setShortcutStatus] = useState<DesktopShortcutStatus | null>(null);
  const [shortcutBusy, setShortcutBusy] = useState(false);
  const [shortcutNote, setShortcutNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [instantStatus, setInstantStatus] = useState<InstantMailStatus | null>(null);
  const [accounts, setAccounts] = useState<AccountPublic[] | null>(null);
  const [activeAccountId, setActiveAccountId] = useState('');
  const [selectedAccountId, setSelectedAccountId] = useState('');
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [folderChoices, setFolderChoices] = useState<Record<string, AccountFolderChoice[]>>({});
  const [folderRoleDrafts, setFolderRoleDrafts] = useState<Record<string, FolderRoleOverrides>>({});
  const [syncFolderChoices, setSyncFolderChoices] = useState<
    Record<string, SyncFolderChoice[] | undefined>
  >({});
  const [syncFolderDrafts, setSyncFolderDrafts] = useState<Record<string, string[] | null>>({});
  const [signatureDrafts, setSignatureDrafts] = useState<Record<string, SignatureDraft>>({});
  const [outOfOfficeDrafts, setOutOfOfficeDrafts] = useState<
    Record<string, OutOfOfficeSettings>
  >({});
  const [ruleDrafts, setRuleDrafts] = useState<Record<string, EmailRule[]>>({});
  const [ruleForms, setRuleForms] = useState<Record<string, RuleFormState>>({});
  const [ruleErrors, setRuleErrors] = useState<Record<string, string>>({});
  const [ruleEdits, setRuleEdits] = useState<Record<string, RuleEditState>>({});
  const [ruleEditErrors, setRuleEditErrors] = useState<Record<string, string>>({});
  const initialAccentRef = useRef<AccentColor>(accentColor);
  const initialPreviewRef = useRef<MailListPreviewLines>(mailListPreviewLines);
  const initialDownloadRangeRef = useRef<MailDownloadRange>('1m');

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    Promise.all([desktop.account.list(), desktop.account.get().catch(() => null)])
      .then(([list, activeAccount]) => {
        if (!active) return;
        setAccounts(list);
        setActiveAccountId(activeAccount?.id || '');
        setSelectedAccountId(activeAccount?.id || list[0]?.id || '');
        const drafts: Record<string, FolderRoleOverrides> = {};
        const syncDrafts: Record<string, string[] | null> = {};
        const signatureValues: Record<string, SignatureDraft> = {};
        const outOfOfficeValues: Record<string, OutOfOfficeSettings> = {};
        const ruleValues: Record<string, EmailRule[]> = {};
        for (const item of list) {
          drafts[item.id] = normalizeFolderRoles(item.folderRoles);
          syncDrafts[item.id] = Array.isArray(item.syncFolders) ? [...item.syncFolders] : null;
          signatureValues[item.id] = normalizeSignatureDraft(item);
          outOfOfficeValues[item.id] = normalizeOutOfOffice(item.outOfOffice);
          ruleValues[item.id] = normalizeRules(item.rules);
        }
        setFolderRoleDrafts(drafts);
        setSyncFolderDrafts(syncDrafts);
        setSignatureDrafts(signatureValues);
        setOutOfOfficeDrafts(outOfOfficeValues);
        setRuleDrafts(ruleValues);
        for (const item of list) {
          desktop.account
            .folderChoices(item.id)
            .then((choices) => {
              if (!active) return;
              setFolderChoices((previous) => ({
                ...previous,
                [item.id]: Array.isArray(choices) ? choices : [],
              }));
            })
            .catch(() => {
              if (!active) return;
              setFolderChoices((previous) => ({ ...previous, [item.id]: [] }));
            });
          desktop.account
            .syncFolderChoices(item.id)
            .then((choices) => {
              if (!active) return;
              setSyncFolderChoices((previous) => ({
                ...previous,
                [item.id]: Array.isArray(choices) ? choices : [],
              }));
            })
            .catch(() => {
              if (!active) return;
              setSyncFolderChoices((previous) => ({ ...previous, [item.id]: [] }));
            });
        }
      })
      .catch(() => {
        if (active) setAccounts([]);
      });
    return () => {
      active = false;
    };
  }, [desktop]);

  useEffect(() => {
    if (!desktop?.sync?.instantStatus) return;
    let active = true;
    const refresh = () => {
      desktop.sync
        .instantStatus()
        .then((value) => {
          if (active) setInstantStatus(value);
        })
        .catch(() => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 1500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [desktop]);

  useEffect(() => {
    if (!desktop?.settings?.desktopShortcutStatus) return;
    let active = true;
    desktop.settings
      .desktopShortcutStatus()
      .then((status) => {
        if (active) setShortcutStatus(status);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [desktop]);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    desktop.settings
      .spellCheckLanguages()
      .then((value) => {
        if (active) setSpellCheckLanguages(value);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [desktop]);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    desktop.settings
      .get()
      .then((value) => {
        if (!active) return;
        const previewLines = isMailListPreviewLines(value.mailListPreviewLines)
          ? value.mailListPreviewLines
          : 2;
        initialAccentRef.current = value.accentColor;
        initialPreviewRef.current = previewLines;
        initialDownloadRangeRef.current = value.mailDownloadRange;
        onAccentChange(value.accentColor);
        onMailListPreviewLinesChange(previewLines);
        setSettings(value);
      })
      .catch(() => {
        if (active) setError('Daymail could not load the settings. Close this window and try again.');
      });
    return () => {
      active = false;
    };
  }, [desktop, onAccentChange, onMailListPreviewLinesChange]);

  const restorePreview = () => {
    onAccentChange(initialAccentRef.current);
    onMailListPreviewLinesChange(initialPreviewRef.current);
  };

  const handleClose = () => {
    if (busy || removingId) return;
    restorePreview();
    onClose();
  };

  const handleAddAccount = () => {
    if (busy || removingId || !onAddAccount) return;
    restorePreview();
    onAddAccount();
  };

  const handleEditAccount = (account: AccountPublic) => {
    if (busy || removingId || !onEditAccount) return;
    restorePreview();
    onEditAccount(account);
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy && !removingId) {
        restorePreview();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [busy, removingId, onClose, onAccentChange, onMailListPreviewLinesChange]);

  const toggle = (key: keyof AppSettings) => {
    setError(null);
    setSettings((previous) => (previous ? { ...previous, [key]: !previous[key] } : previous));
  };

  const selectAccent = (accent: AccentColor) => {
    if (busy) return;
    setError(null);
    setSettings((previous) => (previous ? { ...previous, accentColor: accent } : previous));
    onAccentChange(accent);
  };

  const selectMailInterval = (value: number) => {
    if (busy || !isMailCheckInterval(value)) return;
    setError(null);
    setSettings((previous) =>
      previous ? { ...previous, mailCheckInterval: value as MailCheckInterval } : previous,
    );
  };

  const selectMailListPreviewLines = (value: number) => {
    if (busy || !isMailListPreviewLines(value)) return;
    setError(null);
    setSettings((previous) =>
      previous ? { ...previous, mailListPreviewLines: value } : previous,
    );
    onMailListPreviewLinesChange(value);
  };

  const selectDateFormat = (value: DateFormat) => {
    if (busy || !isDateFormat(value)) return;
    setError(null);
    setSettings((previous) => (previous ? { ...previous, dateFormat: value } : previous));
  };

  const selectTimeFormat = (value: TimeFormat) => {
    if (busy || !isTimeFormat(value)) return;
    setError(null);
    setSettings((previous) => (previous ? { ...previous, timeFormat: value } : previous));
  };

  const selectSpellCheckLanguage = (value: string) => {
    if (busy) return;
    setError(null);
    setSettings((previous) => (previous ? { ...previous, spellCheckLanguage: value } : previous));
  };

  const selectMailDownloadRange = (value: string) => {
    if (busy) return;
    const range = MAIL_DOWNLOAD_RANGE_CHOICES.find((choice) => choice.value === value);
    if (!range) return;
    setError(null);
    setSettings((previous) =>
      previous ? { ...previous, mailDownloadRange: range.value as MailDownloadRange } : previous,
    );
  };

  const selectMaxAttachmentMb = (value: number) => {
    if (busy) return;
    const limit = MAX_ATTACHMENT_MB_CHOICES.find((choice) => choice === value);
    if (!limit) return;
    setError(null);
    setSettings((previous) => (previous ? { ...previous, maxAttachmentMb: limit } : previous));
  };

  const toggleMailButton = (id: MailViewButtonId) => {
    if (busy) return;
    setError(null);
    setSettings((previous) => {
      if (!previous) return previous;
      const hidden = previous.hiddenMailButtons.includes(id)
        ? previous.hiddenMailButtons.filter((item) => item !== id)
        : [...previous.hiddenMailButtons, id];
      return { ...previous, hiddenMailButtons: hidden };
    });
  };

  const toggleComposeButton = (id: ComposeButtonId) => {
    if (busy) return;
    setError(null);
    setSettings((previous) => {
      if (!previous) return previous;
      const hidden = previous.hiddenComposeButtons.includes(id)
        ? previous.hiddenComposeButtons.filter((item) => item !== id)
        : [...previous.hiddenComposeButtons, id];
      return { ...previous, hiddenComposeButtons: hidden };
    });
  };

  const handleRoleChange = (accountId: string, role: MailRole, folderPath: string) => {
    if (busy) return;
    setError(null);
    setFolderRoleDrafts((previous) => {
      const next = { ...(previous[accountId] || {}) };
      if (!folderPath) {
        delete next[role];
      } else {
        for (const field of MAIL_ROLE_FIELDS) {
          if (field.role !== role && next[field.role] === folderPath) delete next[field.role];
        }
        next[role] = folderPath;
      }
      return { ...previous, [accountId]: next };
    });
  };

  const updateRuleForm = (accountId: string, patch: Partial<RuleFormState>) => {
    if (busy || removingId) return;
    setError(null);
    setRuleForms((previous) => ({
      ...previous,
      [accountId]: { ...EMPTY_RULE_FORM, ...(previous[accountId] || {}), ...patch },
    }));
    setRuleErrors((previous) => {
      if (!(accountId in previous)) return previous;
      const next = { ...previous };
      delete next[accountId];
      return next;
    });
  };

  const addRule = (account: AccountPublic) => {
    if (busy || removingId) return;
    const form = ruleForms[account.id] || EMPTY_RULE_FORM;
    const contains = form.contains.trim();
    if (!contains) {
      setRuleErrors((previous) => ({
        ...previous,
        [account.id]: 'Type the text to match in the message.',
      }));
      return;
    }
    const targets = (account.folders || []).filter(
      (folder) => folder.id !== 'inbox' && folder.id !== 'starred',
    );
    if (!form.target || !targets.some((folder) => folder.id === form.target)) {
      setRuleErrors((previous) => ({
        ...previous,
        [account.id]: 'Choose the folder to move matching mail to.',
      }));
      return;
    }
    const rule: EmailRule = {
      id: newRuleId(),
      field: form.field,
      contains: contains.slice(0, 200),
      target: form.target,
    };
    setRuleDrafts((previous) => ({
      ...previous,
      [account.id]: [...(previous[account.id] || normalizeRules(account.rules)), rule],
    }));
    setRuleForms((previous) => ({
      ...previous,
      [account.id]: { ...form, contains: '' },
    }));
    setRuleErrors((previous) => {
      if (!(account.id in previous)) return previous;
      const next = { ...previous };
      delete next[account.id];
      return next;
    });
  };

  const clearRuleEditError = (accountId: string) => {
    setRuleEditErrors((previous) => {
      if (!(accountId in previous)) return previous;
      const next = { ...previous };
      delete next[accountId];
      return next;
    });
  };

  const startEditRule = (accountId: string, rule: EmailRule) => {
    if (busy || removingId) return;
    setError(null);
    setRuleEdits((previous) => ({
      ...previous,
      [accountId]: {
        ruleId: rule.id,
        field: rule.field,
        contains: rule.contains,
        target: rule.target,
      },
    }));
    clearRuleEditError(accountId);
  };

  const updateEditRule = (accountId: string, patch: Partial<RuleFormState>) => {
    if (busy || removingId) return;
    setError(null);
    setRuleEdits((previous) =>
      previous[accountId]
        ? { ...previous, [accountId]: { ...previous[accountId], ...patch } }
        : previous,
    );
    clearRuleEditError(accountId);
  };

  const cancelEditRule = (accountId: string) => {
    if (busy || removingId) return;
    setError(null);
    setRuleEdits((previous) => {
      if (!(accountId in previous)) return previous;
      const next = { ...previous };
      delete next[accountId];
      return next;
    });
    clearRuleEditError(accountId);
  };

  const saveEditRule = (accountId: string, account: AccountPublic) => {
    if (busy || removingId) return;
    const edit = ruleEdits[accountId];
    if (!edit) return;
    setError(null);
    const contains = edit.contains.trim();
    if (!contains) {
      setRuleEditErrors((previous) => ({
        ...previous,
        [accountId]: 'Type the text to match in the message.',
      }));
      return;
    }
    const currentRules = ruleDrafts[accountId] || normalizeRules(account.rules);
    const currentRule = currentRules.find((rule) => rule.id === edit.ruleId);
    if (!currentRule) {
      cancelEditRule(accountId);
      return;
    }
    const targets = (account.folders || []).filter(
      (folder) => folder.id !== 'inbox' && folder.id !== 'starred',
    );
    const targetAllowed =
      edit.target === currentRule.target || targets.some((folder) => folder.id === edit.target);
    if (!edit.target || !targetAllowed) {
      setRuleEditErrors((previous) => ({
        ...previous,
        [accountId]: 'Choose the folder to move matching mail to.',
      }));
      return;
    }
    setRuleDrafts((previous) => ({
      ...previous,
      [accountId]: currentRules.map((rule) =>
        rule.id === edit.ruleId
          ? {
              ...rule,
              field: edit.field,
              contains: contains.slice(0, 200),
              target: edit.target,
            }
          : rule,
      ),
    }));
    setRuleEdits((previous) => {
      if (!(accountId in previous)) return previous;
      const next = { ...previous };
      delete next[accountId];
      return next;
    });
    clearRuleEditError(accountId);
  };

  const removeRule = (accountId: string, ruleId: string) => {
    if (busy || removingId) return;
    setError(null);
    setRuleDrafts((previous) => ({
      ...previous,
      [accountId]: (previous[accountId] || []).filter((rule) => rule.id !== ruleId),
    }));
    setRuleEdits((previous) => {
      if (!previous[accountId] || previous[accountId].ruleId !== ruleId) return previous;
      const next = { ...previous };
      delete next[accountId];
      return next;
    });
    clearRuleEditError(accountId);
  };

  const moveRule = (accountId: string, index: number, offset: number) => {
    if (busy || removingId) return;
    setError(null);
    setRuleDrafts((previous) => {
      const account = accounts?.find((item) => item.id === accountId);
      const rules = [...(previous[accountId] || normalizeRules(account?.rules))];
      const nextIndex = index + offset;
      if (index < 0 || index >= rules.length || nextIndex < 0 || nextIndex >= rules.length) {
        return previous;
      }
      const [moved] = rules.splice(index, 1);
      rules.splice(nextIndex, 0, moved);
      return { ...previous, [accountId]: rules };
    });
  };

  const updateSignatureDraft = (accountId: string, patch: Partial<SignatureDraft>) => {
    if (busy || removingId) return;
    setError(null);
    setSignatureDrafts((previous) => {
      const account = accounts?.find((item) => item.id === accountId);
      const current = previous[accountId] ?? normalizeSignatureDraft(account);
      return { ...previous, [accountId]: { ...current, ...patch } };
    });
  };

  const handleSignatureFormatChange = (accountId: string, format: SignatureFormat) => {
    if (busy || removingId) return;
    setError(null);
    setSignatureDrafts((previous) => {
      const account = accounts?.find((item) => item.id === accountId);
      const current = previous[accountId] ?? normalizeSignatureDraft(account);
      const next: SignatureDraft = { ...current, format };
      if (format === 'html' && !next.html && next.text) {
        next.html = textToHtml(next.text);
      } else if (format === 'text' && !next.text && next.html) {
        next.text = htmlToText(sanitizeSignatureHtml(next.html)).trim();
      }
      return { ...previous, [accountId]: next };
    });
  };

  const updateOutOfOffice = (
    accountId: string,
    patch: Partial<OutOfOfficeSettings>,
  ) => {
    if (busy || removingId) return;
    setError(null);
    setOutOfOfficeDrafts((previous) => {
      const current =
        previous[accountId] ??
        normalizeOutOfOffice(accounts?.find((item) => item.id === accountId)?.outOfOffice);
      return { ...previous, [accountId]: { ...current, ...patch } };
    });
  };

  const handleOutOfOfficeFormatChange = (accountId: string, format: SignatureFormat) => {
    if (busy || removingId) return;
    setError(null);
    setOutOfOfficeDrafts((previous) => {
      const account = accounts?.find((item) => item.id === accountId);
      const current = previous[accountId] ?? normalizeOutOfOffice(account?.outOfOffice);
      if ((current.format === 'html' ? 'html' : 'text') === format) return previous;
      const next: OutOfOfficeSettings = { ...current, format };
      if (format === 'html') {
        next.messageHtml = textToHtml(next.message);
      } else {
        next.message = htmlToText(sanitizeSignatureHtml(next.messageHtml)).trim();
      }
      return { ...previous, [accountId]: next };
    });
  };

  const setSyncDraft = (accountId: string, selection: string[] | null) => {
    if (busy || removingId) return;
    setError(null);
    setSyncFolderDrafts((previous) => ({ ...previous, [accountId]: selection }));
  };

  const toggleSyncFolder = (accountId: string, folderId: string) => {
    if (busy || removingId) return;
    const choices = syncFolderChoices[accountId];
    if (!choices || choices.length === 0) return;
    const current = syncFolderDrafts[accountId];
    const selected = new Set<string>(
      current === null || current === undefined ? choices.map((choice) => choice.id) : current,
    );
    selected.add('inbox');
    if (selected.has(folderId)) {
      const remove = new Set<string>([folderId]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const choice of choices) {
          if (choice.parent && remove.has(choice.parent) && !remove.has(choice.id)) {
            remove.add(choice.id);
            changed = true;
          }
        }
      }
      for (const id of remove) selected.delete(id);
      selected.add('inbox');
    } else {
      selected.add(folderId);
      let parent = choices.find((choice) => choice.id === folderId)?.parent;
      while (parent) {
        selected.add(parent);
        parent = choices.find((choice) => choice.id === parent)?.parent;
      }
      selected.add('inbox');
    }
    const ordered = choices.map((choice) => choice.id).filter((id) => selected.has(id));
    setError(null);
    setSyncFolderDrafts((previous) => ({
      ...previous,
      [accountId]: ordered.length === choices.length ? null : ordered,
    }));
  };

  const handleSetDefaultMail = async () => {
    if (!desktop?.mailto || defaultBusy) return;
    setDefaultBusy(true);
    setDefaultNote(null);
    setError(null);
    try {
      const result = await desktop.mailto.setDefault();
      setDefaultNote(
        result.settingsOpened
          ? 'Windows Settings is open. Choose Daymail for Mail.'
          : 'Daymail is registered. Open Windows Settings > Apps > Default apps and choose Daymail for Mail.',
      );
    } catch (setDefaultError) {
      setError(
        setDefaultError instanceof Error
          ? setDefaultError.message
          : 'Daymail could not register for mailto links.',
      );
    } finally {
      setDefaultBusy(false);
    }
  };

  const handleCreateDesktopShortcut = async () => {
    if (!desktop?.settings?.createDesktopShortcut || shortcutBusy) return;
    setShortcutBusy(true);
    setShortcutNote(null);
    setError(null);
    try {
      const status = await desktop.settings.createDesktopShortcut();
      setShortcutStatus(status);
      setShortcutNote('Daymail shortcut created on the Desktop.');
    } catch (shortcutError) {
      setShortcutNote(
        shortcutError instanceof Error
          ? shortcutError.message
          : 'Daymail could not create the desktop shortcut.',
      );
    } finally {
      setShortcutBusy(false);
    }
  };

  const handleRemoveClick = async (account: AccountPublic) => {
    if (!desktop || busy || removingId) return;
    if (confirmRemoveId !== account.id) {
      setConfirmRemoveId(account.id);
      setError(null);
      return;
    }
    setRemovingId(account.id);
    setConfirmRemoveId(null);
    setError(null);
    try {
      const result = await desktop.account.disconnect(account.id);
      const [list, activeAccount] = await Promise.all([
        desktop.account.list(),
        desktop.account.get().catch(() => null),
      ]);
      setAccounts(list);
      setActiveAccountId(activeAccount?.id || '');
      setSelectedAccountId(activeAccount?.id || list[0]?.id || '');
      setFolderRoleDrafts((previous) => {
        const next: Record<string, FolderRoleOverrides> = {};
        for (const item of list) {
          next[item.id] = previous[item.id] ?? normalizeFolderRoles(item.folderRoles);
        }
        return next;
      });
      setFolderChoices((previous) => {
        const next = { ...previous };
        delete next[account.id];
        return next;
      });
      setSyncFolderDrafts((previous) => {
        const next: Record<string, string[] | null> = {};
        for (const item of list) {
          next[item.id] =
            item.id in previous
              ? previous[item.id]
              : Array.isArray(item.syncFolders)
                ? [...item.syncFolders]
                : null;
        }
        return next;
      });
      setSyncFolderChoices((previous) => {
        const next = { ...previous };
        delete next[account.id];
        return next;
      });
      setSignatureDrafts((previous) => {
        const next: Record<string, SignatureDraft> = {};
        for (const item of list) {
          next[item.id] = previous[item.id] ?? normalizeSignatureDraft(item);
        }
        return next;
      });
      setOutOfOfficeDrafts((previous) => {
        const next: Record<string, OutOfOfficeSettings> = {};
        for (const item of list) {
          next[item.id] = previous[item.id] ?? normalizeOutOfOffice(item.outOfOffice);
        }
        return next;
      });
      setRuleDrafts((previous) => {
        const next: Record<string, EmailRule[]> = {};
        for (const item of list) {
          next[item.id] = previous[item.id] ?? normalizeRules(item.rules);
        }
        return next;
      });
      setRuleForms((previous) => {
        const next = { ...previous };
        delete next[account.id];
        return next;
      });
      setRuleErrors((previous) => {
        const next = { ...previous };
        delete next[account.id];
        return next;
      });
      if (onAccountRemoved) {
        await onAccountRemoved(account.id, { revoked: Boolean(result.revoked) });
      }
      if (list.length === 0) onClose();
    } catch (removeError) {
      setError(
        removeError instanceof Error
          ? removeError.message
          : 'Daymail could not remove the account.',
      );
    } finally {
      setRemovingId(null);
    }
  };

  const handleSave = async () => {
    if (!desktop || !settings || busy || removingId) return;
    setBusy(true);
    setError(null);
    const outOfOfficeForSave: Record<string, OutOfOfficeSettings> = {};
    for (const item of accounts || []) {
      const draft = normalizeOutOfOffice(outOfOfficeDrafts[item.id] ?? item.outOfOffice);
      const messageHtml = draft.format === 'html' ? sanitizeSignatureHtml(draft.messageHtml) : '';
      const message = draft.format === 'html' ? htmlToText(messageHtml).trim() : draft.message;
      if (draft.enabled && !message) {
        setError(`Write an out-of-office message for ${item.email}.`);
        setBusy(false);
        return;
      }
      if (draft.startDate && draft.endDate && draft.endDate < draft.startDate) {
        setError(`The out-of-office end date for ${item.email} must be on or after the first day.`);
        setBusy(false);
        return;
      }
      outOfOfficeForSave[item.id] = { ...draft, message, messageHtml };
    }
    try {
      const changedOutOfOfficeAccounts = (accounts || []).filter(
        (item) => !outOfOfficeEqual(outOfOfficeForSave[item.id], item.outOfOffice),
      );
      for (const item of changedOutOfOfficeAccounts) {
        const saved = await desktop.account.saveOutOfOffice({
          accountId: item.id,
          outOfOffice: outOfOfficeForSave[item.id],
        });
        setAccounts((previous) =>
          previous ? previous.map((row) => (row.id === saved.id ? saved : row)) : previous,
        );
        onAccountUpdated?.(saved);
      }
      const changedRuleAccounts = (accounts || []).filter(
        (item) => !rulesEqual(ruleDrafts[item.id], item.rules),
      );
      for (const item of changedRuleAccounts) {
        const saved = await desktop.account.saveRules({
          accountId: item.id,
          rules: normalizeRules(ruleDrafts[item.id]),
        });
        setAccounts((previous) =>
          previous ? previous.map((row) => (row.id === saved.id ? saved : row)) : previous,
        );
        onAccountUpdated?.(saved);
      }
      const changedSignatureAccounts = (accounts || []).filter(
        (item) => !signatureDraftEqual(signatureDrafts[item.id], item),
      );
      for (const item of changedSignatureAccounts) {
        const draft = normalizeSignatureDraft(signatureDrafts[item.id] ?? item);
        const saved = await desktop.account.saveSignature({
          accountId: item.id,
          signature: draft.text,
          signatureHtml: sanitizeSignatureHtml(draft.html),
          signatureFormat: draft.format,
        });
        setAccounts((previous) =>
          previous ? previous.map((row) => (row.id === saved.id ? saved : row)) : previous,
        );
        onAccountUpdated?.(saved);
      }
      const changedSyncAccounts = (accounts || []).filter(
        (item) => !syncSelectionsEqual(syncFolderDrafts[item.id], item.syncFolders),
      );
      for (const item of changedSyncAccounts) {
        const draft = syncFolderDrafts[item.id];
        await desktop.account.saveSyncFolders({
          accountId: item.id,
          syncFolders:
            draft === null || draft === undefined ? null : normalizeSyncSelection(draft),
        });
      }
      const changedAccounts = (accounts || []).filter(
        (item) => !folderRolesEqual(folderRoleDrafts[item.id], item.folderRoles),
      );
      for (const item of changedAccounts) {
        await desktop.account.saveFolderRoles({
          accountId: item.id,
          folderRoles: normalizeFolderRoles(folderRoleDrafts[item.id]),
        });
      }
      await desktop.settings.save(settings);
      const downloadRangeChanged = settings.mailDownloadRange !== initialDownloadRangeRef.current;
      initialAccentRef.current = settings.accentColor;
      initialPreviewRef.current = settings.mailListPreviewLines;
      initialDownloadRangeRef.current = settings.mailDownloadRange;
      onReplyInNewWindowChange?.(Boolean(settings.replyInNewWindow));
      onShowFolderCountsChange?.(Boolean(settings.showFolderCounts));
      onStarredEmailsChange?.(Boolean(settings.starredEmails));
      onHiddenMailButtonsChange?.([...settings.hiddenMailButtons]);
      onHiddenComposeButtonsChange?.([...settings.hiddenComposeButtons]);
      onDateFormatChange(
        isDateFormat(settings.dateFormat) ? settings.dateFormat : DEFAULT_DATE_FORMAT,
      );
      onTimeFormatChange(isTimeFormat(settings.timeFormat) ? settings.timeFormat : DEFAULT_TIME_FORMAT);
      onClose();
      if (downloadRangeChanged) onMailDownloadRangeChange?.();
    } catch (saveError) {
      setError(
        saveError instanceof Error ? saveError.message : 'Daymail could not save the settings.',
      );
      setBusy(false);
    }
  };

  const selectedAccount =
    accounts && accounts.length > 0
      ? accounts.find((item) => item.id === selectedAccountId) || accounts[0]
      : null;
  const visibleAccounts = selectedAccount ? [selectedAccount] : [];
  const accountPicker =
    accounts && accounts.length > 1 ? (
      <div className="settings-account-picker">
        <label htmlFor="settings-account-select">Account</label>
        <select
          id="settings-account-select"
          className="settings-select settings-account-select"
          aria-label="Account"
          value={selectedAccount?.id || ''}
          onChange={(event) => setSelectedAccountId(event.target.value)}
          disabled={busy || removingId !== null}
        >
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name ? `${account.name} — ${account.email}` : account.email}
              {account.id === activeAccountId ? ' (Current)' : ''}
            </option>
          ))}
        </select>
      </div>
    ) : null;

  const savedDateFormat = settings?.dateFormat;
  const previewDateFormat = isDateFormat(savedDateFormat)
    ? savedDateFormat
    : isDateFormat(dateFormat)
      ? dateFormat
      : DEFAULT_DATE_FORMAT;
  const savedTimeFormat = settings?.timeFormat;
  const previewTimeFormat = isTimeFormat(savedTimeFormat)
    ? savedTimeFormat
    : isTimeFormat(timeFormat)
      ? timeFormat
      : DEFAULT_TIME_FORMAT;
  const dateTimePreview = formatFullDate(
    new Date().toISOString(),
    previewDateFormat,
    previewTimeFormat,
  );

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) handleClose();
      }}
    >
      <div
        className="modal-card settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
      >
        <div className="account-modal-accent" />
        <header className="modal-header">
          <div>
            <span className="modal-eyebrow">Daymail Settings</span>
            <h2 id="settings-modal-title">Preferences</h2>
          </div>
          <button
            type="button"
            className="icon-button subtle"
            onClick={handleClose}
            disabled={busy || removingId !== null}
            aria-label="Close settings"
          >
            <X size={18} />
          </button>
        </header>

        <div className="settings-tabs" role="tablist" aria-label="Settings categories">
          {SETTINGS_TABS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={`settings-tab-${item.id}`}
                aria-selected={active}
                aria-controls="settings-panel"
                className={cx('settings-tab', active && 'is-active')}
                onClick={() => {
                  setTab(item.id);
                  setError(null);
                }}
                disabled={busy || removingId !== null}
              >
                <Icon size={14} />
                {item.label}
              </button>
            );
          })}
        </div>

        <div
          className="account-modal-body"
          id="settings-panel"
          role="tabpanel"
          aria-labelledby={`settings-tab-${tab}`}
        >
          {settings ? (
            <>
              <p className="account-intro">
                Set up accounts, mail, appearance, sync, and app options.
              </p>

              {tab === 'accounts' && accountPicker}

              {tab === 'accounts' && (
                <>
              <section className="account-section" aria-label="Email accounts">
                <div className="account-section-title">
                  <Users size={14} />
                  Email Accounts
                </div>
                <div className="settings-options">
                  {accounts === null ? (
                    <p className="settings-note">Loading accounts…</p>
                  ) : accounts.length === 0 ? (
                    <p className="settings-note">No email accounts are connected.</p>
                  ) : (
                    visibleAccounts.map((account) => {
                      const removing = removingId === account.id;
                      const confirming = confirmRemoveId === account.id;
                      return (
                        <div className="settings-account-row" key={account.id}>
                          <span className="settings-account-text">
                            <strong>{account.name || account.email}</strong>
                            <small>
                              {account.email}
                              {account.id === activeAccountId ? ' · Current account' : ''}
                            </small>
                          </span>
                          <span className="settings-account-actions">
                            <button
                              type="button"
                              className="btn ghost small-btn"
                              onClick={() => handleEditAccount(account)}
                              disabled={busy || removingId !== null || !onEditAccount}
                            >
                              <Pencil size={13} /> Edit
                            </button>
                            <button
                              type="button"
                              className={cx(
                                'btn danger-ghost small-btn',
                                confirming && 'is-confirming',
                              )}
                              onClick={() => void handleRemoveClick(account)}
                              disabled={busy || removingId !== null}
                              title="Remove Account and Its Saved Mail Cache from This PC"
                            >
                              <Trash2 size={13} />
                              {removing
                                ? 'Removing…'
                                : confirming
                                  ? 'Click Again to Remove'
                                  : 'Remove'}
                            </button>
                          </span>
                        </div>
                      );
                    })
                  )}
                  <button
                    type="button"
                    className="btn subtle small-btn settings-add-account"
                    onClick={handleAddAccount}
                    disabled={busy || removingId !== null || !onAddAccount}
                  >
                    <Plus size={14} /> Add Account
                  </button>
                  <p className="settings-note settings-account-note">
                    Edit opens Account Settings for that account. Remove deletes the account and its
                    saved mail cache from this PC. If it is the account in use, Daymail switches to
                    another connected account.
                  </p>
                </div>
              </section>

              <section className="account-section" aria-label="Signatures">
                <div className="account-section-title">
                  <Pencil size={14} />
                  Signatures
                </div>
                <div className="settings-options">
                  <p className="settings-note settings-signature-note">
                    Write a signature for the selected account in Plain text or HTML. Daymail adds
                    it to new messages, replies, forwards, and mailto links. Leave it empty for no
                    signature. You can edit or remove it in a message before you send. Use inline
                    styles and links in HTML. Scripts, forms, and style blocks are removed.
                  </p>
                  {accounts === null ? (
                    <p className="settings-note">Loading accounts…</p>
                  ) : accounts.length === 0 ? (
                    <p className="settings-note">No accounts are connected.</p>
                  ) : (
                    visibleAccounts.map((account) => {
                      const draft = signatureDrafts[account.id] ?? normalizeSignatureDraft(account);
                      const previewHtml =
                        draft.format === 'html'
                          ? sanitizeSignatureHtml(draft.html)
                          : signatureToHtml(draft.text);
                      const disabled = busy || removingId !== null;
                      return (
                        <div className="signature-card" key={account.id}>
                          <div className="signature-format-row">
                            <label htmlFor={`signature-format-${account.id}`}>Signature Format</label>
                            <select
                              id={`signature-format-${account.id}`}
                              className="settings-select signature-format-select"
                              value={draft.format}
                              onChange={(event) =>
                                handleSignatureFormatChange(
                                  account.id,
                                  event.target.value === 'html' ? 'html' : 'text',
                                )
                              }
                              disabled={disabled}
                            >
                              <option value="text">Plain Text</option>
                              <option value="html">HTML</option>
                            </select>
                          </div>
                          {draft.format === 'html' ? (
                            <>
                              <textarea
                                className="settings-signature-input signature-html-input"
                                aria-label={`HTML signature for ${account.email}`}
                                placeholder={'<p>Best regards,<br><strong>Alex Example</strong></p>'}
                                rows={4}
                                maxLength={10000}
                                value={draft.html}
                                onChange={(event) =>
                                  updateSignatureDraft(account.id, { html: event.target.value })
                                }
                                disabled={disabled}
                                spellCheck={false}
                              />
                              {previewHtml ? (
                                <div className="signature-preview-wrap">
                                  <span className="signature-preview-label">Preview</span>
                                  <div
                                    className="signature-preview"
                                    aria-label={`Signature preview for ${account.email}`}
                                    dangerouslySetInnerHTML={{ __html: previewHtml }}
                                  />
                                </div>
                              ) : null}
                            </>
                          ) : (
                            <textarea
                              className="settings-signature-input"
                              aria-label={`Signature for ${account.email}`}
                              placeholder={'Best regards,\nAlex Example'}
                              rows={4}
                              maxLength={2000}
                              value={draft.text}
                              onChange={(event) =>
                                updateSignatureDraft(account.id, { text: event.target.value })
                              }
                              disabled={disabled}
                              spellCheck
                            />
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              <section className="account-section" aria-label="Out of Office">
                <div className="account-section-title">
                  <PlaneTakeoff size={14} />
                  Out of Office
                </div>
                <div className="settings-options">
                  <p className="settings-note settings-signature-note">
                    When out of office is on, Daymail sends one automatic reply to each person
                    who sends you new Inbox mail. Daymail must be running. It does not reply to
                    mailing lists, automated mail, or the account address. Leave the dates empty to
                    use the reply until you turn it off. Choose Plain text or HTML for the
                    message. HTML replies include a plain-text part made from the message.
                  </p>
                  {accounts === null ? (
                    <p className="settings-note">Loading accounts…</p>
                  ) : accounts.length === 0 ? (
                    <p className="settings-note">No accounts are connected.</p>
                  ) : (
                    visibleAccounts.map((account) => {
                      const draft =
                        outOfOfficeDrafts[account.id] ?? normalizeOutOfOffice(account.outOfOffice);
                      const outOfOfficePreviewHtml =
                        draft.format === 'html' ? sanitizeSignatureHtml(draft.messageHtml) : '';
                      const disabled = busy || removingId !== null;
                      return (
                        <div className="signature-card out-of-office-card" key={account.id}>
                          <label className="out-of-office-toggle">
                            <input
                              id={`ooo-enabled-${account.id}`}
                              type="checkbox"
                              checked={draft.enabled}
                              onChange={(event) =>
                                updateOutOfOffice(account.id, { enabled: event.target.checked })
                              }
                              disabled={disabled}
                            />
                            <span>Send Automatic Replies</span>
                          </label>
                          <div className="event-row event-time-row out-of-office-dates">
                            <div className="field-group">
                              <label htmlFor={`ooo-start-${account.id}`}>First Day</label>
                              <input
                                id={`ooo-start-${account.id}`}
                                type="date"
                                value={draft.startDate}
                                onChange={(event) =>
                                  updateOutOfOffice(account.id, { startDate: event.target.value })
                                }
                                disabled={disabled}
                              />
                            </div>
                            <div className="field-group">
                              <label htmlFor={`ooo-end-${account.id}`}>Last Day</label>
                              <input
                                id={`ooo-end-${account.id}`}
                                type="date"
                                min={draft.startDate || undefined}
                                value={draft.endDate}
                                onChange={(event) =>
                                  updateOutOfOffice(account.id, { endDate: event.target.value })
                                }
                                disabled={disabled}
                              />
                            </div>
                          </div>
                          <div className="field-group">
                            <label htmlFor={`ooo-subject-${account.id}`}>Subject</label>
                            <input
                              id={`ooo-subject-${account.id}`}
                              type="text"
                              value={draft.subject}
                              placeholder="Out of office"
                              maxLength={200}
                              onChange={(event) =>
                                updateOutOfOffice(account.id, { subject: event.target.value })
                              }
                              disabled={disabled}
                            />
                          </div>
                          <div className="signature-format-row">
                            <label htmlFor={`ooo-format-${account.id}`}>Message Format</label>
                            <select
                              id={`ooo-format-${account.id}`}
                              className="settings-select signature-format-select"
                              value={draft.format === 'html' ? 'html' : 'text'}
                              onChange={(event) =>
                                handleOutOfOfficeFormatChange(
                                  account.id,
                                  event.target.value === 'html' ? 'html' : 'text',
                                )
                              }
                              disabled={disabled}
                            >
                              <option value="text">Plain Text</option>
                              <option value="html">HTML</option>
                            </select>
                          </div>
                          {draft.format === 'html' ? (
                            <>
                              <div className="field-group">
                                <label htmlFor={`ooo-message-${account.id}`}>
                                  Message (HTML)
                                </label>
                                <textarea
                                  id={`ooo-message-${account.id}`}
                                  className="settings-signature-input"
                                  aria-label={`HTML out-of-office message for ${account.email}`}
                                  placeholder={
                                    '<p>I am out of the office...<br><strong>...</strong></p>'
                                  }
                                  rows={4}
                                  maxLength={10000}
                                  value={draft.messageHtml}
                                  onChange={(event) =>
                                    updateOutOfOffice(account.id, {
                                      messageHtml: event.target.value,
                                    })
                                  }
                                  disabled={disabled}
                                  spellCheck={false}
                                />
                              </div>
                              {outOfOfficePreviewHtml ? (
                                <div className="signature-preview-wrap">
                                  <span className="signature-preview-label">Preview</span>
                                  <div
                                    className="signature-preview"
                                    aria-label={`Out-of-office preview for ${account.email}`}
                                    dangerouslySetInnerHTML={{
                                      __html: outOfOfficePreviewHtml,
                                    }}
                                  />
                                </div>
                              ) : null}
                            </>
                          ) : (
                            <div className="field-group">
                              <label htmlFor={`ooo-message-${account.id}`}>Message</label>
                              <textarea
                                id={`ooo-message-${account.id}`}
                                rows={4}
                                value={draft.message}
                                placeholder="I am out of the office and will reply when I return."
                                maxLength={4000}
                                onChange={(event) =>
                                  updateOutOfOffice(account.id, { message: event.target.value })
                                }
                                disabled={disabled}
                              />
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              <section className="account-section" aria-label="Rules">
                <div className="account-section-title">
                  <Filter size={14} />
                  Rules
                </div>
                <div className="settings-options">
                  <p className="settings-note settings-rule-note">
                    Choose what Daymail does when new mail arrives in Inbox. Each rule checks From,
                    Subject, or To for text, not case-sensitive. Daymail uses the first matching
                    rule in this list and moves the message to the chosen folder. Use Edit to change
                    a rule. Use the arrows to change the rule order. Rules do not move mail that is
                    already in the mailbox.
                  </p>
                  {accounts === null ? (
                    <p className="settings-note">Loading accounts…</p>
                  ) : accounts.length === 0 ? (
                    <p className="settings-note">No accounts are connected.</p>
                  ) : (
                    visibleAccounts.map((account) => {
                      const rules = ruleDrafts[account.id] || normalizeRules(account.rules);
                      const form = ruleForms[account.id] || EMPTY_RULE_FORM;
                      const targetFolders = (account.folders || []).filter(
                        (folder) => folder.id !== 'inbox' && folder.id !== 'starred',
                      );
                      return (
                        <div className="rules-card" key={account.id}>
                          {rules.length === 0 ? (
                            <p className="settings-note">No rules yet for this account.</p>
                          ) : (
                            <div className="settings-rule-list">
                              {rules.map((rule, index) => {
                                const edit =
                                  ruleEdits[account.id]?.ruleId === rule.id
                                    ? ruleEdits[account.id]
                                    : null;
                                if (edit) {
                                  const editTargets = targetFolders.some(
                                    (folder) => folder.id === edit.target,
                                  )
                                    ? targetFolders
                                    : [
                                        ...targetFolders,
                                        ...(edit.target
                                          ? [
                                              {
                                                id: edit.target,
                                                label: ruleTargetLabel(
                                                  edit.target,
                                                  account.folders,
                                                ),
                                              },
                                            ]
                                          : []),
                                      ];
                                  return (
                                    <div
                                      className="settings-rule-row is-editing"
                                      key={rule.id}
                                    >
                                      <span className="settings-rule-number" aria-hidden="true">
                                        {index + 1}
                                      </span>
                                      <div className="settings-rule-edit">
                                        <div className="settings-rule-form-row">
                                          <select
                                            className="settings-select rule-field-select"
                                            aria-label={`Edit rule field for ${account.email}`}
                                            value={edit.field}
                                            onChange={(event) =>
                                              updateEditRule(account.id, {
                                                field: event.target.value as EmailRuleField,
                                              })
                                            }
                                            disabled={busy || removingId !== null}
                                          >
                                            {RULE_FIELD_OPTIONS.map((option) => (
                                              <option key={option.value} value={option.value}>
                                                {option.label}
                                              </option>
                                            ))}
                                          </select>
                                          <span className="settings-rule-word">contains</span>
                                          <input
                                            className="settings-rule-input"
                                            aria-label={`Edit rule text to match for ${account.email}`}
                                            placeholder="Text to Match"
                                            value={edit.contains}
                                            maxLength={200}
                                            onChange={(event) =>
                                              updateEditRule(account.id, {
                                                contains: event.target.value,
                                              })
                                            }
                                            onKeyDown={(event) => {
                                              if (event.key === 'Enter') {
                                                event.preventDefault();
                                                saveEditRule(account.id, account);
                                              }
                                            }}
                                            disabled={busy || removingId !== null}
                                            spellCheck={false}
                                          />
                                        </div>
                                        <div className="settings-rule-form-row">
                                          <span className="settings-rule-word">Move to</span>
                                          <select
                                            className="settings-select rule-target-select"
                                            aria-label={`Edit rule folder for ${account.email}`}
                                            value={edit.target}
                                            onChange={(event) =>
                                              updateEditRule(account.id, {
                                                target: event.target.value,
                                              })
                                            }
                                            disabled={busy || removingId !== null}
                                          >
                                            <option value="">Choose a Folder</option>
                                            {editTargets.map((folder) => (
                                              <option key={folder.id} value={folder.id}>
                                                {folder.label}
                                              </option>
                                            ))}
                                          </select>
                                          <span className="settings-rule-edit-actions">
                                            <button
                                              type="button"
                                              className="btn primary small-btn"
                                              onClick={() => saveEditRule(account.id, account)}
                                              disabled={busy || removingId !== null}
                                              aria-label={`Save rule ${rule.contains}`}
                                            >
                                              Save Rule
                                            </button>
                                            <button
                                              type="button"
                                              className="btn subtle small-btn"
                                              onClick={() => cancelEditRule(account.id)}
                                              disabled={busy || removingId !== null}
                                              aria-label={`Cancel edit rule ${rule.contains}`}
                                            >
                                              Cancel
                                            </button>
                                          </span>
                                        </div>
                                        {ruleEditErrors[account.id] && (
                                          <p
                                            className="form-error settings-rule-error"
                                            role="alert"
                                          >
                                            {ruleEditErrors[account.id]}
                                          </p>
                                        )}
                                      </div>
                                    </div>
                                  );
                                }
                                return (
                                  <div className="settings-rule-row" key={rule.id}>
                                    <span className="settings-rule-number" aria-hidden="true">
                                      {index + 1}
                                    </span>
                                    <span className="settings-rule-text">
                                      <strong>
                                        {RULE_FIELD_OPTIONS.find(
                                          (option) => option.value === rule.field,
                                        )?.label || rule.field}{' '}
                                        contains “{rule.contains}”
                                      </strong>
                                      <small>
                                        Move to {ruleTargetLabel(rule.target, account.folders)}
                                      </small>
                                    </span>
                                    <span className="settings-rule-actions">
                                      <button
                                        type="button"
                                        className="icon-button subtle settings-rule-move"
                                        onClick={() => moveRule(account.id, index, -1)}
                                        disabled={busy || removingId !== null || index === 0}
                                        aria-label={`Move rule ${rule.contains} up`}
                                        title="Move Up"
                                      >
                                        <ArrowUp size={13} />
                                      </button>
                                      <button
                                        type="button"
                                        className="icon-button subtle settings-rule-move"
                                        onClick={() => moveRule(account.id, index, 1)}
                                        disabled={
                                          busy || removingId !== null || index === rules.length - 1
                                        }
                                        aria-label={`Move rule ${rule.contains} down`}
                                        title="Move Down"
                                      >
                                        <ArrowDown size={13} />
                                      </button>
                                      <button
                                        type="button"
                                        className="btn subtle small-btn"
                                        onClick={() => startEditRule(account.id, rule)}
                                        disabled={busy || removingId !== null}
                                        aria-label={`Edit rule ${rule.contains}`}
                                      >
                                        <Pencil size={13} /> Edit
                                      </button>
                                      <button
                                        type="button"
                                        className="btn danger-ghost small-btn"
                                        onClick={() => removeRule(account.id, rule.id)}
                                        disabled={busy || removingId !== null}
                                        aria-label={`Remove rule ${rule.contains}`}
                                      >
                                        <Trash2 size={13} /> Remove
                                      </button>
                                    </span>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                          {targetFolders.length === 0 ? (
                            <p className="settings-note">
                              No target folders are saved yet. Sync this account, then open Settings
                              again.
                            </p>
                          ) : (
                            <div className="settings-rule-form">
                              <div className="settings-rule-form-row">
                                <select
                                  className="settings-select rule-field-select"
                                  aria-label={`Rule field for ${account.email}`}
                                  value={form.field}
                                  onChange={(event) =>
                                    updateRuleForm(account.id, {
                                      field: event.target.value as EmailRuleField,
                                    })
                                  }
                                  disabled={busy || removingId !== null}
                                >
                                  {RULE_FIELD_OPTIONS.map((option) => (
                                    <option key={option.value} value={option.value}>
                                      {option.label}
                                    </option>
                                  ))}
                                </select>
                                <span className="settings-rule-word">contains</span>
                                <input
                                  className="settings-rule-input"
                                  aria-label={`Rule text to match for ${account.email}`}
                                  placeholder="Text to Match"
                                  value={form.contains}
                                  maxLength={200}
                                  onChange={(event) =>
                                    updateRuleForm(account.id, { contains: event.target.value })
                                  }
                                  onKeyDown={(event) => {
                                    if (event.key === 'Enter') {
                                      event.preventDefault();
                                      addRule(account);
                                    }
                                  }}
                                  disabled={busy || removingId !== null}
                                  spellCheck={false}
                                />
                              </div>
                              <div className="settings-rule-form-row">
                                <span className="settings-rule-word">Move to</span>
                                <select
                                  className="settings-select rule-target-select"
                                  aria-label={`Rule folder for ${account.email}`}
                                  value={form.target}
                                  onChange={(event) =>
                                    updateRuleForm(account.id, { target: event.target.value })
                                  }
                                  disabled={busy || removingId !== null}
                                >
                                  <option value="">Choose a Folder</option>
                                  {targetFolders.map((folder) => (
                                    <option key={folder.id} value={folder.id}>
                                      {folder.label}
                                    </option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  className="btn subtle small-btn settings-rule-add"
                                  onClick={() => addRule(account)}
                                  disabled={busy || removingId !== null}
                                >
                                  <Plus size={13} /> Add Rule
                                </button>
                              </div>
                              {ruleErrors[account.id] && (
                                <p className="form-error settings-rule-error" role="alert">
                                  {ruleErrors[account.id]}
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </section>
                </>
              )}

              {tab === 'appearance' && (
                <>
              <section className="account-section" aria-label="Accent colour">
                <div className="account-section-title">
                  <Palette size={14} />
                  Accent Colour
                </div>
                <div className="settings-options">
                  <div className="settings-option settings-accent-option">
                    <span>
                      <strong>Accent Colour</strong>
                      <small>
                        Changes the New Message button, selected items, and background fade.
                      </small>
                    </span>
                    <div className="accent-swatches" role="radiogroup" aria-label="Accent colour">
                      {ACCENT_CHOICES.map((choice) => {
                        const active = settings.accentColor === choice.id;
                        return (
                          <button
                            key={choice.id}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            aria-label={choice.label}
                            title={choice.label}
                            className={cx('accent-swatch', active && 'is-active')}
                            style={{ backgroundColor: choice.color }}
                            onClick={() => selectAccent(choice.id)}
                            disabled={busy}
                          >
                            {active && <Check size={13} strokeWidth={3} />}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <p className="settings-note">
                    Selected accent:{' '}
                    {ACCENT_CHOICES.find((choice) => choice.id === settings.accentColor)?.label ??
                      'Blue'}
                  </p>
                </div>
              </section>

              <section className="account-section" aria-label="Date and time">
                <div className="account-section-title">
                  <Clock size={14} />
                  Date &amp; Time
                </div>
                <div className="settings-options">
                  <div className="settings-option settings-interval-option">
                    <span>
                      <strong>Date Format</strong>
                      <small>
                        Choose the order and style of dates in mail and calendar views. Any date
                        format works with any time format.
                      </small>
                    </span>
                    <select
                      className="settings-select settings-datetime-select"
                      aria-label="Date Format"
                      value={previewDateFormat}
                      onChange={(event) => {
                        if (isDateFormat(event.target.value)) selectDateFormat(event.target.value);
                      }}
                      disabled={busy}
                    >
                      {DATE_FORMAT_CHOICES.map((choice) => (
                        <option key={choice.value} value={choice.value}>
                          {choice.label} — {choice.sample}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="settings-option settings-interval-option">
                    <span>
                      <strong>Time Format</strong>
                      <small>
                        Choose a 12-hour or 24-hour clock for times in mail and calendar views.
                      </small>
                    </span>
                    <select
                      className="settings-select settings-datetime-select"
                      aria-label="Time Format"
                      value={previewTimeFormat}
                      onChange={(event) => {
                        if (isTimeFormat(event.target.value)) selectTimeFormat(event.target.value);
                      }}
                      disabled={busy}
                    >
                      {TIME_FORMAT_CHOICES.map((choice) => (
                        <option key={choice.value} value={choice.value}>
                          {choice.label} — {choice.sample}
                        </option>
                      ))}
                    </select>
                  </div>
                  <p className="settings-note settings-datetime-preview" aria-live="polite">
                    Preview: {dateTimePreview}
                  </p>
                </div>
              </section>
                </>
              )}

              {tab === 'mail' && (
                <>
              <section className="account-section" aria-label="Mail list">
                <div className="account-section-title">
                  <Mail size={14} />
                  Mail List
                </div>
                <div className="settings-options">
                  <label className="settings-option">
                    <input
                      type="checkbox"
                      checked={settings.starredEmails}
                      onChange={() => toggle('starredEmails')}
                      disabled={busy}
                    />
                    <span>
                      <strong>Enable Starred Emails</strong>
                      <small>
                        Show the Starred folder, the Starred filter, and star buttons on emails.
                        Turn this off to hide them. Saved stars stay on the server. This setting is
                        off by default.
                      </small>
                    </span>
                  </label>
                  <div className="settings-option settings-interval-option">
                    <span>
                      <strong>Email List Preview</strong>
                      <small>
                        Choose how many lines of the email body show under each subject in the email
                        list. Choose No Preview to hide body text.
                      </small>
                    </span>
                    <select
                      className="settings-select"
                      aria-label="Email List Preview"
                      value={settings.mailListPreviewLines}
                      onChange={(event) =>
                        selectMailListPreviewLines(Number(event.target.value))
                      }
                      disabled={busy}
                    >
                      {MAIL_LIST_PREVIEW_CHOICES.map((choice) => (
                        <option key={choice.value} value={choice.value}>
                          {choice.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </section>

              <section className="account-section" aria-label="Sidebar">
                <div className="account-section-title">
                  <FolderOpen size={14} />
                  Sidebar
                </div>
                <div className="settings-options">
                  <label className="settings-option">
                    <input
                      type="checkbox"
                      checked={settings.showFolderCounts}
                      onChange={() => toggle('showFolderCounts')}
                      disabled={busy}
                    />
                    <span>
                      <strong>Show Folder Email Counts</strong>
                      <small>
                        Show a pill with the full server total for each folder, including empty
                        folders, other accounts, and mail older than the download range.
                        {settings.starredEmails
                          ? ' Starred is a view, so its pill shows saved starred mail and is marked "saved".'
                          : ''}{' '}
                        When this is off, pills show unread mail, drafts
                        {settings.starredEmails ? ', and starred mail' : ''}.
                      </small>
                    </span>
                  </label>
                </div>
              </section>

              <section className="account-section" aria-label="Buttons">
                <div className="account-section-title">
                  <CheckSquare size={14} />
                  Buttons
                </div>
                <div className="settings-options">
                  <div className="settings-option settings-buttons-option">
                    <div className="settings-buttons-head">
                      <strong>Email View Buttons</strong>
                      <small>
                        Choose which buttons show when you open an email. Hidden buttons do not
                        appear in the message toolbar or reply bar.
                      </small>
                    </div>
                    <div className="button-choice-grid" role="group" aria-label="Email view buttons">
                      {MAIL_VIEW_BUTTON_CHOICES.filter(
                        (choice) => choice.id !== 'star' || settings.starredEmails,
                      ).map((choice) => (
                        <label className="button-choice" key={choice.id}>
                          <input
                            type="checkbox"
                            checked={!settings.hiddenMailButtons.includes(choice.id)}
                            onChange={() => toggleMailButton(choice.id)}
                            disabled={busy}
                          />
                          <span>{choice.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                  <div className="settings-option settings-buttons-option">
                    <div className="settings-buttons-head">
                      <strong>New Message Buttons</strong>
                      <small>
                        Choose which buttons show when you write a new email, reply, forward, or edit
                        a draft. Send and Close always show.
                      </small>
                    </div>
                    <div className="button-choice-grid" role="group" aria-label="New message buttons">
                      {COMPOSE_BUTTON_CHOICES.map((choice) => (
                        <label className="button-choice" key={choice.id}>
                          <input
                            type="checkbox"
                            checked={!settings.hiddenComposeButtons.includes(choice.id)}
                            onChange={() => toggleComposeButton(choice.id)}
                            disabled={busy}
                          />
                          <span>{choice.label}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              </section>

              <section className="account-section" aria-label="Composing">
                <div className="account-section-title">
                  <Pencil size={14} />
                  Composing
                </div>
                <div className="settings-options">
                  <div className="settings-option settings-interval-option">
                    <span>
                      <strong>Maximum Attachment Size</strong>
                      <small>
                        The limit for all files in one message together. Your mail server and the
                        server of the recipient have their own limits, often 20 to 25 MB.
                      </small>
                    </span>
                    <select
                      className="settings-select"
                      aria-label="Maximum Attachment Size"
                      value={settings.maxAttachmentMb}
                      onChange={(event) => selectMaxAttachmentMb(Number(event.target.value))}
                      disabled={busy}
                    >
                      {MAX_ATTACHMENT_MB_CHOICES.map((choice) => (
                        <option key={choice} value={choice}>
                          {`${choice} MB`}
                        </option>
                      ))}
                    </select>
                  </div>
                  <label className="settings-option">
                    <input
                      type="checkbox"
                      checked={settings.replyInNewWindow}
                      onChange={() => toggle('replyInNewWindow')}
                      disabled={busy}
                    />
                    <span>
                      <strong>Reply in a New Window</strong>
                      <small>
                        Reply and Reply All open in a separate Daymail window. Turn this off to write
                        replies in the message panel at the bottom of Daymail.
                      </small>
                    </span>
                  </label>
                </div>
              </section>

              <section className="account-section" aria-label="Spell check">
                <div className="account-section-title">
                  <SpellCheck size={14} />
                  Spell Check
                </div>
                <div className="settings-options">
                  <label className="settings-option">
                    <input
                      type="checkbox"
                      checked={settings.spellCheck}
                      onChange={() => toggle('spellCheck')}
                      disabled={busy}
                    />
                    <span>
                      <strong>Check Spelling While I Type</strong>
                      <small>
                        Right-click an underlined word for suggestions. Your text is checked on this
                        PC. The dictionary is downloaded from Google once for each language.
                      </small>
                    </span>
                  </label>
                  {spellCheckLanguages.available.length > 0 && (
                    <div className="settings-option settings-interval-option">
                      <span>
                        <strong>Spell Check Language</strong>
                        <small>The language you write your messages in.</small>
                      </span>
                      <select
                        className="settings-select"
                        aria-label="Spell Check Language"
                        value={
                          spellCheckLanguages.available.includes(settings.spellCheckLanguage)
                            ? settings.spellCheckLanguage
                            : 'system'
                        }
                        onChange={(event) => selectSpellCheckLanguage(event.target.value)}
                        disabled={busy || !settings.spellCheck}
                      >
                        <option value="system">
                          {`${desktop?.platform === 'win32' ? 'Windows' : 'System'} Language (${
                            spellCheckLanguages.system
                              ? languageNames.of(spellCheckLanguages.system)
                              : 'no dictionary'
                          })`}
                        </option>
                        {spellCheckLanguages.available
                          .map((code) => ({ code, name: languageNames.of(code) || code }))
                          .sort((a, b) => a.name.localeCompare(b.name))
                          .map(({ code, name }) => (
                            <option key={code} value={code}>
                              {name}
                            </option>
                          ))}
                      </select>
                    </div>
                  )}
                </div>
              </section>
                </>
              )}

              {tab === 'sync' && (
                <>
              <section className="account-section" aria-label="New mail">
                <div className="account-section-title">
                  <RefreshCw size={14} />
                  New Mail
                </div>
                <div className="settings-options">
                  <div className="settings-option settings-interval-option">
                    <span>
                      <strong>Check for New Mail</strong>
                      <small>
                        How often Daymail checks each account for new mail and calendar changes.
                        Manual Only turns off the scheduled check.
                      </small>
                    </span>
                    <select
                      className="settings-select"
                      aria-label="Check for New Mail"
                      value={settings.mailCheckInterval}
                      onChange={(event) => selectMailInterval(Number(event.target.value))}
                      disabled={busy}
                    >
                      {MAIL_CHECK_INTERVAL_CHOICES.map((choice) => (
                        <option key={choice.value} value={choice.value}>
                          {choice.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <label className="settings-option">
                    <input
                      type="checkbox"
                      checked={settings.instantMail}
                      onChange={() => toggle('instantMail')}
                      disabled={busy}
                    />
                    <span>
                      <strong>Instant Mail (IMAP Push)</strong>
                      <small>
                        Daymail keeps a live connection so new Inbox mail arrives right away. If
                        the mail server does not support IMAP push, Daymail uses the check interval
                        above.
                      </small>
                    </span>
                  </label>
                  <div className="instant-status" aria-label="Instant Mail status by account">
                    <div className="instant-status-title">Instant Mail Status</div>
                    {instantStatus ? (
                      instantStatus.accounts.length > 0 ? (
                        <div className="instant-status-list">
                          {instantStatus.accounts.map((account) => (
                            <div className="instant-status-row" key={account.accountId}>
                              <span className="instant-status-account">
                                <strong>{account.name}</strong>
                                {account.name !== account.email && <small>{account.email}</small>}
                              </span>
                              <span
                                className={cx('instant-status-badge', `is-${account.status}`)}
                                aria-label={`${account.name}: ${instantMailStatusLabel(account.status)}`}
                              >
                                {instantMailStatusLabel(account.status)}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="settings-note">No accounts are connected.</p>
                      )
                    ) : (
                      <p className="settings-note">Checking status…</p>
                    )}
                  </div>
                </div>
              </section>

              <section className="account-section" aria-label="Download history">
                <div className="account-section-title">
                  <Download size={14} />
                  Download History
                </div>
                <div className="settings-options">
                  <div className="settings-option settings-interval-option">
                    <span>
                      <strong>Download Email From</strong>
                      <small>
                        Choose how far back Daymail downloads mail for each synced folder. Older
                        mail stays on the server. A shorter time also removes older cached mail from
                        this PC. Changing this setting starts a new sync.
                      </small>
                    </span>
                    <select
                      className="settings-select"
                      aria-label="Download Email From"
                      value={settings.mailDownloadRange}
                      onChange={(event) => selectMailDownloadRange(event.target.value)}
                      disabled={busy}
                    >
                      {MAIL_DOWNLOAD_RANGE_CHOICES.map((choice) => (
                        <option key={choice.value} value={choice.value}>
                          {choice.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </section>

              {accountPicker}

              <section className="account-section" aria-label="Mail folders">
                <div className="account-section-title">
                  <FolderOpen size={14} />
                  Mail Folders
                </div>
                <div className="settings-options">
                  <p className="settings-note settings-folder-note">
                    Choose which folder on the selected account's mail server Daymail uses for
                    Inbox, Sent, Drafts, Archive, Spam, and Trash. Automatic lets Daymail find the
                    folder. Each folder can be used for one role.
                  </p>
                  {accounts === null ? (
                    <p className="settings-note">Loading accounts…</p>
                  ) : accounts.length === 0 ? (
                    <p className="settings-note">No accounts are connected.</p>
                  ) : (
                    visibleAccounts.map((account) => {
                      const choices: AccountFolderChoice[] | undefined = folderChoices[account.id];
                      const draft = folderRoleDrafts[account.id] || {};
                      return (
                        <div className="folder-roles-card" key={account.id}>
                          <div className="folder-roles-grid">
                            {MAIL_ROLE_FIELDS.map((field) => {
                              const value = draft[field.role] || '';
                              const staleChoice =
                                value && choices && !choices.some((choice) => choice.path === value);
                              return (
                                <label className="folder-role-field" key={field.role}>
                                  <span>{field.label}</span>
                                  <select
                                    className="settings-select folder-role-select"
                                    aria-label={`${field.label} folder for ${account.email}`}
                                    value={value}
                                    onChange={(event) =>
                                      handleRoleChange(account.id, field.role, event.target.value)
                                    }
                                    disabled={busy}
                                  >
                                    <option value="">Automatic</option>
                                    {staleChoice && <option value={value}>{value} (not on server)</option>}
                                    {(choices || []).map((choice) => (
                                      <option key={choice.path} value={choice.path}>
                                        {choice.label}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              );
                            })}
                          </div>
                          {choices === undefined && (
                            <p className="settings-note">Loading folders…</p>
                          )}
                          {choices && choices.length === 0 && (
                            <p className="settings-note">
                              No server folders are saved yet. Sync this account, then open Settings
                              again.
                            </p>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              <section className="account-section" aria-label="Synchronisation">
                <div className="account-section-title">
                  <RefreshCw size={14} />
                  Synchronisation
                </div>
                <div className="settings-options">
                  <p className="settings-note settings-sync-note">
                    Choose which folders Daymail downloads and keeps up to date for the selected
                    account. Folders you turn off stop syncing and are removed from this PC. Inbox
                    is always synced so new mail and notifications work.
                  </p>
                  {accounts === null ? (
                    <p className="settings-note">Loading accounts…</p>
                  ) : accounts.length === 0 ? (
                    <p className="settings-note">No accounts are connected.</p>
                  ) : (
                    visibleAccounts.map((account) => {
                      const choices: SyncFolderChoice[] | undefined = syncFolderChoices[account.id];
                      const draft = syncFolderDrafts[account.id];
                      const onlyInbox =
                        draft !== null &&
                        draft !== undefined &&
                        draft.every((id) => id === 'inbox');
                      return (
                        <div className="sync-folders-card" key={account.id}>
                          <div className="sync-folders-head">
                            <span className="sync-folders-quick">
                              <button
                                type="button"
                                className="account-link-btn"
                                onClick={() => setSyncDraft(account.id, null)}
                                disabled={
                                  busy ||
                                  removingId !== null ||
                                  !choices ||
                                  choices.length === 0 ||
                                  draft === null ||
                                  draft === undefined
                                }
                              >
                                Select All
                              </button>
                              <button
                                type="button"
                                className="account-link-btn"
                                onClick={() => setSyncDraft(account.id, ['inbox'])}
                                disabled={
                                  busy ||
                                  removingId !== null ||
                                  !choices ||
                                  choices.length === 0 ||
                                  onlyInbox ||
                                  draft === undefined
                                }
                              >
                                Only Inbox
                              </button>
                            </span>
                          </div>
                          {choices === undefined ? (
                            <p className="settings-note">Loading folders…</p>
                          ) : choices.length === 0 ? (
                            <p className="settings-note">
                              No server folders are saved yet. Sync this account, then open Settings
                              again.
                            </p>
                          ) : (
                            <div
                              className="sync-folder-grid"
                              role="group"
                              aria-label={`Folders to sync for ${account.email}`}
                            >
                              {choices.map((choice) => {
                                const checked =
                                  choice.required ||
                                  draft === null ||
                                  draft === undefined ||
                                  draft.includes(choice.id);
                                return (
                                  <label
                                    className={cx(
                                      'sync-folder-option',
                                      checked && 'is-checked',
                                      choice.required && 'is-required',
                                    )}
                                    key={choice.id}
                                    title={
                                      choice.required
                                        ? `${choice.label} is always synced`
                                        : choice.label
                                    }
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() => toggleSyncFolder(account.id, choice.id)}
                                      disabled={busy || removingId !== null || choice.required}
                                    />
                                    <span>{choice.label}</span>
                                  </label>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </section>

              <section className="account-section" aria-label="Background">
                <div className="account-section-title">
                  <Settings size={14} />
                  Background
                </div>
                <div className="settings-options">
                  <label className="settings-option">
                    <input
                      type="checkbox"
                      checked={settings.closeToTray}
                      onChange={() => toggle('closeToTray')}
                      disabled={busy}
                    />
                    <span>
                      <strong>Close Button Hides Daymail to the Notification Area</strong>
                      <small>
                        Daymail keeps checking for new mail in the background. Open it again from the
                        Daymail icon in the taskbar notification area. To quit, right-click that icon
                        and select Quit Daymail.
                      </small>
                    </span>
                  </label>
                  {desktop?.isStoreApp ? (
                    <div className="settings-option settings-default-mail">
                      <span>
                        <strong>Start Daymail When I Sign In to Windows</strong>
                        <small>
                          Windows controls this setting for apps from the Microsoft Store. Turn
                          Daymail on or off in the Windows startup apps list.
                        </small>
                      </span>
                      <button
                        type="button"
                        className="btn subtle small-btn"
                        onClick={() => {
                          desktop.settings.openStartupApps().catch(() => {
                            setError('Daymail could not open Windows Settings.');
                          });
                        }}
                        disabled={busy}
                      >
                        Open Startup Apps
                      </button>
                    </div>
                  ) : (
                    <label className="settings-option">
                      <input
                        type="checkbox"
                        checked={settings.startWithWindows}
                        onChange={() => toggle('startWithWindows')}
                        disabled={busy}
                      />
                      <span>
                        <strong>Start Daymail When I Sign In to Windows</strong>
                        <small>
                          Daymail opens automatically when you sign in to Windows. Turn this off to
                          remove Daymail from Windows startup apps.
                        </small>
                      </span>
                    </label>
                  )}
                </div>
              </section>
                </>
              )}

              {tab === 'system' && (
                <>
              {desktop?.platform === 'win32' && !desktop.isStoreApp && (
                <section className="account-section" aria-label="Desktop Shortcut">
                  <div className="account-section-title">Desktop Shortcut</div>
                  <div className="settings-options">
                    <div className="settings-option settings-default-mail">
                      <span>
                        <strong>Daymail Icon on the Desktop</strong>
                        <small>
                          {shortcutStatus?.exists
                            ? 'A Daymail shortcut is on the Desktop.'
                            : 'Add a Daymail shortcut to the Desktop. The Windows installer adds one automatically.'}
                        </small>
                      </span>
                      <button
                        type="button"
                        className="btn subtle small-btn"
                        onClick={handleCreateDesktopShortcut}
                        disabled={busy || shortcutBusy || !shortcutStatus}
                      >
                        {shortcutBusy
                          ? 'Creating…'
                          : shortcutStatus?.exists
                            ? 'Recreate Shortcut'
                            : 'Create Shortcut'}
                      </button>
                    </div>
                    {shortcutNote && <p className="settings-note">{shortcutNote}</p>}
                  </div>
                </section>
              )}

              <section className="account-section" aria-label="Trash">
                <div className="account-section-title">Trash</div>
                <div className="settings-options">
                  <label className="settings-option">
                    <input
                      type="checkbox"
                      checked={settings.emptyTrashOnExit}
                      onChange={() => toggle('emptyTrashOnExit')}
                      disabled={busy}
                    />
                    <span>
                      <strong>Empty Trash When Daymail Quits</strong>
                      <small>
                        Daymail permanently deletes all messages in Trash for every connected account
                        when you quit. This cannot be undone. If a server cannot be reached, Daymail
                        still quits.
                      </small>
                    </span>
                  </label>
                </div>
              </section>

              <section className="account-section" aria-label="Spam">
                <div className="account-section-title">Spam</div>
                <div className="settings-options">
                  <label className="settings-option">
                    <input
                      type="checkbox"
                      checked={settings.emptySpamOnExit}
                      onChange={() => toggle('emptySpamOnExit')}
                      disabled={busy}
                    />
                    <span>
                      <strong>Empty Spam When Daymail Quits</strong>
                      <small>
                        Daymail permanently deletes all messages in Spam for every connected account
                        when you quit. This cannot be undone and is separate from Empty Trash. If a
                        server cannot be reached, Daymail still quits.
                      </small>
                    </span>
                  </label>
                </div>
              </section>

              {desktop?.platform === 'win32' && (
                <section className="account-section" aria-label="Default mail app">
                  <div className="account-section-title">
                    <Mail size={14} />
                    Windows Mail App
                  </div>
                  <div className="settings-options">
                    <div className="settings-option settings-default-mail">
                      <span>
                        <strong>Use Daymail for mailto Links</strong>
                        <small>
                          Daymail registers as a mail app. Windows lets you choose the default
                          mail app in Settings.
                        </small>
                      </span>
                      <button
                        type="button"
                        className="btn subtle small-btn"
                        onClick={handleSetDefaultMail}
                        disabled={busy || defaultBusy}
                      >
                        {defaultBusy ? 'Opening…' : 'Set Daymail as Default'}
                      </button>
                    </div>
                    {defaultNote && <p className="settings-note">{defaultNote}</p>}
                  </div>
                </section>
              )}
                </>
              )}
            </>
          ) : (
            !error && <p className="account-intro">Loading settings…</p>
          )}

          {error && (
            <div className="form-error account-error" role="alert">
              <CircleAlert size={15} />
              <span>{error}</span>
            </div>
          )}
        </div>

        <footer className="modal-footer account-footer">
          <span />
          <div className="modal-footer-right">
            <button
              type="button"
              className="btn ghost"
              onClick={handleClose}
              disabled={busy || removingId !== null}
            >
              Cancel
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={handleSave}
              disabled={!settings || busy || defaultBusy || removingId !== null}
            >
              {busy ? 'Saving…' : 'Save Settings'}
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
