import { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BookOpen,
  ChevronRight,
  CircleAlert,
  FolderOpen,
  Info,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  Settings,
  Trash2,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import type {
  AccentColor,
  AccountFolderChoice,
  AccountPublic,
  AppSettings,
  ComposeButtonId,
  DateFormat,
  EmailRule,
  EmailRuleField,
  FolderRoleOverrides,
  MailListPreviewLines,
  MailRole,
  MailViewButtonId,
  OutOfOfficeSettings,
  SignatureFormat,
  SyncFolderChoice,
  TimeFormat,
} from '../types';
import { cx, htmlToText, sanitizeSignatureHtml, signatureToHtml, textToHtml } from '../lib/utils';
import { AboutSection } from './settings/AboutSection';
import {
  AppearanceSection,
  GeneralSection,
  ReadingSection,
  SyncSection,
  WritingSection,
} from './settings/AppSections';
import { SettingSection } from './settings/SettingRows';

interface SettingsModalProps {
  initialSection: SettingsSectionId;
  onClose: () => void;
  onAccentChange: (accent: AccentColor) => void;
  onMailListPreviewLinesChange: (lines: MailListPreviewLines) => void;
  onDateFormatChange: (format: DateFormat) => void;
  onTimeFormatChange: (format: TimeFormat) => void;
  onReplyInNewWindowChange: (enabled: boolean) => void;
  onShowFolderCountsChange: (enabled: boolean) => void;
  onStarredEmailsChange: (enabled: boolean) => void;
  onContactCirclesChange: (enabled: boolean) => void;
  onMailDownloadRangeChange: () => void;
  onHiddenMailButtonsChange: (hidden: MailViewButtonId[]) => void;
  onHiddenComposeButtonsChange: (hidden: ComposeButtonId[]) => void;
  onAddAccount: () => void;
  onEditAccount: (account: AccountPublic) => void;
  onAccountRemoved: (accountId: string, result: { revoked: boolean }) => void | Promise<void>;
  onAccountUpdated: (account: AccountPublic) => void;
}

const MAIL_ROLE_FIELDS: { role: MailRole; label: string }[] = [
  { role: 'inbox', label: 'Inbox' },
  { role: 'sent', label: 'Sent' },
  { role: 'drafts', label: 'Drafts' },
  { role: 'archive', label: 'Archive' },
  { role: 'spam', label: 'Spam' },
  { role: 'trash', label: 'Trash' },
];

export type SettingsSectionId =
  | 'general'
  | 'accounts'
  | 'reading'
  | 'writing'
  | 'sync'
  | 'appearance'
  | 'about';

const SECTIONS: { id: SettingsSectionId; label: string; icon: LucideIcon }[] = [
  { id: 'general', label: 'General', icon: Settings },
  { id: 'accounts', label: 'Accounts', icon: Users },
  { id: 'reading', label: 'Reading', icon: BookOpen },
  { id: 'writing', label: 'Writing', icon: Pencil },
  { id: 'sync', label: 'Sync', icon: RefreshCw },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'about', label: 'About', icon: Info },
];

type AccountView = 'signature' | 'outOfOffice' | 'rules' | 'folders';

const ACCOUNT_VIEWS: { id: AccountView; label: string }[] = [
  { id: 'signature', label: 'Signature' },
  { id: 'outOfOffice', label: 'Out of Office' },
  { id: 'rules', label: 'Rules' },
  { id: 'folders', label: 'Folders' },
];

function appSettingsEqual(a: AppSettings, b: AppSettings): boolean {
  // The order in which buttons were hidden does not matter.
  const comparable = (value: AppSettings) =>
    JSON.stringify({
      ...value,
      hiddenMailButtons: [...value.hiddenMailButtons].sort(),
      hiddenComposeButtons: [...value.hiddenComposeButtons].sort(),
    });
  return comparable(a) === comparable(b);
}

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

export function SettingsModal({
  initialSection,
  onClose,
  onAccentChange,
  onMailListPreviewLinesChange,
  onDateFormatChange,
  onTimeFormatChange,
  onReplyInNewWindowChange,
  onShowFolderCountsChange,
  onStarredEmailsChange,
  onContactCirclesChange,
  onMailDownloadRangeChange,
  onHiddenMailButtonsChange,
  onHiddenComposeButtonsChange,
  onAddAccount,
  onEditAccount,
  onAccountRemoved,
  onAccountUpdated,
}: SettingsModalProps) {
  const desktop = typeof window !== 'undefined' ? window.daymail : undefined;
  const [savedSettings, setSavedSettings] = useState<AppSettings | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [section, setSection] = useState<SettingsSectionId>(initialSection);
  const [openAccountId, setOpenAccountId] = useState('');
  const [accountView, setAccountView] = useState<AccountView>('signature');
  // Where to go after the user decides about unsaved changes.
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<AccountPublic[] | null>(null);
  const [activeAccountId, setActiveAccountId] = useState('');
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
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    Promise.all([desktop.account.list(), desktop.account.get().catch(() => null)])
      .then(([list, activeAccount]) => {
        if (!active) return;
        setAccounts(list);
        setActiveAccountId(activeAccount?.id || '');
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
    if (!desktop) return;
    let active = true;
    desktop.settings
      .get()
      .then((value) => {
        if (!active) return;
        setSavedSettings(value);
        setSettings(value);
      })
      .catch(() => {
        if (active) setError('Daymail could not load the settings. Close this window and try again.');
      });
    return () => {
      active = false;
    };
  }, [desktop]);

  const locked = busy || removingId !== null;

  const changeSettings = (patch: Partial<AppSettings>) => {
    if (locked) return;
    setError(null);
    setSettings((previous) => (previous ? { ...previous, ...patch } : previous));
    // These two show in the main window at once.
    if (patch.accentColor) onAccentChange(patch.accentColor);
    if (patch.mailListPreviewLines !== undefined) {
      onMailListPreviewLinesChange(patch.mailListPreviewLines);
    }
  };

  /** A rule that the user is writing and has not added to the list yet. */
  const hasOpenRule = (account: AccountPublic) => {
    if (ruleForms[account.id]?.contains.trim()) return true;
    const edit = ruleEdits[account.id];
    const rule = edit && ruleDrafts[account.id]?.find((item) => item.id === edit.ruleId);
    return Boolean(
      rule &&
        (rule.field !== edit.field ||
          rule.contains !== edit.contains.trim() ||
          rule.target !== edit.target),
    );
  };

  const hasChanges =
    Boolean(settings && savedSettings && !appSettingsEqual(settings, savedSettings)) ||
    (accounts || []).some(
      (item) =>
        hasOpenRule(item) ||
        !outOfOfficeEqual(outOfOfficeDrafts[item.id], item.outOfOffice) ||
        !rulesEqual(ruleDrafts[item.id], item.rules) ||
        !signatureDraftEqual(signatureDrafts[item.id], item) ||
        !syncSelectionsEqual(syncFolderDrafts[item.id], item.syncFolders) ||
        !folderRolesEqual(folderRoleDrafts[item.id], item.folderRoles),
    );

  const discardAndGo = (go: () => void) => {
    if (savedSettings) {
      onAccentChange(savedSettings.accentColor);
      onMailListPreviewLinesChange(savedSettings.mailListPreviewLines);
    }
    go();
  };

  const leave = (go: () => void) => {
    if (locked) return;
    if (hasChanges) setLeaving({ go });
    else discardAndGo(go);
  };

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (leaving) setLeaving(null);
      else leave(onClose);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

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
    if (locked) return;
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
    if (locked) return;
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
    if (locked) return;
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
    if (locked) return;
    setError(null);
    setRuleEdits((previous) =>
      previous[accountId]
        ? { ...previous, [accountId]: { ...previous[accountId], ...patch } }
        : previous,
    );
    clearRuleEditError(accountId);
  };

  const cancelEditRule = (accountId: string) => {
    if (locked) return;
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
    if (locked) return;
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
    if (locked) return;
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
    if (locked) return;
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
    if (locked) return;
    setError(null);
    setSignatureDrafts((previous) => {
      const account = accounts?.find((item) => item.id === accountId);
      const current = previous[accountId] ?? normalizeSignatureDraft(account);
      return { ...previous, [accountId]: { ...current, ...patch } };
    });
  };

  const handleSignatureFormatChange = (accountId: string, format: SignatureFormat) => {
    if (locked) return;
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
    if (locked) return;
    setError(null);
    setOutOfOfficeDrafts((previous) => {
      const current =
        previous[accountId] ??
        normalizeOutOfOffice(accounts?.find((item) => item.id === accountId)?.outOfOffice);
      return { ...previous, [accountId]: { ...current, ...patch } };
    });
  };

  const handleOutOfOfficeFormatChange = (accountId: string, format: SignatureFormat) => {
    if (locked) return;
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
    if (locked) return;
    setError(null);
    setSyncFolderDrafts((previous) => ({ ...previous, [accountId]: selection }));
  };

  const toggleSyncFolder = (accountId: string, folderId: string) => {
    if (locked) return;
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

  const handleRemoveClick = async (account: AccountPublic) => {
    if (!desktop || locked) return;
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
      setOpenAccountId('');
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
      await onAccountRemoved(account.id, { revoked: Boolean(result.revoked) });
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

  const showAccount = (accountId: string, view: AccountView) => {
    setSection('accounts');
    setOpenAccountId(accountId);
    setAccountView(view);
  };

  /** Save all changes. Returns false, with an error on screen, when that is not possible. */
  const saveAll = async (): Promise<boolean> => {
    if (!desktop || !settings || locked) return false;
    setLeaving(null);
    setBusy(true);
    setError(null);
    const openRule = (accounts || []).find(hasOpenRule);
    if (openRule) {
      showAccount(openRule.id, 'rules');
      setError(`Finish the rule for ${openRule.email}: add or save it, or clear its text.`);
      setBusy(false);
      return false;
    }
    const outOfOfficeForSave: Record<string, OutOfOfficeSettings> = {};
    for (const item of accounts || []) {
      const draft = normalizeOutOfOffice(outOfOfficeDrafts[item.id] ?? item.outOfOffice);
      const messageHtml = draft.format === 'html' ? sanitizeSignatureHtml(draft.messageHtml) : '';
      const message = draft.format === 'html' ? htmlToText(messageHtml).trim() : draft.message;
      if (draft.enabled && !message) {
        showAccount(item.id, 'outOfOffice');
        setError(`Write an out-of-office message for ${item.email}.`);
        setBusy(false);
        return false;
      }
      if (draft.startDate && draft.endDate && draft.endDate < draft.startDate) {
        showAccount(item.id, 'outOfOffice');
        setError(`The out-of-office end date for ${item.email} must be on or after the first day.`);
        setBusy(false);
        return false;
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
        onAccountUpdated(saved);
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
        onAccountUpdated(saved);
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
        onAccountUpdated(saved);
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
      onReplyInNewWindowChange(settings.replyInNewWindow);
      onShowFolderCountsChange(settings.showFolderCounts);
      onStarredEmailsChange(settings.starredEmails);
      onContactCirclesChange(settings.contactCircles);
      onHiddenMailButtonsChange([...settings.hiddenMailButtons]);
      onHiddenComposeButtonsChange([...settings.hiddenComposeButtons]);
      onDateFormatChange(settings.dateFormat);
      onTimeFormatChange(settings.timeFormat);
      if (settings.mailDownloadRange !== savedSettings?.mailDownloadRange) {
        onMailDownloadRangeChange();
      }
      return true;
    } catch (saveError) {
      setError(
        saveError instanceof Error ? saveError.message : 'Daymail could not save the settings.',
      );
      setBusy(false);
      return false;
    }
  };

  const renderSignature = (account: AccountPublic) => {
    const draft = signatureDrafts[account.id] ?? normalizeSignatureDraft(account);
    const previewHtml =
      draft.format === 'html'
        ? sanitizeSignatureHtml(draft.html)
        : signatureToHtml(draft.text);
    const disabled = locked;
    return (
      <div className="signature-card">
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
  };

  const renderOutOfOffice = (account: AccountPublic) => {
    const draft =
      outOfOfficeDrafts[account.id] ?? normalizeOutOfOffice(account.outOfOffice);
    const outOfOfficePreviewHtml =
      draft.format === 'html' ? sanitizeSignatureHtml(draft.messageHtml) : '';
    const disabled = locked;
    return (
      <div className="signature-card out-of-office-card">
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
  };

  const renderRules = (account: AccountPublic) => {
    const rules = ruleDrafts[account.id] || normalizeRules(account.rules);
    const form = ruleForms[account.id] || EMPTY_RULE_FORM;
    const targetFolders = (account.folders || []).filter(
      (folder) => folder.id !== 'inbox' && folder.id !== 'starred',
    );
    return (
      <div className="rules-card">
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
                          disabled={locked}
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
                          disabled={locked}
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
                          disabled={locked}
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
                            disabled={locked}
                            aria-label={`Save rule ${rule.contains}`}
                          >
                            Save Rule
                          </button>
                          <button
                            type="button"
                            className="btn subtle small-btn"
                            onClick={() => cancelEditRule(account.id)}
                            disabled={locked}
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
                      disabled={locked || index === 0}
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
                        locked || index === rules.length - 1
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
                      disabled={locked}
                      aria-label={`Edit rule ${rule.contains}`}
                    >
                      <Pencil size={13} /> Edit
                    </button>
                    <button
                      type="button"
                      className="btn danger-ghost small-btn"
                      onClick={() => removeRule(account.id, rule.id)}
                      disabled={locked}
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
                disabled={locked}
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
                disabled={locked}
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
                disabled={locked}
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
                disabled={locked}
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
  };

  const renderFolderRoles = (account: AccountPublic) => {
    const choices: AccountFolderChoice[] | undefined = folderChoices[account.id];
    const draft = folderRoleDrafts[account.id] || {};
    return (
      <div className="folder-roles-card">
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
  };

  const renderSyncFolders = (account: AccountPublic) => {
    const choices: SyncFolderChoice[] | undefined = syncFolderChoices[account.id];
    const draft = syncFolderDrafts[account.id];
    const onlyInbox =
      draft !== null &&
      draft !== undefined &&
      draft.every((id) => id === 'inbox');
    return (
      <div className="sync-folders-card">
        <div className="sync-folders-head">
          <span className="sync-folders-quick">
            <button
              type="button"
              className="account-link-btn"
              onClick={() => setSyncDraft(account.id, null)}
              disabled={
                locked ||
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
                locked ||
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
                    disabled={locked || choice.required}
                  />
                  <span>{choice.label}</span>
                </label>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const openAccount = accounts?.find((item) => item.id === openAccountId) ?? null;
  const sectionLabel = SECTIONS.find((item) => item.id === section)?.label;

  const renderAccountList = () => (
    <div className="settings-options">
      {accounts === null ? (
        <p className="settings-note">Loading accounts…</p>
      ) : accounts.length === 0 ? (
        <p className="settings-note">No email accounts are connected.</p>
      ) : (
        accounts.map((account) => (
          <button
            type="button"
            className="settings-account-row"
            key={account.id}
            onClick={() => setOpenAccountId(account.id)}
            disabled={locked}
          >
            <span className="settings-account-text">
              <strong>{account.name || account.email}</strong>
              <small>
                {account.email}
                {account.id === activeAccountId ? ' · Current account' : ''}
              </small>
            </span>
            <ChevronRight size={16} />
          </button>
        ))
      )}
      <button
        type="button"
        className="btn subtle small-btn settings-add-account"
        onClick={() => leave(onAddAccount)}
        disabled={locked}
      >
        <Plus size={14} /> Add Account
      </button>
    </div>
  );

  const renderAccount = (account: AccountPublic) => (
    <>
      <div className="settings-account-head">
        <span className="settings-account-text">
          <strong>{account.name || account.email}</strong>
          <small>{account.email}</small>
        </span>
        <span className="settings-account-actions">
          <button
            type="button"
            className="btn ghost small-btn"
            onClick={() => leave(() => onEditAccount(account))}
            disabled={locked}
          >
            <Pencil size={13} /> Edit Sign-In &amp; Servers
          </button>
          <button
            type="button"
            className={cx(
              'btn danger-ghost small-btn',
              confirmRemoveId === account.id && 'is-confirming',
            )}
            onClick={() => void handleRemoveClick(account)}
            disabled={locked}
            title="Remove Account and Its Saved Mail from This PC"
          >
            <Trash2 size={13} />
            {removingId === account.id
              ? 'Removing…'
              : confirmRemoveId === account.id
                ? 'Click Again to Remove'
                : 'Remove'}
          </button>
        </span>
      </div>

      <nav className="settings-account-views" aria-label="Account settings">
        {ACCOUNT_VIEWS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={cx(accountView === item.id && 'is-active')}
            aria-current={accountView === item.id ? 'page' : undefined}
            onClick={() => setAccountView(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {accountView === 'signature' && (
        <>
          <p className="settings-note">
            Added to the messages you write with this account. Leave it empty for no signature.
          </p>
          {renderSignature(account)}
        </>
      )}
      {accountView === 'outOfOffice' && (
        <>
          <p className="settings-note">
            Each person who writes to you gets one reply. Daymail must be running. Without dates,
            replies go out until you turn this off.
          </p>
          {renderOutOfOffice(account)}
        </>
      )}
      {accountView === 'rules' && (
        <>
          <p className="settings-note">
            Rules move new Inbox mail to a folder. The first rule that matches is used.
          </p>
          {renderRules(account)}
        </>
      )}
      {accountView === 'folders' && (
        <>
          <SettingSection icon={RefreshCw} title="Folders to Sync">
            <p className="settings-note">
              Folders you turn off are removed from this PC and stay on the server.
            </p>
            {renderSyncFolders(account)}
          </SettingSection>
          <SettingSection icon={FolderOpen} title="Folder Roles">
            <p className="settings-note">
              Change these only when Daymail uses the wrong folder on your mail server.
            </p>
            {renderFolderRoles(account)}
          </SettingSection>
        </>
      )}
    </>
  );

  const renderSection = (current: AppSettings) => {
    const props = { settings: current, onChange: changeSettings, disabled: locked };
    switch (section) {
      case 'general':
        return <GeneralSection {...props} />;
      case 'accounts':
        return openAccount ? renderAccount(openAccount) : renderAccountList();
      case 'reading':
        return <ReadingSection {...props} />;
      case 'writing':
        return <WritingSection {...props} />;
      case 'sync':
        return <SyncSection {...props} />;
      case 'appearance':
        return <AppearanceSection {...props} />;
      case 'about':
        return <AboutSection />;
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) leave(onClose);
      }}
    >
      <div
        className="modal-card settings-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
      >
        <nav className="settings-nav" aria-label="Settings sections">
          <h2 id="settings-modal-title">Settings</h2>
          {SECTIONS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              className={cx(section === id && 'is-active')}
              aria-current={section === id ? 'page' : undefined}
              onClick={() => {
                setSection(id);
                setOpenAccountId('');
                setConfirmRemoveId(null);
                setError(null);
              }}
              disabled={locked}
            >
              <Icon size={16} />
              {label}
            </button>
          ))}
        </nav>

        <header className="settings-head">
          {section === 'accounts' && openAccount ? (
            <button
              type="button"
              className="settings-back"
              onClick={() => {
                setOpenAccountId('');
                setConfirmRemoveId(null);
                setError(null);
              }}
              disabled={locked}
            >
              <ArrowLeft size={16} /> All Accounts
            </button>
          ) : (
            <h3>{sectionLabel}</h3>
          )}
          <button
            type="button"
            className="icon-button subtle"
            onClick={() => leave(onClose)}
            disabled={locked}
            aria-label="Close settings"
          >
            <X size={18} />
          </button>
        </header>

        {/* The key starts each page at the top. */}
        <div className="settings-body" key={`${section} ${openAccountId} ${accountView}`}>
          {settings ? renderSection(settings) : !error && <p className="settings-note">Loading…</p>}
        </div>

        <footer className="settings-footer">
          {error && (
            <div className="form-error settings-error" role="alert">
              <CircleAlert size={15} />
              <span>{error}</span>
            </div>
          )}
          {leaving ? (
            <div className="settings-footer-row">
              <strong role="alert">Save your changes before you leave Settings?</strong>
              <button
                type="button"
                className="btn ghost"
                onClick={() => setLeaving(null)}
                autoFocus
              >
                Keep Editing
              </button>
              <button
                type="button"
                className="btn danger-ghost"
                onClick={() => discardAndGo(leaving.go)}
              >
                Discard
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={async () => {
                  if (await saveAll()) leaving.go();
                }}
              >
                Save
              </button>
            </div>
          ) : (
            <div className="settings-footer-row">
              <span>{hasChanges ? 'You have unsaved changes.' : ''}</span>
              <button
                type="button"
                className="btn ghost"
                onClick={() => leave(onClose)}
                disabled={locked}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={async () => {
                  if (await saveAll()) onClose();
                }}
                disabled={!settings || locked}
              >
                {busy ? 'Saving…' : 'Save Settings'}
              </button>
            </div>
          )}
        </footer>
      </div>
    </div>
  );
}
