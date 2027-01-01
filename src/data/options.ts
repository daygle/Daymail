import type { MailListPreviewLines, MaxAttachmentMb, UndoSendSeconds } from '../types';

export const CALENDAR_COLOR_CHOICES = [
  '#4F7DF3',
  '#F2643D',
  '#1F9D8B',
  '#8B5CF6',
  '#D99A2B',
  '#E2557B',
];

export interface MailListPreviewChoice {
  value: MailListPreviewLines;
  label: string;
}

export const MAIL_LIST_PREVIEW_CHOICES: MailListPreviewChoice[] = [
  { value: 0, label: 'No Preview' },
  { value: 1, label: '1 Line' },
  { value: 2, label: '2 Lines' },
  { value: 3, label: '3 Lines' },
];

export const DEFAULT_MAIL_LIST_PREVIEW_LINES: MailListPreviewLines = 2;

export function isMailListPreviewLines(value: unknown): value is MailListPreviewLines {
  return MAIL_LIST_PREVIEW_CHOICES.some((choice) => choice.value === value);
}

export const UNDO_SEND_CHOICES: { value: UndoSendSeconds; label: string }[] = [
  { value: 0, label: 'Off' },
  { value: 5, label: '5 Seconds' },
  { value: 10, label: '10 Seconds' },
  { value: 20, label: '20 Seconds' },
  { value: 30, label: '30 Seconds' },
];

export const MAX_ATTACHMENT_MB_CHOICES: MaxAttachmentMb[] = [5, 10, 20, 25, 50, 100];

export const DEFAULT_MAX_ATTACHMENT_MB: MaxAttachmentMb = 20;
