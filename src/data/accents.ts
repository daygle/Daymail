import type { AccentColor } from '../types';

export interface AccentChoice {
  id: AccentColor;
  label: string;
  color: string;
}

export const ACCENT_CHOICES: AccentChoice[] = [
  { id: 'ember', label: 'Orange', color: '#F2643D' },
  { id: 'blue', label: 'Blue', color: '#4F7DF3' },
  { id: 'teal', label: 'Teal', color: '#1F9D8B' },
  { id: 'violet', label: 'Violet', color: '#8B5CF6' },
  { id: 'rose', label: 'Rose', color: '#E2557B' },
];

export const DEFAULT_ACCENT: AccentColor = 'blue';

export function isAccentColor(value: unknown): value is AccentColor {
  return ACCENT_CHOICES.some((choice) => choice.id === value);
}

export function applyAccentColor(accent: AccentColor) {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.accent = accent;
}
