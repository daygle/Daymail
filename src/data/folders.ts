import {
  Archive,
  FileText,
  Folder,
  Inbox,
  Send,
  ShieldAlert,
  Star,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import type { FolderId } from '../types';

export const FOLDER_LABELS: Record<string, string> = {
  inbox: 'Inbox',
  starred: 'Starred',
  sent: 'Sent',
  drafts: 'Drafts',
  archive: 'Archive',
  spam: 'Spam',
  trash: 'Trash',
};

export const FOLDER_ICONS: Record<string, LucideIcon> = {
  inbox: Inbox,
  starred: Star,
  sent: Send,
  drafts: FileText,
  archive: Archive,
  spam: ShieldAlert,
  trash: Trash2,
};

export function folderIcon(id: FolderId): LucideIcon {
  return FOLDER_ICONS[id] ?? Folder;
}

export function folderLabel(
  id: FolderId,
  labels?: Record<string, string>,
): string {
  return labels?.[id] ?? FOLDER_LABELS[id] ?? String(id).replace(/^box:/, '').split('/').pop() ?? id;
}
