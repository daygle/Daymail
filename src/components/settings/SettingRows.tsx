import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

interface SettingSectionProps {
  icon: LucideIcon;
  title: string;
  children: ReactNode;
}

export function SettingSection({ icon: Icon, title, children }: SettingSectionProps) {
  return (
    <section className="account-section" aria-label={title}>
      <div className="account-section-title">
        <Icon size={14} />
        {title}
      </div>
      <div className="settings-options">{children}</div>
    </section>
  );
}

interface SettingToggleProps {
  label: string;
  note: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled: boolean;
}

export function SettingToggle({ label, note, checked, onChange, disabled }: SettingToggleProps) {
  return (
    <label className="settings-option">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        disabled={disabled}
      />
      <span>
        <strong>{label}</strong>
        <small>{note}</small>
      </span>
    </label>
  );
}

interface SettingRowProps {
  label: string;
  note: string;
  children: ReactNode;
}

/** A setting with its control on the right. */
export function SettingRow({ label, note, children }: SettingRowProps) {
  return (
    <div className="settings-option settings-row">
      <span>
        <strong>{label}</strong>
        <small>{note}</small>
      </span>
      {children}
    </div>
  );
}

interface SettingSelectProps<T extends string | number> {
  label: string;
  note: string;
  value: T;
  choices: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled: boolean;
}

export function SettingSelect<T extends string | number>({
  label,
  note,
  value,
  choices,
  onChange,
  disabled,
}: SettingSelectProps<T>) {
  return (
    <SettingRow label={label} note={note}>
      <select
        className="settings-select"
        aria-label={label}
        value={value}
        onChange={(event) => {
          const choice = choices.find((item) => String(item.value) === event.target.value);
          if (choice) onChange(choice.value);
        }}
        disabled={disabled}
      >
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
    </SettingRow>
  );
}
