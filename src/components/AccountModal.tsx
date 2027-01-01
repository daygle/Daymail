import { useEffect, useState, type FormEvent } from 'react';
import {
  BookUser,
  CalendarDays,
  CheckCircle2,
  CircleAlert,
  Eye,
  EyeOff,
  Inbox,
  MinusCircle,
  Send,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AccountInput,
  AccountPublic,
  AccountTestResult,
  ConnectionCheck,
  OAuthAppsInfo,
  OAuthProvider,
} from '../types';
import { cx } from '../lib/utils';

interface AccountModalProps {
  account: AccountPublic | null;
  required?: boolean;
  onClose: () => void;
  onConnected: (account: AccountPublic) => void;
  onDisconnected: (result?: { disconnected: boolean; revoked: boolean }) => void;
  onAddAccount?: () => void;
}

type BusyState = null | 'test' | 'save' | 'disconnect' | 'oauth' | 'oauth-setup';
type SignInMethod = 'password' | OAuthProvider;
type ServerCredentialKey = 'imap' | 'smtp' | 'caldav' | 'carddav';

interface CredentialFieldState {
  username: string;
  password: string;
  passwordTouched: boolean;
  showPassword: boolean;
  passwordSaved: boolean;
}

function initialCredentialFields(
  account: AccountPublic | null,
): Record<ServerCredentialKey, CredentialFieldState> {
  const make = (
    endpoint: { username?: string; hasPassword?: boolean } | undefined,
  ): CredentialFieldState => ({
    username: endpoint?.username ?? '',
    password: '',
    passwordTouched: false,
    showPassword: false,
    passwordSaved: Boolean(endpoint?.hasPassword),
  });
  return {
    imap: make(account?.imap),
    smtp: make(account?.smtp),
    caldav: make(account?.caldav),
    carddav: make(account?.carddav),
  };
}

const METHODS: { id: SignInMethod; label: string }[] = [
  { id: 'password', label: 'Password' },
  { id: 'google', label: 'Google' },
  { id: 'microsoft', label: 'Microsoft' },
];

const PROVIDER_INFO: Record<
  OAuthProvider,
  {
    label: string;
    emailHint: string;
    servers: string;
    setupUrl: string;
    steps: string[];
    needsSecret: boolean;
  }
> = {
  google: {
    label: 'Google',
    emailHint: 'you@gmail.com',
    servers:
      'imap.gmail.com:993 (SSL/TLS), smtp.gmail.com:465 (SSL/TLS), Google Calendar (CalDAV), and Google Contacts (CardDAV)',
    setupUrl: 'https://console.cloud.google.com/apis/credentials',
    steps: [
      'Open Google Cloud Console, then APIs & Services → Library. Turn on the CalDAV API and the CardDAV API.',
      'Open APIs & Services → OAuth consent screen. Choose External, and add the account email as a test user.',
      'Open Credentials → Create credentials → OAuth client ID. Choose Desktop app.',
      'Copy the client ID and client secret here.',
    ],
    needsSecret: true,
  },
  microsoft: {
    label: 'Microsoft',
    emailHint: 'you@outlook.com',
    servers:
      'outlook.office365.com:993 (SSL/TLS), smtp.office365.com:587 (STARTTLS), and Microsoft Contacts (Microsoft Graph)',
    setupUrl: 'https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
    steps: [
      'Open the Azure portal, then App registrations → New registration.',
      'Choose Accounts in any organizational directory and personal Microsoft accounts.',
      'Add the Mobile and desktop applications platform with redirect URI http://localhost. Copy the Application (client) ID here.',
    ],
    needsSecret: false,
  },
};

function defaultPort(secure: boolean, kind: 'imap' | 'smtp'): number {
  if (kind === 'imap') return secure ? 993 : 143;
  return secure ? 465 : 587;
}

function initialMethod(account: AccountPublic | null): SignInMethod {
  if (account?.auth === 'oauth' && account.provider) return account.provider;
  return 'password';
}

function CheckRow({
  label,
  icon: Icon,
  check,
}: {
  label: string;
  icon: typeof Inbox;
  check: ConnectionCheck;
}) {
  const status = check.skipped ? 'skipped' : check.ok ? 'ok' : 'fail';
  const StatusIcon =
    status === 'ok' ? CheckCircle2 : status === 'skipped' ? MinusCircle : XCircle;
  return (
    <div className={cx('account-check-row', `is-${status}`)}>
      <span className="account-check-service">
        <Icon size={14} />
        {label}
      </span>
      <span className="account-check-result">
        <StatusIcon size={15} />
        <span>{check.ok ? check.detail || 'Works' : check.error || 'Failed'}</span>
      </span>
    </div>
  );
}

export function AccountModal({
  account,
  required = false,
  onClose,
  onConnected,
  onDisconnected,
  onAddAccount,
}: AccountModalProps) {
  const editing = Boolean(account);
  const [method, setMethod] = useState<SignInMethod>(() => initialMethod(account));
  const [name, setName] = useState(account?.name ?? '');
  const [email, setEmail] = useState(account?.email ?? '');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [imapHost, setImapHost] = useState(account?.imap.host ?? '');
  const [imapPort, setImapPort] = useState(String(account?.imap.port ?? 993));
  const [imapSecure, setImapSecure] = useState(account?.imap.secure ?? true);
  const [smtpHost, setSmtpHost] = useState(account?.smtp.host ?? '');
  const [smtpPort, setSmtpPort] = useState(String(account?.smtp.port ?? 465));
  const [smtpSecure, setSmtpSecure] = useState(account?.smtp.secure ?? true);
  const [caldavUrl, setCaldavUrl] = useState(account?.caldav.url ?? '');
  const [carddavUrl, setCarddavUrl] = useState(account?.carddav?.url ?? '');
  const [credentials, setCredentials] = useState<
    Record<ServerCredentialKey, CredentialFieldState>
  >(() => initialCredentialFields(account));
  const [allowSelfSigned, setAllowSelfSigned] = useState(account?.allowSelfSigned ?? false);
  const [busy, setBusy] = useState<BusyState>(null);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<AccountTestResult | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [oauthApps, setOauthApps] = useState<OAuthAppsInfo | null>(null);
  const [oauthClientId, setOauthClientId] = useState('');
  const [oauthClientSecret, setOauthClientSecret] = useState('');
  const [oauthSetupOpen, setOauthSetupOpen] = useState(false);

  const desktop = typeof window !== 'undefined' ? window.daymail : undefined;
  const providerInfo = method === 'password' ? null : PROVIDER_INFO[method];
  const oauthState = method === 'password' ? null : oauthApps ? oauthApps[method] : null;
  const oauthConfigured = Boolean(oauthState?.configured);
  const signedInHere = Boolean(
    account && account.auth === 'oauth' && account.provider === method,
  );
  const passwordAccount = !account || account.auth !== 'oauth';

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy && !required) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [busy, onClose, required]);

  useEffect(() => {
    if (method === 'password' || !desktop) return;
    let active = true;
    desktop.oauth
      .apps()
      .then((info) => {
        if (!active) return;
        setOauthApps(info);
        const saved = info[method];
        if (saved?.clientId) setOauthClientId(saved.clientId);
      })
      .catch(() => {
        if (active) setOauthApps(null);
      });
    return () => {
      active = false;
    };
  }, [method, desktop]);

  const clearStatus = () => {
    setError(null);
    setResults(null);
    setConfirmDisconnect(false);
  };

  const updateServerCredential = (
    service: ServerCredentialKey,
    patch: Partial<CredentialFieldState>,
  ) => {
    setCredentials((previous) => ({
      ...previous,
      [service]: { ...previous[service], ...patch },
    }));
    clearStatus();
  };

  const serverCredentialInput = (service: ServerCredentialKey) => {
    const field = credentials[service];
    return {
      username: field.username.trim(),
      ...(field.passwordTouched ? { password: field.password } : {}),
    };
  };

  const buildConfig = (): AccountInput => ({
    id: account?.id,
    name: name.trim(),
    email: email.trim(),
    password,
    imap: {
      host: imapHost.trim(),
      port: Number.parseInt(imapPort, 10) || 0,
      secure: imapSecure,
      ...serverCredentialInput('imap'),
    },
    smtp: {
      host: smtpHost.trim(),
      port: Number.parseInt(smtpPort, 10) || 0,
      secure: smtpSecure,
      ...serverCredentialInput('smtp'),
    },
    caldav: { url: caldavUrl.trim(), ...serverCredentialInput('caldav') },
    carddav: { url: carddavUrl.trim(), ...serverCredentialInput('carddav') },
    allowSelfSigned,
  });

  const handleMethodChange = (next: SignInMethod) => {
    if (busy || next === method) return;
    setMethod(next);
    clearStatus();
    setOauthClientSecret('');
    setOauthSetupOpen(false);
  };

  const handleImapSecureChange = (next: boolean) => {
    setImapSecure(next);
    if (imapPort === String(defaultPort(!next, 'imap'))) setImapPort(String(defaultPort(next, 'imap')));
    clearStatus();
  };

  const handleSmtpSecureChange = (next: boolean) => {
    setSmtpSecure(next);
    if (smtpPort === String(defaultPort(!next, 'smtp'))) setSmtpPort(String(defaultPort(next, 'smtp')));
    clearStatus();
  };

  const handleTest = async () => {
    if (!desktop || busy) return;
    setBusy('test');
    setError(null);
    setResults(null);
    try {
      const result = await desktop.account.test(buildConfig());
      setResults(result);
    } catch (testError) {
      setError(testError instanceof Error ? testError.message : 'The connection test failed.');
    } finally {
      setBusy(null);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!desktop || busy || method !== 'password') return;
    setBusy('save');
    setError(null);
    try {
      const saved = await desktop.account.save(buildConfig());
      onConnected(saved);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The account could not be saved.');
      setBusy(null);
    }
  };

  const handleSaveOAuthApp = async () => {
    if (!desktop || busy || method === 'password') return;
    setBusy('oauth-setup');
    setError(null);
    try {
      const info = await desktop.oauth.saveApp({
        provider: method,
        clientId: oauthClientId.trim(),
        clientSecret: oauthClientSecret,
      });
      setOauthApps(info);
      setOauthClientSecret('');
      setOauthSetupOpen(false);
    } catch (setupError) {
      setError(
        setupError instanceof Error ? setupError.message : 'The app sign-in details could not be saved.',
      );
    } finally {
      setBusy(null);
    }
  };

  const handleOAuthConnect = async () => {
    if (!desktop || busy || method === 'password') return;
    setBusy('oauth');
    setError(null);
    setResults(null);
    try {
      const saved = await desktop.oauth.connect({
        provider: method,
        accountId: signedInHere ? account?.id : undefined,
      });
      onConnected(saved);
    } catch (connectError) {
      setError(connectError instanceof Error ? connectError.message : 'The sign-in did not complete.');
      setBusy(null);
    }
  };

  const handleOAuthCancel = async () => {
    if (!desktop) return;
    try {
      await desktop.oauth.cancel();
    } catch {
      // The sign-in may already have finished.
    }
  };

  const handleDisconnect = async () => {
    if (!desktop || busy) return;
    if (!confirmDisconnect) {
      setConfirmDisconnect(true);
      return;
    }
    setBusy('disconnect');
    setError(null);
    try {
      const result = await desktop.account.disconnect(account?.id);
      onDisconnected(result);
    } catch (disconnectError) {
      setError(
        disconnectError instanceof Error ? disconnectError.message : 'The account could not be disconnected.',
      );
      setBusy(null);
      setConfirmDisconnect(false);
    }
  };

  const renderServerCredentials = (service: ServerCredentialKey, label: string) => {
    const field = credentials[service];
    return (
      <div className="account-grid two">
        <div className="field-group">
          <label htmlFor={`account-${service}-username`}>{`${label} Username`}</label>
          <input
            id={`account-${service}-username`}
            value={field.username}
            onChange={(event) =>
              updateServerCredential(service, { username: event.target.value })
            }
            placeholder="Use email address (default)"
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div className="field-group">
          <div className="account-field-head">
            <label htmlFor={`account-${service}-password`}>{`${label} Password`}</label>
            {editing && field.passwordSaved && (
              <button
                type="button"
                className="account-link-btn"
                onClick={() =>
                  updateServerCredential(service, {
                    password: '',
                    passwordTouched: true,
                    passwordSaved: false,
                  })
                }
              >
                Use Account Password
              </button>
            )}
          </div>
          <div className="account-password-wrap">
            <input
              id={`account-${service}-password`}
              type={field.showPassword ? 'text' : 'password'}
              value={field.password}
              onChange={(event) =>
                updateServerCredential(service, {
                  password: event.target.value,
                  passwordTouched: true,
                  passwordSaved: false,
                })
              }
              placeholder={
                field.passwordSaved
                  ? 'Saved. Leave empty to keep it.'
                  : 'Use account password (default)'
              }
              autoComplete="new-password"
            />
            <button
              type="button"
              className="account-reveal"
              onClick={() =>
                setCredentials((previous) => ({
                  ...previous,
                  [service]: {
                    ...previous[service],
                    showPassword: !previous[service].showPassword,
                  },
                }))
              }
              aria-label={`${field.showPassword ? 'Hide' : 'Show'} ${label} Password`}
              title={`${field.showPassword ? 'Hide' : 'Show'} ${label} Password`}
            >
              {field.showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </div>
      </div>
    );
  };

  const renderOAuthSetup = () => {
    if (!providerInfo || method === 'password') return null;
    return (
      <div className="account-oauth-setup">
        <div className="account-oauth-setup-head">
          <strong>App Sign-In Setup</strong>
          <button
            type="button"
            className="account-link-btn"
            onClick={() => desktop?.openExternal(providerInfo.setupUrl)}
          >
            Open {providerInfo.label} setup
          </button>
        </div>
        <ol className="account-oauth-steps">
          {providerInfo.steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
        <div className="account-grid two">
          <div className="field-group">
            <label htmlFor="oauth-client-id">Client ID</label>
            <input
              id="oauth-client-id"
              value={oauthClientId}
              onChange={(event) => {
                setOauthClientId(event.target.value);
                setError(null);
              }}
              placeholder={`${providerInfo.label} client ID`}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          {providerInfo.needsSecret && (
            <div className="field-group">
              <label htmlFor="oauth-client-secret">Client Secret</label>
              <input
                id="oauth-client-secret"
                type="password"
                value={oauthClientSecret}
                onChange={(event) => {
                  setOauthClientSecret(event.target.value);
                  setError(null);
                }}
                placeholder={oauthState?.hasSecret ? 'Saved. Leave empty to keep it.' : 'Client Secret'}
                autoComplete="off"
              />
            </div>
          )}
        </div>
        <div className="account-oauth-setup-actions">
          <button
            type="button"
            id="oauth-save-app"
            className="btn ghost"
            onClick={handleSaveOAuthApp}
            disabled={Boolean(busy) || !oauthClientId.trim()}
          >
            {busy === 'oauth-setup' ? 'Saving…' : 'Save App Details'}
          </button>
        </div>
        <span className="account-hint">
          The app details stay on this PC. You only need to add them one time.
        </span>
      </div>
    );
  };

  let securityText =
    "Passwords are encrypted with the system's secure storage where available. Daymail does not send them to any other service.";
  if (method !== 'password') {
    securityText =
      'Sign-in tokens are encrypted with the system’s secure storage where available. Daymail never sees passwords.';
  }

  const hasFooter = editing || !required || method === 'password';

  return (
    <div
      className={cx('modal-backdrop', required && 'is-embedded')}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy && !required) onClose();
      }}
    >
      <form
        className={cx('modal-card account-modal', required && 'is-onboarding')}
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-modal-title"
      >
        <div className="account-modal-accent" />
        <header className="modal-header">
          <div>
            <span className="modal-eyebrow">{editing ? 'Account Settings' : 'New Account'}</span>
            <h2 id="account-modal-title">
              {editing ? 'Mail Account' : 'Connect Mail Server'}
            </h2>
          </div>
          {!required && (
            <button
              type="button"
              className="icon-button subtle"
              onClick={onClose}
              disabled={Boolean(busy)}
              aria-label="Close account settings"
            >
              <X size={18} />
            </button>
          )}
        </header>

        <div className="account-modal-body">
          <p className="account-intro">
            {method === 'password'
              ? 'Daymail connects directly to the mail server with IMAP, SMTP, CalDAV, and CardDAV. Sign-in details stay on this PC and go only to the servers entered here.'
              : `Sign in with the ${providerInfo?.label} account in the web browser. Daymail uses the secure sign-in that ${providerInfo?.label} requires for mail apps.`}
          </p>

          <div className="account-method-tabs" role="tablist" aria-label="Sign-in method">
            {METHODS.map((item) => (
              <button
                key={item.id}
                id={`account-method-${item.id}`}
                type="button"
                role="tab"
                aria-selected={method === item.id}
                className={cx('account-method-tab', method === item.id && 'is-active')}
                onClick={() => handleMethodChange(item.id)}
                disabled={Boolean(busy)}
              >
                {item.label}
              </button>
            ))}
          </div>

          {method === 'password' ? (
            <>
              <section className="account-section" aria-label="Account Details">
                <div className="account-section-title">Account Details</div>
                <div className="account-grid two">
                  <div className="field-group">
                    <label htmlFor="account-name">Display Name</label>
                    <input
                      id="account-name"
                      value={name}
                      onChange={(event) => {
                        setName(event.target.value);
                        clearStatus();
                      }}
                      placeholder="Full Name"
                      autoComplete="name"
                      maxLength={60}
                    />
                  </div>
                  <div className="field-group">
                    <label htmlFor="account-email">Email Address</label>
                    <input
                      id="account-email"
                      type="email"
                      value={email}
                      onChange={(event) => {
                        setEmail(event.target.value);
                        clearStatus();
                      }}
                      placeholder="you@example.com"
                      autoComplete="username"
                      spellCheck={false}
                      required
                    />
                  </div>
                </div>
                <div className="field-group">
                  <label htmlFor="account-password">Password</label>
                  <div className="account-password-wrap">
                    <input
                      id="account-password"
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(event) => {
                        setPassword(event.target.value);
                        clearStatus();
                      }}
                      placeholder={
                        editing && passwordAccount
                          ? 'Leave empty to keep the saved password'
                          : 'Password or app password'
                      }
                      autoComplete="current-password"
                      required={!editing || !passwordAccount}
                    />
                    <button
                      type="button"
                      className="account-reveal"
                      onClick={() => setShowPassword((value) => !value)}
                      aria-label={showPassword ? 'Hide Password' : 'Show Password'}
                      title={showPassword ? 'Hide Password' : 'Show Password'}
                    >
                      {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                  <span className="account-hint">
                    Daymail uses this email address and password for all servers by default. You can
                    set a different username or password for IMAP, SMTP, CalDAV, or CardDAV below.
                    Some providers need an app password. For Gmail and Outlook, use the Google or
                    Microsoft tab instead.
                  </span>
                </div>
              </section>

              <section className="account-section" aria-label="Incoming Mail">
                <div className="account-section-title">
                  <Inbox size={14} />
                  Incoming Mail (IMAP)
                </div>
                <div className="account-grid server">
                  <div className="field-group">
                    <label htmlFor="account-imap-host">IMAP Server</label>
                    <input
                      id="account-imap-host"
                      value={imapHost}
                      onChange={(event) => {
                        setImapHost(event.target.value);
                        clearStatus();
                      }}
                      placeholder="imap.example.com"
                      autoComplete="off"
                      spellCheck={false}
                      required
                    />
                  </div>
                  <div className="field-group">
                    <label htmlFor="account-imap-port">Port</label>
                    <input
                      id="account-imap-port"
                      type="number"
                      min={1}
                      max={65535}
                      value={imapPort}
                      onChange={(event) => {
                        setImapPort(event.target.value);
                        clearStatus();
                      }}
                      required
                    />
                  </div>
                  <div className="field-group">
                    <label htmlFor="account-imap-security">Security</label>
                    <select
                      id="account-imap-security"
                      value={imapSecure ? 'tls' : 'starttls'}
                      onChange={(event) => handleImapSecureChange(event.target.value === 'tls')}
                    >
                      <option value="tls">SSL/TLS</option>
                      <option value="starttls">STARTTLS</option>
                    </select>
                  </div>
                </div>
                {renderServerCredentials('imap', 'IMAP')}
              </section>

              <section className="account-section" aria-label="Outgoing Mail">
                <div className="account-section-title">
                  <Send size={14} />
                  Outgoing Mail (SMTP)
                </div>
                <div className="account-grid server">
                  <div className="field-group">
                    <label htmlFor="account-smtp-host">SMTP Server</label>
                    <input
                      id="account-smtp-host"
                      value={smtpHost}
                      onChange={(event) => {
                        setSmtpHost(event.target.value);
                        clearStatus();
                      }}
                      placeholder="smtp.example.com"
                      autoComplete="off"
                      spellCheck={false}
                      required
                    />
                  </div>
                  <div className="field-group">
                    <label htmlFor="account-smtp-port">Port</label>
                    <input
                      id="account-smtp-port"
                      type="number"
                      min={1}
                      max={65535}
                      value={smtpPort}
                      onChange={(event) => {
                        setSmtpPort(event.target.value);
                        clearStatus();
                      }}
                      required
                    />
                  </div>
                  <div className="field-group">
                    <label htmlFor="account-smtp-security">Security</label>
                    <select
                      id="account-smtp-security"
                      value={smtpSecure ? 'tls' : 'starttls'}
                      onChange={(event) => handleSmtpSecureChange(event.target.value === 'tls')}
                    >
                      <option value="tls">SSL/TLS</option>
                      <option value="starttls">STARTTLS</option>
                    </select>
                  </div>
                </div>
                {renderServerCredentials('smtp', 'SMTP')}
              </section>

              <section className="account-section" aria-label="Calendar">
                <div className="account-section-title">
                  <CalendarDays size={14} />
                  Calendar (CalDAV)
                </div>
                <div className="field-group">
                  <label htmlFor="account-caldav">CalDAV Address</label>
                  <input
                    id="account-caldav"
                    type="url"
                    value={caldavUrl}
                    onChange={(event) => {
                      setCaldavUrl(event.target.value);
                      clearStatus();
                    }}
                    placeholder="https://calendar.example.com/ (optional)"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <span className="account-hint">
                    Enter the calendar folder address from the mail server, for example
                    https://mail.example.com/dav/ or https://calendar.example.com/. Leave it
                    empty to use mail only. You can add it later in Account Settings.
                  </span>
                </div>
                {renderServerCredentials('caldav', 'CalDAV')}
              </section>

              <section className="account-section" aria-label="Address Book">
                <div className="account-section-title">
                  <BookUser size={14} />
                  Address Book (CardDAV)
                </div>
                <div className="field-group">
                  <label htmlFor="account-carddav">CardDAV Address</label>
                  <input
                    id="account-carddav"
                    type="url"
                    value={carddavUrl}
                    onChange={(event) => {
                      setCarddavUrl(event.target.value);
                      clearStatus();
                    }}
                    placeholder="https://contacts.example.com/ (optional)"
                    autoComplete="off"
                    spellCheck={false}
                  />
                  <span className="account-hint">
                    Enter the address book folder address from the mail server, for example
                    https://mail.example.com/dav/ or https://contacts.example.com/. Leave it empty
                    to skip the address book. You can add it later in Account Settings.
                  </span>
                </div>
                {renderServerCredentials('carddav', 'CardDAV')}
              </section>

              <label className="account-selfsigned">
                <input
                  type="checkbox"
                  checked={allowSelfSigned}
                  onChange={(event) => {
                    setAllowSelfSigned(event.target.checked);
                    clearStatus();
                  }}
                />
                <span>
                  <strong>Allow Self-Signed Certificates</strong>
                  <small>Turn this on only when you run the server yourself.</small>
                </span>
              </label>
            </>
          ) : (
            providerInfo && (
              <section className="account-section account-oauth" aria-label={`${providerInfo.label} sign-in`}>
                <div className="account-section-title">
                  <ShieldCheck size={14} />
                  {providerInfo.label} Sign-In
                </div>
                {signedInHere ? (
                  <>
                    <div className="account-oauth-state" id="oauth-signed-in">
                      <CheckCircle2 size={16} />
                      <div>
                        <strong>Signed in as {account?.email}</strong>
                        <small>Mail Server: {providerInfo.servers}</small>
                      </div>
                    </div>
                    <p className="account-hint">
                      Select “Sign In Again with {providerInfo.label}” only if mail, calendar, or
                      contacts stops working, or the password changed. Daymail opens the{' '}
                      {providerInfo.label} page in the web browser.
                    </p>
                    {method === 'google' && account && !account.caldav.url && (
                      <p className="account-hint account-oauth-note">
                        Google Calendar is not set up for this account yet. Select “Sign In Again
                        with Google” to add it.
                      </p>
                    )}
                  </>
                ) : (
                  <>
                    <p className="account-oauth-lead">
                      Sign in with the {providerInfo.label} account ({providerInfo.emailHint}) in
                      the web browser. Daymail will connect to {providerInfo.servers}.
                    </p>
                    {method === 'google' ? (
                      <p className="account-hint">
                        Use this tab for Gmail. Daymail also connects to Google Calendar and Google
                        Contacts through CalDAV. Turn on the CalDAV API and the CardDAV API in
                        the Google Cloud project before signing in.
                      </p>
                    ) : (
                      <p className="account-hint">
                        Use this tab for Outlook.com, Hotmail, or Microsoft 365 mailboxes.
                        Daymail also connects to Microsoft Contacts for recipient suggestions.
                        Calendar is not included with Microsoft sign-in; use a password account
                        with a CalDAV address for calendar.
                      </p>
                    )}
                  </>
                )}

                {!signedInHere && (!oauthConfigured || oauthSetupOpen) && renderOAuthSetup()}

                {oauthConfigured && (
                  <div className="account-oauth-actions">
                    <button
                      type="button"
                      id="oauth-connect"
                      className="btn primary account-oauth-btn"
                      onClick={handleOAuthConnect}
                      disabled={Boolean(busy)}
                    >
                      {busy === 'oauth'
                        ? `Waiting for ${providerInfo.label} sign-in…`
                        : signedInHere
                          ? `Sign In Again with ${providerInfo.label}`
                          : `Sign In with ${providerInfo.label}`}
                    </button>
                    {busy === 'oauth' && (
                      <button type="button" className="btn ghost" onClick={handleOAuthCancel}>
                        Cancel Sign-In
                      </button>
                    )}
                  </div>
                )}

                {busy === 'oauth' && (
                  <span className="account-hint">
                    Finish the sign-in in the web browser. This window updates when you return.
                  </span>
                )}

                {oauthConfigured && !signedInHere && (
                  <button
                    type="button"
                    className="account-link-btn"
                    onClick={() => setOauthSetupOpen((value) => !value)}
                  >
                    {oauthSetupOpen
                      ? 'Hide App Sign-In Setup'
                      : 'Use Different App Sign-In Details'}
                  </button>
                )}
              </section>
            )
          )}

          {method !== 'password' && providerInfo && (
            <section className="account-section" aria-label="Address Book">
              <div className="account-section-title">
                <BookUser size={14} />
                Address Book
              </div>
              <div className="field-group">
                {account?.carddav?.url ? (
                  <p className="account-hint">
                    {method === 'google' ? 'Google Contacts' : 'Microsoft Contacts'} is connected
                    through the {providerInfo.label} sign-in. Daymail syncs contacts for
                    recipient suggestions in new messages.
                  </p>
                ) : signedInHere ? (
                  <p className="account-hint account-oauth-note">
                    {method === 'google' ? 'Google Contacts' : 'Microsoft Contacts'} is not set up
                    for this account yet. Select “Sign In Again with {providerInfo.label}” to add
                    it.
                  </p>
                ) : (
                  <p className="account-hint">
                    After you sign in, Daymail connects to{' '}
                    {method === 'google' ? 'Google Contacts' : 'Microsoft Contacts'} for recipient
                    suggestions in new messages.
                  </p>
                )}
              </div>
            </section>
          )}

          {method === 'password' && results && (
            <div className="account-results" aria-label="Connection test results">
              <CheckRow label="IMAP" icon={Inbox} check={results.imap} />
              <CheckRow label="SMTP" icon={Send} check={results.smtp} />
              <CheckRow label="CalDAV" icon={CalendarDays} check={results.caldav} />
              <CheckRow label="CardDAV" icon={BookUser} check={results.carddav} />
            </div>
          )}

          {error && (
            <div className="form-error account-error" role="alert" id="account-error">
              <CircleAlert size={15} />
              <span>{error}</span>
            </div>
          )}

          <div className="account-security-note">
            <ShieldCheck size={15} />
            <span>{securityText}</span>
          </div>
        </div>

        {hasFooter && (
          <footer className="modal-footer account-footer">
            {editing ? (
              <div className="account-footer-left">
                <button
                  type="button"
                  className={cx('btn danger-ghost', confirmDisconnect && 'is-confirming')}
                  onClick={handleDisconnect}
                  disabled={Boolean(busy)}
                >
                  {busy === 'disconnect'
                    ? 'Disconnecting…'
                    : confirmDisconnect
                      ? 'Click Again to Disconnect'
                      : 'Disconnect Account'}
                </button>
                {onAddAccount && (
                  <button
                    type="button"
                    className="btn ghost"
                    onClick={onAddAccount}
                    disabled={Boolean(busy)}
                  >
                    Add Another Account
                  </button>
                )}
              </div>
            ) : (
              <span />
            )}
            <div className="modal-footer-right">
              {!required && (
                <button type="button" className="btn ghost" onClick={onClose} disabled={Boolean(busy)}>
                  Cancel
                </button>
              )}
              {method === 'password' && (
                <>
                  <button
                    type="button"
                    className="btn ghost account-test-btn"
                    onClick={handleTest}
                    disabled={Boolean(busy)}
                  >
                    {busy === 'test' ? 'Testing…' : 'Test Connection'}
                  </button>
                  <button type="submit" className="btn primary" disabled={Boolean(busy)}>
                    {busy === 'save' ? 'Connecting…' : editing ? 'Save Changes' : 'Connect Account'}
                  </button>
                </>
              )}
            </div>
          </footer>
        )}
      </form>
    </div>
  );
}

