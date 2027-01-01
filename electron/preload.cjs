const { contextBridge, ipcRenderer } = require('electron');

async function invoke(channel, payload) {
  const result = await ipcRenderer.invoke(channel, payload);
  if (!result || result.ok !== true) {
    throw new Error((result && result.error) || 'The request did not complete.');
  }
  return result.data;
}

const pendingMailto = [];
let mailtoListener = null;
ipcRenderer.on('mailto:open', (_event, payload) => {
  if (!payload || typeof payload !== 'object') return;
  if (mailtoListener) mailtoListener(payload);
  else pendingMailto.push(payload);
});

contextBridge.exposeInMainWorld('daymail', {
  isDesktop: true,
  platform: process.platform,
  isStoreApp: Boolean(process.windowsStore),
  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    toggleMaximize: () => ipcRenderer.send('window:toggle-maximize'),
    close: () => ipcRenderer.send('window:close'),
    isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
    onMaximizedChange: (callback) => {
      const listener = (_event, value) => callback(Boolean(value));
      ipcRenderer.on('window:maximized', listener);
      return () => ipcRenderer.removeListener('window:maximized', listener);
    },
  },
  getVersion: () => invoke('app:version'),
  openExternal: (url) => ipcRenderer.send('app:open-external', url),
  mailto: {
    onOpen: (callback) => {
      mailtoListener = callback;
      for (const item of pendingMailto.splice(0)) callback(item);
      return () => {
        if (mailtoListener === callback) mailtoListener = null;
      };
    },
    isDefault: () => invoke('mailto:is-default'),
    setDefault: () => invoke('mailto:set-default'),
  },
  account: {
    get: () => invoke('account:get'),
    list: () => invoke('account:list'),
    switch: (input) => invoke('account:switch', input),
    folderChoices: (accountId) => invoke('account:folder-choices', { accountId }),
    saveFolderRoles: (input) => invoke('account:folder-roles', input),
    syncFolderChoices: (accountId) => invoke('account:sync-folder-choices', { accountId }),
    saveSyncFolders: (input) => invoke('account:sync-folders', input),
    saveSignature: (input) => invoke('account:signature', input),
    saveFavoriteFolders: (input) => invoke('account:favorite-folders', input),
    saveRules: (input) => invoke('account:rules', input),
    saveOutOfOffice: (input) => invoke('account:out-of-office', input),
    test: (config) => invoke('account:test', config),
    save: (config) => invoke('account:save', config),
    disconnect: (accountId) => invoke('account:disconnect', accountId ? { accountId } : undefined),
  },
  oauth: {
    apps: () => invoke('oauth:apps'),
    saveApp: (input) => invoke('oauth:save-app', input),
    connect: (input) => invoke('oauth:connect', input),
    cancel: () => invoke('oauth:cancel'),
  },
  mail: {
    cached: (accountId) => invoke('mail:cached', accountId ? { accountId } : undefined),
    getBody: (payload) => invoke('mail:get-body', payload),
    sync: (accountId) => invoke('mail:sync', accountId ? { accountId } : undefined),
    search: (payload) => invoke('mail:search', payload),
    setFlags: (payload) => invoke('mail:set-flags', payload),
    createFolder: (payload) => invoke('mail:create-folder', payload),
    renameFolder: (payload) => invoke('mail:rename-folder', payload),
    moveFolder: (payload) => invoke('mail:move-folder', payload),
    deleteFolder: (payload) => invoke('mail:delete-folder', payload),
    move: (payload) => invoke('mail:move', payload),
    moveBetweenAccounts: (payload) => invoke('mail:move-between-accounts', payload),
    remove: (payload) => invoke('mail:delete', payload),
    emptyTrash: (payload) => invoke('mail:empty-trash', payload),
    emptySpam: (payload) => invoke('mail:empty-spam', payload),
    getSource: (payload) => invoke('mail:get-source', payload),
    downloadAttachment: (payload) => invoke('mail:download-attachment', payload),
    saveDraft: (payload) => invoke('mail:save-draft', payload),
  },
  settings: {
    get: () => invoke('settings:get'),
    save: (input) => invoke('settings:save', input),
    spellCheckLanguages: () => invoke('settings:spell-check-languages'),
    desktopShortcutStatus: () => invoke('settings:desktop-shortcut-status'),
    createDesktopShortcut: () => invoke('settings:create-desktop-shortcut'),
    openStartupApps: () => invoke('settings:open-startup-apps'),
  },
  outbox: {
    send: (input) => invoke('outbox:send', input),
    undo: (id) => invoke('outbox:undo', { id }),
    release: (id) => invoke('outbox:release', { id }),
    restore: () => invoke('outbox:restore'),
    onChanged: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('outbox:changed', listener);
      return () => ipcRenderer.removeListener('outbox:changed', listener);
    },
  },
  compose: {
    getState: () => invoke('compose:get-state'),
    openReply: (input) => invoke('compose:open-window', input),
    closeWindow: () => invoke('compose:close-window'),
    notifyUpdated: (input) => invoke('compose:notify-updated', input),
    onCloseRequest: (callback) => {
      const listener = () => callback();
      ipcRenderer.on('compose:request-close', listener);
      return () => ipcRenderer.removeListener('compose:request-close', listener);
    },
    onCompleted: (callback) => {
      const listener = (_event, payload) => callback(payload || {});
      ipcRenderer.on('compose:completed', listener);
      return () => ipcRenderer.removeListener('compose:completed', listener);
    },
  },
  calendar: {
    cached: (accountId) => invoke('calendar:cached', accountId ? { accountId } : undefined),
    sync: (accountId) => invoke('calendar:sync', accountId ? { accountId } : undefined),
    saveEvent: (event) => invoke('calendar:save-event', event),
    deleteEvent: (payload) => invoke('calendar:delete-event', payload),
    undoDelete: (id) => invoke('calendar:undo-delete', { id }),
    onDeleteChanged: (callback) => {
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('calendar:delete-changed', listener);
      return () => ipcRenderer.removeListener('calendar:delete-changed', listener);
    },
    createCalendar: (payload) => invoke('calendar:create', payload),
  },
  contacts: {
    cached: (accountId) => invoke('contacts:cached', accountId ? { accountId } : undefined),
    sync: (accountId) => invoke('contacts:sync', accountId ? { accountId } : undefined),
  },
  sync: {
    onUpdated: (callback) => {
      const listener = (_event, payload) => {
        callback({ accountId: String((payload && payload.accountId) || '') });
      };
      ipcRenderer.on('sync:updated', listener);
      return () => ipcRenderer.removeListener('sync:updated', listener);
    },
    instantStatus: () => invoke('sync:instant-status'),
  },
});
