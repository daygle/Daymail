import { useEffect, useRef, useState } from 'react';
import type { ComposeButtonId, ComposeState, Contact } from './types';
import { DEFAULT_ACCENT, applyAccentColor, isAccentColor } from './data/accents';
import { ComposePanel } from './components/ComposePanel';
import { checkRecipients, composePayload, isComposeDirty, readAttachments } from './lib/compose';
import { errorMessage } from './lib/utils';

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
    const recipients = checkRecipients(compose);
    if (recipients.error) {
      setError(recipients.error);
      return;
    }
    if (!desktop) {
      setError('Connect a mail server before sending.');
      return;
    }
    actionRef.current = true;
    setBusy('send');
    setError(null);
    try {
      const result = await desktop.mail.send({ ...composePayload(compose), accountId });
      await notifyMain({
        accountId,
        message: `Message sent to ${recipients.label}`,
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
    const { added, problems } = await readAttachments(files, compose.attachments);
    if (problems.length > 0) setError(problems.join(' '));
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
