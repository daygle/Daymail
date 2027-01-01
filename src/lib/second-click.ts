import { useEffect, useState } from 'react';

/**
 * For a button that deletes forever: the first click asks, and a second click
 * within four seconds runs the action. A new key, such as another message,
 * starts again.
 */
export function useSecondClick(key: string) {
  const [askedFor, setAskedFor] = useState<string | null>(null);
  const confirming = askedFor === key;

  useEffect(() => {
    if (askedFor === null) return undefined;
    const timer = window.setTimeout(() => setAskedFor(null), 4000);
    return () => window.clearTimeout(timer);
  }, [askedFor]);

  const click = (action: () => void) => {
    setAskedFor(confirming ? null : key);
    if (confirming) action();
  };

  return { confirming, click };
}
