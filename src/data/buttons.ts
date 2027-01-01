import type { ComposeButtonId, MailViewButtonId } from '../types';

export interface ButtonChoice<T extends string> {
  id: T;
  label: string;
}

export const MAIL_VIEW_BUTTON_CHOICES: ButtonChoice<MailViewButtonId>[] = [
  { id: 'reply', label: 'Reply' },
  { id: 'replyAll', label: 'Reply All' },
  { id: 'forward', label: 'Forward' },
  { id: 'archive', label: 'Archive' },
  { id: 'spam', label: 'Mark as Spam' },
  { id: 'restore', label: 'Restore / Not Spam' },
  { id: 'move', label: 'Move' },
  { id: 'read', label: 'Mark Read / Unread' },
  { id: 'star', label: 'Star' },
  { id: 'download', label: 'Download' },
  { id: 'source', label: 'View Source' },
  { id: 'delete', label: 'Delete' },
];

export const COMPOSE_BUTTON_CHOICES: ButtonChoice<ComposeButtonId>[] = [
  { id: 'bold', label: 'Bold' },
  { id: 'italic', label: 'Italic' },
  { id: 'underline', label: 'Underline' },
  { id: 'bulletList', label: 'Bulleted List' },
  { id: 'numberList', label: 'Numbered List' },
  { id: 'link', label: 'Add a Link' },
  { id: 'attach', label: 'Attach' },
  { id: 'saveDraft', label: 'Save Draft' },
];
