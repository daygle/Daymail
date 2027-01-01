import { CalendarDays, Inbox, ShieldCheck } from 'lucide-react';
import type { AccountPublic } from '../types';
import { AccountModal } from './AccountModal';
import { LogoMark } from './Logo';

export function DesktopRequired() {
  return (
    <div className="welcome-screen is-message">
      <div className="welcome-message-card">
        <div className="welcome-brand">
          <LogoMark size={40} />
          <span className="brand-word">Daymail</span>
        </div>
        <h1>Open the Daymail Desktop App</h1>
        <p>
          Daymail connects to mail and calendar servers from the Windows desktop app. This
          browser page cannot reach those servers.
        </p>
        <p className="welcome-small">
          Open the Daymail desktop app and add an account to continue.
        </p>
      </div>
    </div>
  );
}

export function AppLoading() {
  return (
    <div className="welcome-screen is-message">
      <div className="welcome-message-card">
        <div className="welcome-brand">
          <LogoMark size={40} />
          <span className="brand-word">Daymail</span>
        </div>
        <p>Loading account…</p>
      </div>
    </div>
  );
}

export function OnboardingScreen({
  onConnected,
}: {
  onConnected: (account: AccountPublic) => void;
}) {
  return (
    <div className="welcome-screen">
      <aside className="welcome-pitch">
        <div className="welcome-brand">
          <LogoMark size={42} />
          <span className="brand-word">Daymail</span>
        </div>
        <div className="welcome-pitch-copy">
          <span className="welcome-eyebrow">Mail Server Setup</span>
          <h1>Mail and Calendar, in One Calm Place.</h1>
          <p>
            Daymail connects directly to IMAP, SMTP, and CalDAV servers. Mail stays on the server,
            and the password stays on this PC.
          </p>
        </div>
        <ul className="welcome-points">
          <li>
            <span className="welcome-point-icon">
              <Inbox size={17} />
            </span>
            <div>
              <strong>Mail over IMAP and SMTP</strong>
              <small>Read, send, sort, and search mail.</small>
            </div>
          </li>
          <li>
            <span className="welcome-point-icon">
              <CalendarDays size={17} />
            </span>
            <div>
              <strong>Calendar over CalDAV</strong>
              <small>Sync calendars, or add the address later.</small>
            </div>
          </li>
          <li>
            <span className="welcome-point-icon">
              <ShieldCheck size={17} />
            </span>
            <div>
              <strong>Account and Servers</strong>
              <small>Account details go only to the servers entered here.</small>
            </div>
          </li>
        </ul>
        <span className="welcome-foot">Daymail 1.0 · Windows desktop</span>
      </aside>

      <main className="welcome-form">
        <AccountModal
          account={null}
          required
          onClose={() => undefined}
          onConnected={onConnected}
          onDisconnected={() => undefined}
        />
      </main>
    </div>
  );
}
