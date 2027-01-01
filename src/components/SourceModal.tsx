import { useEffect, useState } from 'react';
import { CircleAlert, Code2, Download, RefreshCw, X } from 'lucide-react';
import type { Email } from '../types';
import { errorMessage } from '../lib/utils';

interface SourceModalProps {
  email: Email;
  accountId: string;
  onDownload: (email: Email) => void;
  downloading: boolean;
  onClose: () => void;
}

export function SourceModal({
  email,
  accountId,
  onDownload,
  downloading,
  onClose,
}: SourceModalProps) {
  const desktop = typeof window !== 'undefined' ? window.daymail : undefined;
  const [source, setSource] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setSource(null);
    setError(null);
    if (!desktop?.mail?.getSource) {
      setError('This message source is not available.');
      setLoading(false);
      return () => {
        active = false;
      };
    }
    desktop.mail
      .getSource({ emailId: email.id, accountId })
      .then((result) => {
        if (!active) return;
        setSource(typeof result?.source === 'string' ? result.source : '');
      })
      .catch((loadError) => {
        if (active) setError(errorMessage(loadError, 'Daymail could not load the message source. Try again.'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [desktop, accountId, email.id, attempt]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="modal-card source-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="source-modal-title"
      >
        <div className="source-modal-accent" aria-hidden="true" />
        <header className="modal-header">
          <div>
            <span className="modal-eyebrow">Raw Email Data</span>
            <h2 id="source-modal-title">Message Source</h2>
            <p className="source-modal-subject">{email.subject || '(no subject)'}</p>
          </div>
          <button
            type="button"
            className="icon-button subtle"
            onClick={onClose}
            aria-label="Close Message Source"
          >
            <X size={18} />
          </button>
        </header>

        <div className="source-modal-body">
          {loading ? (
            <div className="source-modal-status" role="status">
              <Code2 size={18} />
              <span>Loading message source…</span>
            </div>
          ) : error ? (
            <div className="source-modal-error" role="alert">
              <CircleAlert size={17} />
              <span>{error}</span>
            </div>
          ) : (
            <pre className="source-view" tabIndex={0}>
              {source}
            </pre>
          )}
        </div>

        <footer className="modal-footer account-footer">
          <span className="source-modal-note">This is the raw message from the mail server.</span>
          <div className="modal-footer-right">
            {error && !loading && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => setAttempt((value) => value + 1)}
              >
                <RefreshCw size={15} />
                Try Again
              </button>
            )}
            {source && !loading && !error && (
              <button
                type="button"
                className="btn ghost"
                disabled={downloading}
                onClick={() => onDownload(email)}
              >
                <Download size={15} />
                Download .eml
              </button>
            )}
            <button type="button" className="btn primary" onClick={onClose}>
              Close
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
