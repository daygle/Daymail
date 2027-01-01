import { useEffect, useState } from 'react';
import {
  Check,
  CheckSquare,
  Clock,
  Download,
  LogOut,
  Mail,
  Monitor,
  Palette,
  Pencil,
  Power,
  RefreshCw,
  SpellCheck,
} from 'lucide-react';
import type {
  AppSettings,
  DesktopShortcutStatus,
  InstantMailAccountState,
  InstantMailStatus,
  SpellCheckLanguages,
} from '../../types';
import { ACCENT_CHOICES } from '../../data/accents';
import { COMPOSE_BUTTON_CHOICES, MAIL_VIEW_BUTTON_CHOICES } from '../../data/buttons';
import { DATE_FORMAT_CHOICES, TIME_FORMAT_CHOICES } from '../../data/datetime';
import {
  MAIL_LIST_PREVIEW_CHOICES,
  MAX_ATTACHMENT_MB_CHOICES,
  UNDO_SEND_CHOICES,
} from '../../data/options';
import { MAIL_CHECK_INTERVAL_CHOICES, MAIL_DOWNLOAD_RANGE_CHOICES } from '../../data/sync';
import { cx, errorMessage, formatFullDate } from '../../lib/utils';
import { SettingRow, SettingSection, SettingSelect, SettingToggle } from './SettingRows';

interface AppSectionProps {
  settings: AppSettings;
  onChange: (patch: Partial<AppSettings>) => void;
  disabled: boolean;
}

const desktop = typeof window !== 'undefined' ? window.daymail : undefined;
const isWindows = desktop?.platform === 'win32';

function DefaultMailApp({ disabled }: { disabled: boolean }) {
  const [isDefault, setIsDefault] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  // Check again when the user comes back from Windows Settings.
  useEffect(() => {
    let active = true;
    const refresh = () => {
      desktop?.mailto
        .isDefault()
        .then((value) => {
          if (active) setIsDefault(value);
        })
        .catch(() => undefined);
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
    };
  }, []);

  const handleClick = async () => {
    if (!desktop) return;
    setBusy(true);
    try {
      const result = await desktop.mailto.setDefault();
      setNote(
        result.settingsOpened
          ? 'In Windows Settings, select MAILTO, choose Daymail, then select Set default.'
          : 'Open Windows Settings > Apps > Default apps and choose Daymail for Email.',
      );
    } catch (error) {
      setNote(errorMessage(error, 'Daymail could not register for mailto links.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingRow
      label="Default Mail App"
      note={
        isDefault
          ? 'Daymail is your default mail app. Email links open in Daymail.'
          : note || 'Open email links from web pages and other apps in Daymail.'
      }
    >
      <button
        type="button"
        className="btn subtle small-btn"
        onClick={handleClick}
        disabled={disabled || busy}
      >
        {busy ? 'Opening…' : isDefault ? 'Change in Windows' : 'Set Daymail as Default'}
      </button>
    </SettingRow>
  );
}

function DesktopShortcut({ disabled }: { disabled: boolean }) {
  const [status, setStatus] = useState<DesktopShortcutStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => {
    let active = true;
    desktop?.settings
      .desktopShortcutStatus()
      .then((value) => {
        if (active) setStatus(value);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const handleClick = async () => {
    if (!desktop) return;
    setBusy(true);
    try {
      setStatus(await desktop.settings.createDesktopShortcut());
      setNote('The shortcut is on the Desktop.');
    } catch (error) {
      setNote(errorMessage(error, 'Daymail could not create the desktop shortcut.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingRow
      label="Desktop Shortcut"
      note={
        note ||
        (status?.exists
          ? 'A Daymail shortcut is on the Desktop.'
          : 'Add a Daymail shortcut to the Desktop.')
      }
    >
      <button
        type="button"
        className="btn subtle small-btn"
        onClick={handleClick}
        disabled={disabled || busy || !status}
      >
        {busy ? 'Creating…' : status?.exists ? 'Recreate Shortcut' : 'Create Shortcut'}
      </button>
    </SettingRow>
  );
}

function StoreStartup({ disabled }: { disabled: boolean }) {
  const [failed, setFailed] = useState(false);
  return (
    <SettingRow
      label="Start Daymail When I Sign In to Windows"
      note={
        failed
          ? 'Daymail could not open Windows Settings.'
          : 'Windows controls this for apps from the Microsoft Store.'
      }
    >
      <button
        type="button"
        className="btn subtle small-btn"
        onClick={() => {
          desktop?.settings.openStartupApps().catch(() => setFailed(true));
        }}
        disabled={disabled}
      >
        Open Startup Apps
      </button>
    </SettingRow>
  );
}

export function GeneralSection({ settings, onChange, disabled }: AppSectionProps) {
  return (
    <>
      <SettingSection icon={Power} title="Startup & Background">
        {desktop?.isStoreApp ? (
          <StoreStartup disabled={disabled} />
        ) : (
          <SettingToggle
            label="Start Daymail When I Sign In to Windows"
            note="Daymail opens by itself after you sign in."
            checked={settings.startWithWindows}
            onChange={(startWithWindows) => onChange({ startWithWindows })}
            disabled={disabled}
          />
        )}
        <SettingToggle
          label="Keep Running When I Close the Window"
          note="New mail keeps arriving. Right-click the Daymail icon near the clock to quit."
          checked={settings.closeToTray}
          onChange={(closeToTray) => onChange({ closeToTray })}
          disabled={disabled}
        />
      </SettingSection>

      {isWindows && (
        <SettingSection icon={Monitor} title="Windows">
          <DefaultMailApp disabled={disabled} />
          {!desktop?.isStoreApp && <DesktopShortcut disabled={disabled} />}
        </SettingSection>
      )}
    </>
  );
}

export function ReadingSection({ settings, onChange, disabled }: AppSectionProps) {
  return (
    <>
      <SettingSection icon={Mail} title="Mail List">
        <SettingSelect
          label="Email List Preview"
          note="Lines of message text under each subject."
          value={settings.mailListPreviewLines}
          choices={MAIL_LIST_PREVIEW_CHOICES}
          onChange={(mailListPreviewLines) => onChange({ mailListPreviewLines })}
          disabled={disabled}
        />
        <SettingToggle
          label="Show Contact Circles"
          note="Show a coloured circle with the initials of the sender in the list and in open emails."
          checked={settings.contactCircles}
          onChange={(contactCircles) => onChange({ contactCircles })}
          disabled={disabled}
        />
        <SettingToggle
          label="Enable Starred Emails"
          note="Show star buttons and the Starred folder. Stars you already saved stay on the server."
          checked={settings.starredEmails}
          onChange={(starredEmails) => onChange({ starredEmails })}
          disabled={disabled}
        />
        <SettingToggle
          label="Show Folder Email Counts"
          note="Show the number of all emails in each folder, not only the unread ones."
          checked={settings.showFolderCounts}
          onChange={(showFolderCounts) => onChange({ showFolderCounts })}
          disabled={disabled}
        />
      </SettingSection>

      <SettingSection icon={LogOut} title="When Daymail Quits">
        <SettingToggle
          label="Empty Trash When Daymail Quits"
          note="Deletes everything in Trash, for all accounts. This cannot be undone."
          checked={settings.emptyTrashOnExit}
          onChange={(emptyTrashOnExit) => onChange({ emptyTrashOnExit })}
          disabled={disabled}
        />
        <SettingToggle
          label="Empty Spam When Daymail Quits"
          note="Deletes everything in Spam, for all accounts. This cannot be undone."
          checked={settings.emptySpamOnExit}
          onChange={(emptySpamOnExit) => onChange({ emptySpamOnExit })}
          disabled={disabled}
        />
      </SettingSection>
    </>
  );
}

const languageNames = new Intl.DisplayNames(['en'], { type: 'language' });
const languageName = (code: string) => languageNames.of(code) || code;

function SpellCheckLanguage({ settings, onChange, disabled }: AppSectionProps) {
  const [languages, setLanguages] = useState<SpellCheckLanguages>({ available: [], system: '' });

  useEffect(() => {
    let active = true;
    desktop?.settings
      .spellCheckLanguages()
      .then((value) => {
        if (active) setLanguages(value);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  if (languages.available.length === 0) return null;
  const systemName = languages.system ? languageName(languages.system) : 'no dictionary';
  return (
    <SettingSelect
      label="Spell Check Language"
      note={`Automatic uses your ${isWindows ? 'Windows' : 'system'} language.`}
      value={
        languages.available.includes(settings.spellCheckLanguage)
          ? settings.spellCheckLanguage
          : 'system'
      }
      choices={[
        { value: 'system', label: `Automatic (${systemName})` },
        ...languages.available
          .map((value) => ({ value, label: languageName(value) }))
          .sort((a, b) => a.label.localeCompare(b.label)),
      ]}
      onChange={(spellCheckLanguage) => onChange({ spellCheckLanguage })}
      disabled={disabled || !settings.spellCheck}
    />
  );
}

export function WritingSection(props: AppSectionProps) {
  const { settings, onChange, disabled } = props;
  return (
    <>
      <SettingSection icon={Pencil} title="Messages">
        <SettingToggle
          label="Reply in a New Window"
          note="Write replies in a separate window, not in the panel at the bottom."
          checked={settings.replyInNewWindow}
          onChange={(replyInNewWindow) => onChange({ replyInNewWindow })}
          disabled={disabled}
        />
        <SettingSelect
          label="Undo Send"
          note="How long you can take a message back after you select Send."
          value={settings.undoSendSeconds}
          choices={UNDO_SEND_CHOICES}
          onChange={(undoSendSeconds) => onChange({ undoSendSeconds })}
          disabled={disabled}
        />
        <SettingSelect
          label="Maximum Attachment Size"
          note="For all files in one message. Mail servers have their own limits, often 20 to 25 MB."
          value={settings.maxAttachmentMb}
          choices={MAX_ATTACHMENT_MB_CHOICES.map((value) => ({ value, label: `${value} MB` }))}
          onChange={(maxAttachmentMb) => onChange({ maxAttachmentMb })}
          disabled={disabled}
        />
      </SettingSection>

      <SettingSection icon={SpellCheck} title="Spell Check">
        <SettingToggle
          label="Check Spelling While I Type"
          note="Your text stays on this PC. The dictionary is downloaded from Google."
          checked={settings.spellCheck}
          onChange={(spellCheck) => onChange({ spellCheck })}
          disabled={disabled}
        />
        <SpellCheckLanguage {...props} />
      </SettingSection>
    </>
  );
}

const INSTANT_MAIL_LABELS: Record<InstantMailAccountState, string> = {
  connected: 'Connected',
  connecting: 'Connecting…',
  reconnecting: 'Reconnecting…',
  unsupported: 'Server does not support IMAP push',
  off: 'Off',
};

function InstantMailStatusList() {
  const [status, setStatus] = useState<InstantMailStatus | null>(null);

  useEffect(() => {
    let active = true;
    const refresh = () => {
      desktop?.sync
        .instantStatus()
        .then((value) => {
          if (active) setStatus(value);
        })
        .catch(() => undefined);
    };
    refresh();
    const timer = window.setInterval(refresh, 1500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  return (
    <div className="instant-status" aria-label="Instant Mail status by account">
      <div className="instant-status-title">Instant Mail Status</div>
      {!status ? (
        <p className="settings-note">Checking status…</p>
      ) : status.accounts.length === 0 ? (
        <p className="settings-note">No accounts are connected.</p>
      ) : (
        <div className="instant-status-list">
          {status.accounts.map((account) => (
            <div className="instant-status-row" key={account.accountId}>
              <span className="instant-status-account">
                <strong>{account.name}</strong>
                {account.name !== account.email && <small>{account.email}</small>}
              </span>
              <span className={cx('instant-status-badge', `is-${account.status}`)}>
                {INSTANT_MAIL_LABELS[account.status]}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function SyncSection({ settings, onChange, disabled }: AppSectionProps) {
  return (
    <>
      <SettingSection icon={RefreshCw} title="New Mail">
        <SettingSelect
          label="Check for New Mail"
          note="How often Daymail looks for new mail and calendar changes."
          value={settings.mailCheckInterval}
          choices={MAIL_CHECK_INTERVAL_CHOICES}
          onChange={(mailCheckInterval) => onChange({ mailCheckInterval })}
          disabled={disabled}
        />
        <SettingToggle
          label="Instant Mail (IMAP Push)"
          note="New Inbox mail arrives right away when your mail server supports it."
          checked={settings.instantMail}
          onChange={(instantMail) => onChange({ instantMail })}
          disabled={disabled}
        />
        <InstantMailStatusList />
      </SettingSection>

      <SettingSection icon={Download} title="Download History">
        <SettingSelect
          label="Download Email From"
          note="Older mail stays on the server and is removed from this PC."
          value={settings.mailDownloadRange}
          choices={MAIL_DOWNLOAD_RANGE_CHOICES}
          onChange={(mailDownloadRange) => onChange({ mailDownloadRange })}
          disabled={disabled}
        />
      </SettingSection>
    </>
  );
}

interface ButtonChoicesProps<T extends string> {
  label: string;
  note: string;
  choices: readonly { id: T; label: string }[];
  hidden: T[];
  onChange: (hidden: T[]) => void;
  disabled: boolean;
}

function ButtonChoices<T extends string>({
  label,
  note,
  choices,
  hidden,
  onChange,
  disabled,
}: ButtonChoicesProps<T>) {
  return (
    <div className="settings-option settings-buttons-option">
      <div className="settings-buttons-head">
        <strong>{label}</strong>
        <small>{note}</small>
      </div>
      <div className="button-choice-grid" role="group" aria-label={label}>
        {choices.map(({ id, label: name }) => (
          <label className="button-choice" key={id}>
            <input
              type="checkbox"
              checked={!hidden.includes(id)}
              onChange={() =>
                onChange(hidden.includes(id) ? hidden.filter((item) => item !== id) : [...hidden, id])
              }
              disabled={disabled}
            />
            <span>{name}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

export function AppearanceSection({ settings, onChange, disabled }: AppSectionProps) {
  const preview = formatFullDate(
    new Date().toISOString(),
    settings.dateFormat,
    settings.timeFormat,
  );
  return (
    <>
      <SettingSection icon={Palette} title="Colour">
        <SettingRow label="Accent Colour" note="For buttons and selected items.">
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
                  onClick={() => onChange({ accentColor: choice.id })}
                  disabled={disabled}
                >
                  {active && <Check size={13} strokeWidth={3} />}
                </button>
              );
            })}
          </div>
        </SettingRow>
      </SettingSection>

      <SettingSection icon={Clock} title="Date & Time">
        <SettingSelect
          label="Date Format"
          note="For mail and calendar."
          value={settings.dateFormat}
          choices={DATE_FORMAT_CHOICES.map(({ value, label, sample }) => ({
            value,
            label: `${label} — ${sample}`,
          }))}
          onChange={(dateFormat) => onChange({ dateFormat })}
          disabled={disabled}
        />
        <SettingSelect
          label="Time Format"
          note={`Preview: ${preview}`}
          value={settings.timeFormat}
          choices={TIME_FORMAT_CHOICES.map(({ value, label, sample }) => ({
            value,
            label: `${label} — ${sample}`,
          }))}
          onChange={(timeFormat) => onChange({ timeFormat })}
          disabled={disabled}
        />
      </SettingSection>

      <SettingSection icon={CheckSquare} title="Buttons">
        <ButtonChoices
          label="Email View Buttons"
          note="Shown when you open an email."
          choices={MAIL_VIEW_BUTTON_CHOICES.filter(
            (choice) => choice.id !== 'star' || settings.starredEmails,
          )}
          hidden={settings.hiddenMailButtons}
          onChange={(hiddenMailButtons) => onChange({ hiddenMailButtons })}
          disabled={disabled}
        />
        <ButtonChoices
          label="New Message Buttons"
          note="Shown when you write an email. Send and Close always show."
          choices={COMPOSE_BUTTON_CHOICES}
          hidden={settings.hiddenComposeButtons}
          onChange={(hiddenComposeButtons) => onChange({ hiddenComposeButtons })}
          disabled={disabled}
        />
      </SettingSection>
    </>
  );
}
