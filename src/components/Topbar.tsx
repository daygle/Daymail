import { useEffect, useRef, useState, type RefObject } from 'react';
import {
  ChevronDown,
  Copy,
  Info,
  Minus,
  RefreshCw,
  Search,
  Server,
  Settings,
  Square,
  X,
} from 'lucide-react';
import type { Contact } from '../types';
import { cx } from '../lib/utils';
import { Avatar } from './Avatar';

interface TopbarProps {
  searchQuery: string;
  onSearchChange: (value: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onSync: () => void;
  syncing: boolean;
  account: Contact;
  onOpenAccount: () => void;
  onOpenSettings: () => void;
  onOpenAbout: () => void;
}

export function Topbar({
  searchQuery,
  onSearchChange,
  searchInputRef,
  onSync,
  syncing,
  account,
  onOpenAccount,
  onOpenSettings,
  onOpenAbout,
}: TopbarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const desktop = typeof window !== 'undefined' ? window.daymail : undefined;

  useEffect(() => {
    if (!menuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    desktop.window
      .isMaximized()
      .then((value) => {
        if (active) setMaximized(value);
      })
      .catch(() => undefined);
    const removeListener = desktop.window.onMaximizedChange(setMaximized);
    return () => {
      active = false;
      removeListener();
    };
  }, [desktop]);

  return (
    <header className="topbar">
      <div className="topbar-search">
        <Search size={17} className="search-icon" aria-hidden="true" />
        <input
          ref={searchInputRef}
          type="text"
          value={searchQuery}
          onChange={(event) => onSearchChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              onSearchChange('');
              event.currentTarget.blur();
            }
          }}
          placeholder="Search mail and people…"
          aria-label="Search mail"
          spellCheck={false}
          autoComplete="off"
        />
        {searchQuery ? (
          <button
            type="button"
            className="search-clear"
            onClick={() => {
              onSearchChange('');
              searchInputRef.current?.focus();
            }}
            aria-label="Clear search"
          >
            <X size={14} />
          </button>
        ) : (
          <kbd className="search-kbd">Ctrl K</kbd>
        )}
      </div>

      <div className="topbar-actions">
        <button
          type="button"
          className="icon-button topbar-icon"
          onClick={onSync}
          title="Check for New Mail"
          aria-label="Check for New Mail"
          disabled={syncing}
        >
          <RefreshCw size={17} className={cx(syncing && 'spin')} />
        </button>

        <div className="profile-wrap" ref={menuRef}>
          <button
            type="button"
            className={cx('profile-chip', menuOpen && 'is-open')}
            onClick={() => setMenuOpen((value) => !value)}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            <Avatar name={account.name} email={account.email} size="sm" />
            <span className="profile-chip-text">
              <span className="profile-chip-name">{account.name || account.email}</span>
              <span className="profile-chip-sub">Connected Account</span>
            </span>
            <ChevronDown size={15} className={cx('profile-chevron', menuOpen && 'is-open')} />
          </button>

          {menuOpen && (
            <div className="profile-menu" role="menu">
              <div className="profile-menu-head">
                <Avatar name={account.name} email={account.email} size="md" />
                <div>
                  <strong>{account.name || account.email}</strong>
                  <span>{account.email}</span>
                </div>
              </div>
              <div className="profile-note">
                <Server size={16} />
                <div>
                  <span>Connected to Server</span>
                  <small>Mail and calendar sync with the account on the server.</small>
                </div>
              </div>
              <div className="profile-divider" />
              {desktop && (
                <>
                  <button
                    type="button"
                    className="profile-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenSettings();
                    }}
                  >
                    <Settings size={15} />
                    Settings
                  </button>
                  <button
                    type="button"
                    className="profile-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenAccount();
                    }}
                  >
                    <Settings size={15} />
                    Account Settings
                  </button>
                  <button
                    type="button"
                    className="profile-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenAbout();
                    }}
                  >
                    <Info size={15} />
                    About Daymail
                  </button>
                </>
              )}
              {!desktop && <div className="profile-menu-foot">Daymail web preview</div>}
            </div>
          )}
        </div>

        {desktop && (
          <div className="window-controls" aria-label="Window controls">
            <button
              type="button"
              className="window-btn"
              onClick={() => desktop.window.minimize()}
              aria-label="Minimize window"
              title="Minimize"
            >
              <Minus size={14} />
            </button>
            <button
              type="button"
              className="window-btn"
              onClick={() => desktop.window.toggleMaximize()}
              aria-label={maximized ? 'Restore window' : 'Maximize window'}
              title={maximized ? 'Restore' : 'Maximize'}
            >
              {maximized ? <Copy size={12} /> : <Square size={12} />}
            </button>
            <button
              type="button"
              className="window-btn window-close"
              onClick={() => desktop.window.close()}
              aria-label="Close window"
              title="Close"
            >
              <X size={15} />
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
