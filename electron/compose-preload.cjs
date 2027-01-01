const { contextBridge, ipcRenderer } = require('electron');

async function invoke(channel, payload) {
  const result = await ipcRenderer.invoke(channel, payload);
  if (!result || result.ok !== true) {
    throw new Error((result && result.error) || 'The request did not complete.');
  }
  return result.data;
}

// The reply window only gets the calls it needs. Account settings, cache,
// OAuth, folder, calendar, and window controls stay in the main window.
contextBridge.exposeInMainWorld('daymail', {
  isDesktop: true,
  platform: process.platform,
  mail: {
    saveDraft: (payload) => invoke('mail:save-draft', payload),
  },
  outbox: {
    send: (input) => invoke('outbox:send', input),
  },
  settings: {
    get: () => invoke('settings:get'),
  },
  contacts: {
    cached: (accountId) =>
      invoke('contacts:cached', accountId ? { accountId } : undefined),
  },
  compose: {
    getState: () => invoke('compose:get-state'),
    closeWindow: () => invoke('compose:close-window'),
    notifyUpdated: (input) => invoke('compose:notify-updated', input),
    onCloseRequest: (callback) => {
      const listener = () => callback();
      ipcRenderer.on('compose:request-close', listener);
      return () => ipcRenderer.removeListener('compose:request-close', listener);
    },
  },
});
