import type {
  Attachment,
  ComposeBaseline,
  ComposePayload,
  ComposeState,
  OutgoingMessage,
} from '../types';
import { DEFAULT_MAX_ATTACHMENT_MB } from '../data/options';
import { htmlToText, parseAddressList, readFileAsDataUrl, uid } from './utils';

export function composeBaseline(compose: ComposeState): ComposeBaseline {
  return {
    to: compose.to,
    cc: compose.cc,
    bcc: compose.bcc,
    subject: compose.subject,
    body: compose.body,
    attachmentIds: compose.attachments.map((item) => item.id),
  };
}

export function withComposeBaseline<T extends ComposeState>(compose: T): T {
  return compose.baseline ? compose : { ...compose, baseline: composeBaseline(compose) };
}

/** A message that was not sent after all. It always counts as not saved yet. */
export function withoutComposeBaseline(compose: ComposeState): ComposeState {
  return {
    ...compose,
    minimized: false,
    baseline: { to: '', cc: '', bcc: '', subject: '', body: '', attachmentIds: [] },
  };
}

export function isComposeDirty(compose: ComposeState): boolean {
  const base = compose.baseline;
  if (base) {
    const attachmentsChanged =
      compose.attachments.length !== base.attachmentIds.length ||
      compose.attachments.some((item, index) => item.id !== base.attachmentIds[index]);
    return (
      compose.to.trim() !== base.to.trim() ||
      compose.cc.trim() !== base.cc.trim() ||
      compose.bcc.trim() !== base.bcc.trim() ||
      compose.subject.trim() !== base.subject.trim() ||
      compose.body !== base.body ||
      attachmentsChanged
    );
  }
  const bodyText = htmlToText(compose.body).trim();
  const signatureText = compose.signatureHtml ? htmlToText(compose.signatureHtml).trim() : '';
  const hasBody = Boolean(bodyText && bodyText !== signatureText);
  return Boolean(
    compose.to.trim() ||
      compose.cc.trim() ||
      compose.bcc.trim() ||
      compose.subject.trim() ||
      hasBody ||
      compose.attachments.length > 0,
  );
}

export function composePayload(compose: ComposeState, accountId?: string): ComposePayload {
  return {
    ...(accountId ? { accountId } : {}),
    draftId: compose.draftId,
    to: parseAddressList(compose.to).contacts,
    cc: parseAddressList(compose.cc).contacts,
    bcc: parseAddressList(compose.bcc).contacts,
    subject: compose.subject.trim(),
    html: compose.body,
    attachments: compose.attachments,
  };
}

export function outgoingMessage(
  compose: ComposeState,
  accountId: string,
  label: string,
): OutgoingMessage {
  const { attachments: _files, ...message } = composePayload(compose);
  return { accountId, label, message, compose };
}

/** Check the recipients. Returns a short label for them, or an error to show. */
export function checkRecipients(compose: ComposeState): { label: string; error: string | null } {
  const fields = [compose.to, compose.cc, compose.bcc].map(parseAddressList);
  if (fields.some((field) => field.invalid.length > 0)) {
    return {
      label: '',
      error: 'Check the email addresses. Use commas to separate people.',
    };
  }
  const recipients = fields.flatMap((field) => field.contacts);
  if (recipients.length === 0) {
    return { label: '', error: 'Add at least one recipient before sending.' };
  }
  const first = recipients[0].name || recipients[0].email;
  const others = recipients.length - 1;
  return { label: others > 0 ? `${first} and ${others} more` : first, error: null };
}

/** Read files for a message. Files over the size limit are left out and reported. */
export async function readAttachments(
  files: FileList | File[],
  existing: Attachment[],
): Promise<{ added: Attachment[]; problems: string[] }> {
  // The file input is cleared while this waits, and that empties its list.
  const list = Array.from(files);
  const settings = await window.daymail?.settings.get().catch(() => null);
  const limitMb = settings?.maxAttachmentMb ?? DEFAULT_MAX_ATTACHMENT_MB;
  let totalSize = existing.reduce((sum, item) => sum + item.size, 0);
  const added: Attachment[] = [];
  const problems: string[] = [];
  for (const file of list) {
    if (totalSize + file.size > limitMb * 1024 * 1024) {
      problems.push(
        `${file.name} was not attached. The limit in Settings is ${limitMb} MB in total.`,
      );
      continue;
    }
    try {
      added.push({
        id: uid('att'),
        name: file.name,
        size: file.size,
        mime: file.type || 'application/octet-stream',
        dataUrl: await readFileAsDataUrl(file),
      });
      totalSize += file.size;
    } catch {
      problems.push(`Could not attach ${file.name}.`);
    }
  }
  return { added, problems };
}
