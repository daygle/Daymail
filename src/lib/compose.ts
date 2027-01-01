import type { ComposeBaseline, ComposePayload, ComposeState } from '../types';
import { htmlToText, parseAddressList } from './utils';

export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_TOTAL_ATTACHMENT_BYTES = 2.5 * 1024 * 1024;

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
