'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { ipcMain } = require('electron');

const ELECTRON_DIR = path.join(__dirname, '..', '..', 'electron');

function captureIpcHandlers() {
  const handlers = new Map();
  const originalHandle = ipcMain.handle;
  ipcMain.handle = (channel, listener) => {
    handlers.set(channel, listener);
  };
  try {
    require(path.join(ELECTRON_DIR, 'ipc-handlers.cjs')).registerIpcHandlers();
  } finally {
    ipcMain.handle = originalHandle;
  }
  return async (channel, payload) => {
    const listener = handlers.get(channel);
    assert.ok(listener, `missing IPC handler: ${channel}`);
    const result = await listener({}, payload);
    if (!result || result.ok !== true) {
      const error = new Error((result && result.error) || `${channel} did not complete.`);
      error.result = result;
      throw error;
    }
    return result.data;
  };
}

module.exports = { captureIpcHandlers };
