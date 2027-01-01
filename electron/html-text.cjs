'use strict';

const BLOCK_CLOSE_TAGS = new Set([
  'p',
  'div',
  'li',
  'tr',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'blockquote',
]);
const CELL_TAGS = new Set(['td', 'th']);
const ENTITIES = {
  '&nbsp;': ' ',
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
};

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function textToHtml(text) {
  const clean = String(text || '').replace(/\r\n?/g, '\n').trim();
  if (!clean) return '';
  return clean
    .split(/\n{2,}/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

/**
 * Turn HTML into readable plain text. Message HTML comes from strangers and
 * this runs in the main process, so the scan moves forward only and takes
 * linear time, even for input such as a million "<" characters.
 */
function htmlToText(html) {
  const source = String(html || '');
  const out = [];
  let position = 0;
  while (position < source.length) {
    const open = source.indexOf('<', position);
    if (open < 0) {
      out.push(source.slice(position));
      break;
    }
    out.push(source.slice(position, open));
    if (source.startsWith('<!--', open)) {
      const end = source.indexOf('-->', open + 4);
      if (end < 0) break;
      position = end + 3;
      continue;
    }
    if (!/[a-z/!?]/i.test(source.charAt(open + 1))) {
      // A lone "<" is text, such as "a < b".
      out.push('<');
      position = open + 1;
      continue;
    }
    const close = source.indexOf('>', open + 1);
    if (close < 0) break;
    position = close + 1;
    const head = source.slice(open + 1, Math.min(close, open + 16)).toLowerCase();
    const isClosing = head.startsWith('/');
    const tag = (head.match(/^\/?([a-z][a-z0-9]*)/) || [])[1] || '';
    if (tag === 'br') {
      out.push('\n');
    } else if (isClosing && BLOCK_CLOSE_TAGS.has(tag)) {
      out.push('\n');
    } else if (isClosing && CELL_TAGS.has(tag)) {
      out.push(' ');
    } else if (!isClosing && (tag === 'script' || tag === 'style')) {
      // Skip to the closing tag. Without one, the rest is not visible text.
      const closing = tag === 'script' ? /<\/script/gi : /<\/style/gi;
      closing.lastIndex = position;
      const match = closing.exec(source);
      if (!match) break;
      position = match.index;
      out.push(' ');
    }
  }
  return out
    .join('')
    .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/gi, (entity) => ENTITIES[entity.toLowerCase()])
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

module.exports = { escapeHtml, textToHtml, htmlToText };
