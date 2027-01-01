import {
  CalendarDays,
  File,
  FileArchive,
  FileImage,
  FileSpreadsheet,
  FileText,
} from 'lucide-react';
import { attachmentKind, cx } from '../lib/utils';

interface AttachmentGlyphProps {
  name: string;
  mime?: string;
  size?: 'sm' | 'md';
}

export function AttachmentGlyph({ name, mime = '', size = 'md' }: AttachmentGlyphProps) {
  const kind = attachmentKind(name, mime);
  const Icon =
    kind === 'pdf' || kind === 'doc'
      ? FileText
      : kind === 'image'
        ? FileImage
        : kind === 'sheet'
          ? FileSpreadsheet
          : kind === 'archive'
            ? FileArchive
            : kind === 'calendar'
              ? CalendarDays
              : File;

  return (
    <span
      className={cx('attachment-glyph', `kind-${kind}`, size === 'sm' && 'is-sm')}
      aria-hidden="true"
    >
      <Icon size={size === 'sm' ? 14 : 19} strokeWidth={1.9} />
    </span>
  );
}
