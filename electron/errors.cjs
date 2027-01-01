'use strict';

function redact(text, secrets) {
  let result = String(text || '');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 3) {
      result = result.split(secret).join('***');
    }
  }
  return result;
}

/**
 * Turn library errors into short messages a person can act on.
 * Never include passwords in the result.
 */
function describeError(error, service = 'server', secrets = []) {
  const parts = [];
  if (error) {
    parts.push(error.message, error.responseText, error.serverResponseCode, error.code);
  }
  const raw = redact(parts.filter(Boolean).join(' '), secrets).replace(/\s+/g, ' ').trim();
  const lower = raw.toLowerCase();
  const code = String((error && error.code) || '');
  const responseCode = Number((error && (error.responseCode || error.serverResponseCode)) || 0);

  if (
    responseCode === 401 ||
    responseCode === 403 ||
    responseCode === 535 ||
    (error && error.authenticationFailed) ||
    code === 'EAUTH' ||
    lower.includes('authentication failed') ||
    lower.includes('invalid credentials') ||
    lower.includes('invalid login') ||
    lower.includes('login failed') ||
    lower.includes('username and password not accepted') ||
    /invalid username or password|auth(entication)? (error|failed)/i.test(raw)
  ) {
    return 'The server did not accept the email address or password.';
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || lower.includes('getaddrinfo')) {
    return `Could not find the ${service} server. Check the server address.`;
  }
  if (code === 'ECONNREFUSED' || lower.includes('econnrefused')) {
    return `The ${service} server refused the connection. Check the server address and port.`;
  }
  if (
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  ) {
    return `The ${service} server did not answer in time.`;
  }
  if (
    /certificate|self[- ]signed|unable to verify|CERT_|ERR_TLS/i.test(raw) ||
    code.startsWith('ERR_TLS')
  ) {
    return 'The server certificate is not trusted. Turn on "Allow self-signed certificates" only for a private server.';
  }
  if (/starttls/i.test(raw)) {
    return `The ${service} server does not support the selected security setting.`;
  }
  if (/wrong[ _]version[ _]number|packet length too long|ssl3_get_record/i.test(raw)) {
    return `The ${service} server did not accept the security setting. Check the port and try the other security option.`;
  }
  if (/status (401|403)/i.test(raw) || lower.includes('unauthorized')) {
    return 'The server did not accept the email address or password.';
  }
  if (/status 404|not found/i.test(raw) && /dav|caldav|carddav|propfind|principal/i.test(raw)) {
    if (service === 'CardDAV' || /carddav|address book/i.test(raw)) {
      return 'The CardDAV address is not correct. Enter the full address book server address.';
    }
    return 'The CalDAV address is not correct. Enter the full calendar server address.';
  }
  return raw.slice(0, 280) || `The ${service} request failed.`;
}

module.exports = { describeError, redact };
