# Security Policy

## Supported versions

Security fixes are applied to the latest state of the `main` branch and shipped through Microsoft Store releases. Only the latest Store version receives security updates; older builds are not guaranteed to receive them. Keep the app current by letting the Store update it (Store -> Library -> Get updates).

## Reporting a vulnerability

Please report suspected security vulnerabilities privately before opening a public issue. Use the repository's GitHub **Security** tab and choose [**Report a vulnerability**](https://github.com/daygle/Daymail/security/advisories/new).

If that option is unavailable, open a minimal issue requesting a private contact channel. Do not include exploit details, personal data, passwords, sign-in tokens, or the content of real messages in a public issue.

Please include:

- A short description and security impact
- The affected version, commit, or workflow
- Reproduction steps or a minimal proof of concept, such as a test message with no real data
- Required privileges and environmental assumptions
- Any suggested mitigation

We will acknowledge reports as soon as practical, investigate responsibly, and coordinate disclosure and fixes with the reporter where appropriate. Please allow reasonable time for remediation before public disclosure.

## Security-sensitive areas

Reports are especially important for:

- Display of HTML messages, and the blocking of images from the internet
- Links in messages, `mailto:` links, and attachments
- Storage of passwords, OAuth tokens, and OAuth client secrets
- Google and Microsoft sign-in, including the local redirect address
- TLS and certificate checks for mail, calendar, and address book servers
- The bridge between the app windows and the main process
- Parsing of messages, calendars, and address books from a server
- Email rules, out-of-office replies, and deletion on the server
- Package identity, version stamping, and release workflow configuration
- Accidental collection or disclosure of local data

## Threat model

**Untrusted, and treated as such:**

- **Messages.** Anyone can send one. Daymail cleans the HTML of a message with DOMPurify before it shows it, scripts cannot run, and images from the internet stay blocked until the user allows them. Links open in the web browser, and only `http`, `https`, and `mailto` addresses are opened.
- **The app windows.** They run in the Chromium sandbox without Node.js access. They reach the main process only through a fixed list of calls, and the separate reply window has a shorter list. The main process checks which window makes each call.
- **Calendar and address book data**, which can also come from other people.

**Explicitly not defended against:** code that already runs as the same Windows user. Such code can read the files of that user and can ask Windows to decrypt the saved passwords.

## Current limitations

- Passwords and sign-in tokens are encrypted with the protection of the Windows account. On a system without a secure key store, they are saved in a file without real encryption.
- The saved copy of messages, events, and contacts, and a message that waits to be sent, are not encrypted by Daymail. Use device encryption for sensitive mail.
- Daymail has no end-to-end encryption such as S/MIME or OpenPGP. It does not check or show DKIM, SPF, or DMARC results.
- Mail connections always use TLS. A calendar or address book address that starts with `http://` is used as entered, without encryption. Use `https://`.
- An account can be set to accept any certificate, for servers with a self-signed one. The setting is off by default, and turning it on removes the protection against a false server.
