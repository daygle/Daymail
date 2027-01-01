import type { DateFormat, TimeFormat } from '../types';

export interface DateFormatChoice {
  value: DateFormat;
  label: string;
  pattern: string;
  shortPattern: string;
  monthPattern: string;
  sample: string;
}

export interface TimeFormatChoice {
  value: TimeFormat;
  label: string;
  pattern: string;
  sample: string;
}

export const DATE_FORMAT_CHOICES: DateFormatChoice[] = [
  {
    value: 'mdy-abbr',
    label: 'MMM D, YYYY',
    pattern: 'MMM d, yyyy',
    shortPattern: 'MMM d',
    monthPattern: 'MMM yyyy',
    sample: 'Mar 5, 2026',
  },
  {
    value: 'mdy-full',
    label: 'MMMM D, YYYY',
    pattern: 'MMMM d, yyyy',
    shortPattern: 'MMMM d',
    monthPattern: 'MMMM yyyy',
    sample: 'March 5, 2026',
  },
  {
    value: 'mdy-slash',
    label: 'MM/DD/YYYY',
    pattern: 'MM/dd/yyyy',
    shortPattern: 'MM/dd',
    monthPattern: 'MM/yyyy',
    sample: '03/05/2026',
  },
  {
    value: 'mdy-nopad',
    label: 'M/D/YYYY',
    pattern: 'M/d/yyyy',
    shortPattern: 'M/d',
    monthPattern: 'M/yyyy',
    sample: '3/5/2026',
  },
  {
    value: 'mdy-short',
    label: 'MM/DD/YY',
    pattern: 'MM/dd/yy',
    shortPattern: 'MM/dd',
    monthPattern: 'MM/yyyy',
    sample: '03/05/26',
  },
  {
    value: 'dmy-abbr',
    label: 'D MMM YYYY',
    pattern: 'd MMM yyyy',
    shortPattern: 'd MMM',
    monthPattern: 'MMM yyyy',
    sample: '5 Mar 2026',
  },
  {
    value: 'dmy-full',
    label: 'D MMMM YYYY',
    pattern: 'd MMMM yyyy',
    shortPattern: 'd MMMM',
    monthPattern: 'MMMM yyyy',
    sample: '5 March 2026',
  },
  {
    value: 'dmy-slash',
    label: 'DD/MM/YYYY',
    pattern: 'dd/MM/yyyy',
    shortPattern: 'dd/MM',
    monthPattern: 'MM/yyyy',
    sample: '05/03/2026',
  },
  {
    value: 'dmy-nopad',
    label: 'D/M/YYYY',
    pattern: 'd/M/yyyy',
    shortPattern: 'd/M',
    monthPattern: 'M/yyyy',
    sample: '5/3/2026',
  },
  {
    value: 'dmy-short',
    label: 'DD/MM/YY',
    pattern: 'dd/MM/yy',
    shortPattern: 'dd/MM',
    monthPattern: 'MM/yyyy',
    sample: '05/03/26',
  },
  {
    value: 'ymd-dash',
    label: 'YYYY-MM-DD',
    pattern: 'yyyy-MM-dd',
    shortPattern: 'MM-dd',
    monthPattern: 'yyyy-MM',
    sample: '2026-03-05',
  },
  {
    value: 'ymd-slash',
    label: 'YYYY/MM/DD',
    pattern: 'yyyy/MM/dd',
    shortPattern: 'MM/dd',
    monthPattern: 'yyyy/MM',
    sample: '2026/03/05',
  },
];

export const TIME_FORMAT_CHOICES: TimeFormatChoice[] = [
  {
    value: '12h',
    label: '12-Hour (h:mm AM/PM)',
    pattern: 'h:mm a',
    sample: '9:05 AM',
  },
  {
    value: '12h-pad',
    label: '12-Hour Padded (hh:mm AM/PM)',
    pattern: 'hh:mm a',
    sample: '09:05 AM',
  },
  {
    value: '24h',
    label: '24-Hour (HH:mm)',
    pattern: 'HH:mm',
    sample: '09:05',
  },
  {
    value: '24h-nopad',
    label: '24-Hour Short (H:mm)',
    pattern: 'H:mm',
    sample: '9:05',
  },
];

export const DEFAULT_DATE_FORMAT: DateFormat = 'mdy-abbr';
export const DEFAULT_TIME_FORMAT: TimeFormat = '12h';

export function isDateFormat(value: unknown): value is DateFormat {
  return DATE_FORMAT_CHOICES.some((choice) => choice.value === value);
}

export function isTimeFormat(value: unknown): value is TimeFormat {
  return TIME_FORMAT_CHOICES.some((choice) => choice.value === value);
}

export function getDateFormatChoice(value?: DateFormat | string | null): DateFormatChoice {
  return (
    DATE_FORMAT_CHOICES.find((choice) => choice.value === value) ??
    DATE_FORMAT_CHOICES.find((choice) => choice.value === DEFAULT_DATE_FORMAT)!
  );
}

export function getTimeFormatChoice(value?: TimeFormat | string | null): TimeFormatChoice {
  return (
    TIME_FORMAT_CHOICES.find((choice) => choice.value === value) ??
    TIME_FORMAT_CHOICES.find((choice) => choice.value === DEFAULT_TIME_FORMAT)!
  );
}
