import { useEffect, useState } from 'react';
import { Bug, Code, ExternalLink, Heart, Info, ShieldCheck } from 'lucide-react';
import { LogoMark } from '../Logo';
import { SettingSection } from './SettingRows';

const REPOSITORY_URL = 'https://github.com/daygle/Daymail';
const DONATE_URL = 'https://github.com/sponsors/daygle';

const LINKS = [
  {
    icon: Bug,
    label: 'Report a Problem',
    note: 'Send a bug or an idea on GitHub.',
    url: `${REPOSITORY_URL}/issues`,
  },
  {
    icon: ShieldCheck,
    label: 'Privacy Policy',
    note: 'What Daymail connects to and what it saves.',
    url: `${REPOSITORY_URL}/blob/main/PRIVACY.md`,
  },
  {
    icon: Code,
    label: 'Source Code',
    note: 'Daymail is open source under the MIT License.',
    url: REPOSITORY_URL,
  },
];

export function AboutSection() {
  const desktop = window.daymail;
  const [version, setVersion] = useState('');

  useEffect(() => {
    let active = true;
    desktop
      ?.getVersion()
      .then((value) => {
        if (active) setVersion(value);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [desktop]);

  return (
    <>
      <div className="about-head">
        <LogoMark size={60} />
        <div>
          <strong>Daymail</strong>
          <span>
            {version && `Version ${version}`}
            {version && desktop?.isStoreApp && ' · Microsoft Store'}
            {version && ' · © 2026 daygle'}
          </span>
          <p>Mail and calendar in one app, connected directly to your own servers.</p>
        </div>
      </div>

      <section className="account-section about-donate" aria-label="Support Daymail">
        <div className="account-section-title">
          <Heart size={14} />
          Support Daymail
        </div>
        <p>
          Daymail is free, with no advertising and no tracking. If you find it useful, you can make a
          donation to help pay for its development.
        </p>
        <div className="about-donate-row">
          <button
            type="button"
            className="btn primary"
            onClick={() => desktop?.openExternal(DONATE_URL)}
          >
            <Heart size={15} /> Donate
          </button>
          <small>
            Opens GitHub Sponsors in your browser. You can give once or monthly. Donations are
            optional and do not unlock anything.
          </small>
        </div>
      </section>

      <SettingSection icon={Info} title="Help & Information">
        {LINKS.map(({ icon: Icon, label, note, url }) => (
          <button
            key={url}
            type="button"
            className="settings-option about-link"
            onClick={() => desktop?.openExternal(url)}
          >
            <Icon size={16} />
            <span>
              <strong>{label}</strong>
              <small>{note}</small>
            </span>
            <ExternalLink size={14} />
          </button>
        ))}
      </SettingSection>
    </>
  );
}
