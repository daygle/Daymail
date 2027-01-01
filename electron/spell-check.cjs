'use strict';

const { Menu } = require('electron');

/** Find the dictionary for a language: "en-AU" itself, or "de" for "de-AT". */
function findDictionary(language, available) {
  const wanted = String(language || '').toLowerCase();
  const base = wanted.split('-')[0];
  return (
    available.find((code) => code.toLowerCase() === wanted) ||
    available.find((code) => code.toLowerCase() === base) ||
    available.find((code) => code.toLowerCase().startsWith(`${base}-`)) ||
    ''
  );
}

/**
 * The dictionary for the first language of the user's system that has one.
 * app.getLocale() is not used first because it gives "en-GB" for "en-AU".
 */
function systemDictionary(app, available) {
  for (const language of [...app.getPreferredSystemLanguages(), app.getLocale()]) {
    const code = language && findDictionary(language, available);
    if (code) return code;
  }
  return '';
}

function spellCheckLanguages({ app, session }) {
  // macOS finds the language itself and has no list here.
  const available = [...session.availableSpellCheckerLanguages];
  return { available, system: systemDictionary(app, available) };
}

function applySpellCheck({ app, session, settings }) {
  const { available, system } = spellCheckLanguages({ app, session });
  const chosen = available.includes(settings.spellCheckLanguage)
    ? settings.spellCheckLanguage
    : system;
  // Electron downloads the dictionary of each listed language, also while the
  // spell checker is off. An empty list stops the download.
  session.setSpellCheckerLanguages(settings.spellCheck && chosen ? [chosen] : []);
  session.setSpellCheckerEnabled(settings.spellCheck);
}

/** Menu items for a right-click in a text box or on selected text. */
function textMenuItems(params, { replaceWord, addWord }) {
  const { editFlags } = params;
  if (!params.isEditable) {
    return params.selectionText.trim() ? [{ role: 'copy', enabled: editFlags.canCopy }] : [];
  }
  const items = [];
  if (params.misspelledWord) {
    for (const word of params.dictionarySuggestions) {
      items.push({ label: word.replace(/&/g, '&&'), click: () => replaceWord(word) });
    }
    if (items.length === 0) items.push({ label: 'No Suggestions', enabled: false });
    items.push(
      { type: 'separator' },
      { label: 'Add to Dictionary', click: () => addWord(params.misspelledWord) },
      { type: 'separator' },
    );
  }
  items.push(
    { role: 'undo', enabled: editFlags.canUndo },
    { role: 'redo', enabled: editFlags.canRedo },
    { type: 'separator' },
    { role: 'cut', enabled: editFlags.canCut },
    { role: 'copy', enabled: editFlags.canCopy },
    { role: 'paste', enabled: editFlags.canPaste },
    { type: 'separator' },
    { role: 'selectAll', enabled: editFlags.canSelectAll },
  );
  return items;
}

function attachTextMenu(win) {
  const contents = win.webContents;
  contents.on('context-menu', (_event, params) => {
    const items = textMenuItems(params, {
      replaceWord: (word) => contents.replaceMisspelling(word),
      addWord: (word) => contents.session.addWordToSpellCheckerDictionary(word),
    });
    if (items.length > 0) Menu.buildFromTemplate(items).popup({ window: win });
  });
}

module.exports = {
  applySpellCheck,
  attachTextMenu,
  spellCheckLanguages,
  textMenuItems,
};
