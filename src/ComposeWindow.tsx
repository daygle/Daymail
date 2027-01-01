import { useEffect, useRef, useState } from 'react';
import type { Attachment, ComposeButtonId, ComposeState, Contact } from './types';
import { DEFAULT_ACCENT, applyAccentColor, isAccentColor } from './data/accents';
import { ComposePanel } from './components/ComposePanel';
import {
  composePayload,
  isComposeDirty,
  MAX_FILE_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
} from './lib/compose';
import { parseAddressList, readFileAsDataUrl, uid } from './lib/utils';

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

export function ComposeWindow() {
  const desktop = typeof window !== 'undefined' ? window.daymail : undefined;
  const [compose, setCompose] = useState<ComposeState | null>(null);
  const [accountId, setAccountId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'send' | 'draft' | null>(null);
  const [hiddenButtons, setHiddenButtons] = useState<ComposeButtonId[]>([]);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const closeRequestRef = useRef<() => void>(() => undefined);
  const actionRef = useRef(false);

  useEffect(() => {
    if (!desktop?.compose) {
      setLoadError('This reply window is not available.');
      return;
    }
    let active = true;
    (async () => {
      try {
        const state = await desktop.compose.getState();
        if (!active) return;
        if (!state || !state.compose) {
          setLoadError('Daymail could not load this reply.');
          return;
        }
        const [settings, cachedContacts] = await Promise.all([
          desktop.settings.get().catch(() => null),
          desktop.contacts && typeof desktop.contacts.cached === 'function'
            ? desktop.contacts.cached(state.accountId || undefined).catch(() => [])
            : Promise.resolve([]),
        ]);
        if (!active) return;
        setCompose(state.compose);
        setAccountId(state.accountId || '');
        setContacts(Array.isArray(cachedContacts) ? cachedContacts : []);
        const accent =
          settings && isAccentColor(settings.accentColor) ? settings.accentColor : DEFAULT_ACCENT;
        applyAccentColor(accent);
        setHiddenButtons(
          settings && Array.isArray(settings.hiddenComposeButtons)
            ? settings.hiddenComposeButtons
            : [],
        );
        document.title =
          state.compose.mode === 'replyAll' ? 'Reply All — Daymail' : 'Reply — Daymail';
      } catch (loadFailure) {
        if (active) {
          setLoadError(errorMessage(loadFailure, 'Daymail could not load this reply.'));
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [desktop]);

  useEffect(() => {
    if (!desktop?.compose?.onCloseRequest) return undefined;
    return desktop.compose.onCloseRequest(() => {
      closeRequestRef.current();
    });
  }, [desktop]);

  const closeWindow = () => {
    if (!desktop?.compose) return;
    try {
      void desktop.compose.closeWindow().catch(() => undefined);
    } catch {
      // The window may already be closing.
    }
  };

  const notifyMain = async (payload: {
    accountId: string;
    message: string;
    tone: 'success' | 'info' | 'error';
    warning?: string | null;
  }) => {
    if (!desktop?.compose) return;
    try {
      await desktop.compose.notifyUpdated(payload);
    } catch (notifyError) {
      console.warn('Daymail could not tell the main window about the reply:', notifyError);
    }
  };

  const closeOrSaveDraft = async () => {
    if (!compose) {
      closeWindow();
      return;
    }
    if (busy || actionRef.current) return;
    if (!isComposeDirty(compose)) {
      closeWindow();
      return;
    }
    if (!desktop) {
      setError('Connect a mail server before saving a draft.');
      return;
    }
    actionRef.current = true;
    setBusy('draft');
    setError(null);
    try {
      await desktop.mail.saveDraft({ ...composePayload(compose), accountId });
      await notifyMain({ accountId, message: 'Draft saved', tone: 'success' });
      closeWindow();
    } catch (saveError) {
      actionRef.current = false;
      setBusy(null);
      setError(errorMessage(saveError, 'The draft could not be saved.'));
    }
  };

  closeRequestRef.current = () => {
    void closeOrSaveDraft();
  };

  const handleSend = async () => {
    if (!compose || busy || actionRef.current) return;
    const to = parseAddressList(compose.to);
    const cc = parseAddressList(compose.cc);
    const bcc = parseAddressList(compose.bcc);
    if (to.invalid.length > 0 || cc.invalid.length > 0 || bcc.invalid.length > 0) {
      setError('Check the email addresses. Use commas to separate people.');
      return;
    }
    const recipients = [...to.contacts, ...cc.contacts, ...bcc.contacts];
    if (recipients.length === 0) {
      setError('Add at least one recipient before sending.');
      return;
    }
    if (!desktop) {
      setError('Connect a mail server before sending.');
      return;
    }
    const firstRecipient = recipients[0];
    const recipientLabel = firstRecipient.name || firstRecipient.email;
    const suffix = recipients.length > 1 ? ` and ${recipients.length - 1} more` : '';
    actionRef.current = true;
    setBusy('send');
    setError(null);
    try {
      const result = await desktop.mail.send({ ...composePayload(compose), accountId });
      await notifyMain({
        accountId,
        message: `Message sent to ${recipientLabel}${suffix}`,
        tone: 'success',
        warning: result.warning || null,
      });
      closeWindow();
    } catch (sendError) {
      actionRef.current = false;
      setBusy(null);
      setError(errorMessage(sendError, 'The message could not be sent.'));
    }
  };

  const handleAddAttachments = async (files: FileList | File[]) => {
    if (!compose) return;
    const incoming = Array.from(files);
    let runningSize = compose.attachments.reduce((sum, item) => sum + item.size, 0);
    const added: Attachment[] = [];
    for (const file of incoming) {
      if (file.size > MAX_FILE_BYTES) {
        setError(`${file.name} is too large. Files are limited to 1 MB each.`);
        continue;
      }
      if (runningSize + file.size > MAX_TOTAL_ATTACHMENT_BYTES) {
        setError('Attachments are limited to 2.5 MB total.');
        break;
      }
      try {
        const dataUrl = await readFileAsDataUrl(file);
        added.push({
          id: uid('att'),
          name: file.name,
          size: file.size,
          mime: file.type || 'application/octet-stream',
          dataUrl,
        });
        runningSize += file.size;
      } catch {
        setError(`Could not attach ${file.name}.`);
      }
    }
    if (added.length > 0) {
      setCompose((previous) =>
        previous ? { ...previous, attachments: [...previous.attachments, ...added] } : previous,
      );
    }
  };

  if (!compose) {
    return (
      <div className="compose-window-shell">
        <div className="compose-window-status" role={loadError ? 'alert' : 'status'}>
          <p>{loadError || 'Loading reply…'}</p>
          {loadError && (
            <button type="button" className="btn subtle small-btn" onClick={closeWindow}>
              Close
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="compose-window-shell">
      <ComposePanel
        standalone
        compose={compose}
        error={error}
        onChange={(patch) => {
          setCompose((previous) => (previous ? { ...previous, ...patch } : previous));
          if (error && ('to' in patch || 'cc' in patch || 'bcc' in patch)) setError(null);
        }}
        onClose={() => void closeOrSaveDraft()}
        onSend={() => void handleSend()}
        onSaveDraft={() => void closeOrSaveDraft()}
        onToggleMinimize={() => undefined}
        onToggleExpand={() => undefined}
        onAddAttachments={(files) => void handleAddAttachments(files)}
        onRemoveAttachment={(id) =>
          setCompose((previous) =>
            previous
              ? { ...previous, attachments: previous.attachments.filter((item) => item.id !== id) }
              : previous,
          )
        }
        hiddenButtons={hiddenButtons}
        contacts={contacts}
        busy={busy}
      />
    </div>
  );
}
