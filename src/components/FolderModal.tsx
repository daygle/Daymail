import { useEffect, useState, type FormEvent } from 'react';
import { CircleAlert, X } from 'lucide-react';
import type { FolderActionOutcome, FolderId, FolderMeta } from '../types';

interface FolderModalProps {
  mode: 'create' | 'rename' | 'move';
  folder: FolderMeta | null;
  initialParentId?: FolderId | null;
  folders: FolderMeta[];
  onClose: () => void;
  onCreate: (name: string, parentId: FolderId | null) => Promise<FolderActionOutcome>;
  onRename: (folderId: FolderId, name: string) => Promise<FolderActionOutcome>;
  onMove: (folderId: FolderId, parentId: FolderId | null) => Promise<FolderActionOutcome>;
}

const COPY = {
  create: {
    eyebrow: 'New Folder',
    title: 'Create a Folder',
    submit: 'Create Folder',
    busy: 'Creating…',
    hint: 'The folder is created on the mail server.',
  },
  rename: {
    eyebrow: 'Rename Folder',
    title: 'Rename This Folder',
    submit: 'Rename Folder',
    busy: 'Saving…',
    hint: 'Messages in this folder stay in place.',
  },
  move: {
    eyebrow: 'Move Folder',
    title: 'Move This Folder',
    submit: 'Move Folder',
    busy: 'Moving…',
    hint: 'Messages stay in this folder. Choose its new place in the folder list.',
  },
} as const;

export function FolderModal({
  mode,
  folder,
  initialParentId = null,
  folders,
  onClose,
  onCreate,
  onRename,
  onMove,
}: FolderModalProps) {
  const copy = COPY[mode];
  const currentParentId = mode === 'move' && folder ? folder.parent ?? null : null;
  const blocked = new Set<string>();
  if (mode === 'move' && folder) {
    const collect = (id: string) => {
      blocked.add(id);
      for (const item of folders) {
        if (item.parent === id) collect(String(item.id));
      }
    };
    collect(String(folder.id));
    for (const item of folders) {
      if (item.id === 'starred') blocked.add('starred');
    }
  }
  const parentOptions = folders.filter((item) => {
    if (item.id === 'starred') return false;
    if (blocked.has(String(item.id))) return false;
    if (mode === 'move' && item.id === currentParentId) return false;
    return true;
  });
  const moveUnavailable =
    mode === 'move' && currentParentId === null && parentOptions.length === 0;
  const initialParent: FolderId | null =
    mode === 'create'
      ? initialParentId &&
        initialParentId !== 'starred' &&
        folders.some((item) => item.id === initialParentId)
        ? initialParentId
        : null
      : mode === 'move'
        ? currentParentId === null
          ? parentOptions[0]?.id ?? null
          : null
        : null;

  const [name, setName] = useState(
    mode === 'rename' && folder ? folder.name || folder.label : '',
  );
  const [parentId, setParentId] = useState<FolderId | null>(initialParent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [busy, onClose]);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (moveUnavailable) {
      setError('There is no other folder to move this folder into.');
      return;
    }
    const cleanName = name.trim();
    if (mode !== 'move' && !cleanName) {
      setError('Enter a folder name.');
      return;
    }
    if (mode === 'rename' && !folder) {
      setError('That folder is no longer available.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      let outcome: FolderActionOutcome;
      if (mode === 'create') outcome = await onCreate(cleanName, parentId);
      else if (mode === 'rename') outcome = await onRename(folder!.id, cleanName);
      else outcome = await onMove(folder!.id, parentId);
      if (!outcome.ok) {
        setError(outcome.error || 'The folder action did not complete.');
        setBusy(false);
        return;
      }
      onClose();
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : 'The folder action did not complete.',
      );
      setBusy(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <form
        className="modal-card event-modal folder-modal"
        onSubmit={handleSubmit}
        role="dialog"
        aria-modal="true"
        aria-labelledby="folder-modal-title"
      >
        <div className="event-modal-accent" />
        <header className="modal-header">
          <div>
            <span className="modal-eyebrow">{copy.eyebrow}</span>
            <h2 id="folder-modal-title">{copy.title}</h2>
          </div>
          <button
            type="button"
            className="icon-button subtle"
            onClick={onClose}
            disabled={busy}
            aria-label="Close Folder Dialog"
          >
            <X size={18} />
          </button>
        </header>

        <div className="event-modal-body folder-modal-body">
          {mode !== 'move' ? (
            <label className="event-title-field">
              <span className="visually-hidden">Folder Name</span>
              <input
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setError('');
                }}
                placeholder="Folder Name"
                maxLength={100}
                autoComplete="off"
                autoFocus
                onFocus={(event) => event.currentTarget.select()}
                disabled={busy}
              />
            </label>
          ) : null}

          {mode !== 'rename' ? (
            <div className="field-group">
              <label htmlFor="folder-modal-parent">
                {mode === 'create' ? 'Place Inside' : 'Move To'}
              </label>
              <select
                id="folder-modal-parent"
                value={parentId == null ? '' : String(parentId)}
                onChange={(event) => {
                  setParentId(event.target.value || null);
                  setError('');
                }}
                disabled={busy || moveUnavailable}
                autoFocus={mode === 'move'}
              >
                {mode === 'create' && <option value="">Top Level (No Parent)</option>}
                {mode === 'move' && currentParentId !== null && (
                  <option value="">Top Level (No Parent)</option>
                )}
                {parentOptions.map((item) => (
                  <option key={item.id} value={String(item.id)}>
                    {item.label}
                  </option>
                ))}
              </select>
              {moveUnavailable && (
                <small className="field-hint">
                  There is no other folder to move this folder into.
                </small>
              )}
            </div>
          ) : null}

          <p className="field-hint folder-modal-hint">{copy.hint}</p>

          {error && (
            <div className="form-error" role="alert">
              <CircleAlert size={15} />
              <span>{error}</span>
            </div>
          )}
        </div>

        <footer className="modal-footer">
          <span />
          <div className="modal-footer-right">
            <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn primary"
              disabled={busy || moveUnavailable}
            >
              {busy ? copy.busy : copy.submit}
            </button>
          </div>
        </footer>
      </form>
    </div>
  );
}
