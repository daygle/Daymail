import type { MailCheckInterval, MailDownloadRange } from '../types';

export interface MailCheckIntervalChoice {
  value: MailCheckInterval;
  label: string;
}

export const MAIL_CHECK_INTERVAL_CHOICES: MailCheckIntervalChoice[] = [
  { value: 15, label: 'Every 15 Seconds' },
  { value: 30, label: 'Every 30 Seconds' },
  { value: 60, label: 'Every 1 Minute' },
  { value: 300, label: 'Every 5 Minutes' },
  { value: 900, label: 'Every 15 Minutes' },
  { value: 1800, label: 'Every 30 Minutes' },
  { value: 3600, label: 'Every 1 Hour' },
  { value: 0, label: 'Manual Only' },
];

export function isMailCheckInterval(value: unknown): value is MailCheckInterval {
  return MAIL_CHECK_INTERVAL_CHOICES.some((choice) => choice.value === value);
}

export interface MailDownloadRangeChoice {
  value: MailDownloadRange;
  label: string;
}

export const MAIL_DOWNLOAD_RANGE_CHOICES: MailDownloadRangeChoice[] = [
  { value: '1m', label: 'Last 1 Month' },
  { value: '2m', label: 'Last 2 Months' },
  { value: '3m', label: 'Last 3 Months' },
  { value: '6m', label: 'Last 6 Months' },
  { value: 'all', label: 'All Emails' },
];

