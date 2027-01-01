# Daymail

Daymail is a modern mail and calendar desktop app for Windows. It is built with Electron, React, TypeScript, and Vite.

Daymail connects directly to your own **IMAP** mail server, **SMTP** mail server, and **CalDAV** calendar server. Daymail has no own backend service. It contains no sample accounts, sample mail, or sample events.

## First start

1. Start Daymail. The welcome screen opens with the connection form.
2. Enter your display name, email address, and password.
3. Enter the incoming mail server (IMAP) host, port, and security:
   - SSL/TLS (usually port 993), or
   - STARTTLS (usually port 143).
   - Optional: enter a different IMAP username or password when your mail server needs them.
4. Enter the outgoing mail server (SMTP) host, port, and security:
   - SSL/TLS (usually port 465), or
   - STARTTLS (usually port 587).
   - Optional: enter a different SMTP username or password when your mail server needs them.
5. Optional: enter the CalDAV address your server gives you (for example `https://mail.example.com/dav/` or `https://calendar.example.com/`). Leave it empty to use mail only; you can add the calendar address later. You can also enter a different CalDAV username or password.
6. Optional: enter the CardDAV address and a different CardDAV username or password.
7. Turn on **Allow Self-Signed Certificates** only if your own server uses a self-signed certificate.
8. Select **Test Connection** to check IMAP, SMTP, CalDAV, and CardDAV. Then select **Connect Account**.

Daymail tests IMAP, SMTP, and CalDAV (when an address is entered) before it saves. If a test fails, the account is not saved and the window shows what went wrong. Your mailboxes and calendars appear after the first sync.

To change server details or disconnect, open **Account Settings** from the profile menu in the top bar, or select the account button at the bottom of the sidebar and choose **Account Settings**. After a disconnect, Daymail removes that account and its cache. If another account is connected, Daymail switches to it. If no account remains, Daymail returns to the welcome screen.

**More than one account:** You can connect more than one mail account. Select the account button at the bottom of the sidebar to open the account menu. Select another account to switch to it. Select **Add Another Account** to connect a new account (password, Google, or Microsoft). Sign-in actions in Account Settings change only the account you are using. Daymail does not let you add the same email address twice.

Daymail uses your email address and account password for IMAP, SMTP, CalDAV, and CardDAV by default. Each server can use its own username and password in Account Settings. Leave a server username empty to use your email address, and leave a server password empty to use your account password. Some providers need an app password.

## Sign in with Google or Microsoft (OAuth)

Gmail and Outlook accounts do not allow password sign-in for mail apps. Use the **Google** or **Microsoft** tab in the connection form instead. Daymail opens the provider page in your web browser, receives a sign-in code on a local loopback address (`127.0.0.1` for Google, `localhost` for Microsoft), and keeps the sign-in tokens in encrypted form. Daymail never sees your account password.

Server settings are filled in for you:

- Google: `imap.gmail.com:993` (SSL/TLS), `smtp.gmail.com:465` (SSL/TLS), Google Calendar through CalDAV (`https://apidata.googleusercontent.com/caldav/v2/`), and Google Contacts through CardDAV (`https://www.googleapis.com/`).
- Microsoft: `outlook.office365.com:993` (SSL/TLS) and `smtp.office365.com:587` (STARTTLS). Microsoft sign-in also connects Microsoft Contacts (the Outlook address book) through Microsoft Graph.

Google sign-in asks for mail, calendar, and contacts access. Microsoft sign-in asks for mail and contacts access. Daymail tests IMAP, SMTP, and Google Calendar before it saves a Google account. Contacts sync after sign-in. If you connected a Google or Microsoft account before contacts support, select **Sign In Again with Google** or **Sign In Again with Microsoft** one time to connect the address book.

### One-time app setup

A mail app needs its own OAuth client registration with each provider. Do this once:

**Google**
1. Open Google Cloud Console, then **APIs & Services → Library** and turn on the **CalDAV API** and the **CardDAV API**. Google Calendar in Daymail needs the CalDAV API. Google Contacts in Daymail needs the CardDAV API.
2. Open **APIs & Services → OAuth consent screen**. Choose **External**, and add your Gmail address as a test user while the app is in testing.
3. Open **Credentials → Create credentials → OAuth client ID**. Choose **Desktop app**.
4. Copy the client ID and client secret into the **App Sign-In Setup** fields in Daymail, then select **Save App Details**.

**Microsoft**
1. Open the Azure portal, then **App registrations → New registration**.
2. Choose **Accounts in any organizational directory and personal Microsoft accounts**.
3. Add the **Mobile and desktop applications** platform with redirect URI `http://localhost`. Copy the **Application (client) ID** into Daymail's **App Sign-In Setup**, then select **Save App Details**.

When you build the app yourself, you can supply the OAuth app details with environment variables instead: `DAYMAIL_GOOGLE_CLIENT_ID`, `DAYMAIL_GOOGLE_CLIENT_SECRET`, and `DAYMAIL_MICROSOFT_CLIENT_ID` (optional: `DAYMAIL_MICROSOFT_TENANT`, default `common`).

OAuth limits:
- For Gmail, turn on **IMAP** in Gmail settings (Forwarding and POP/IMAP).
- Google Calendar uses Google's CalDAV API. The **CalDAV API** must be turned on in the Google Cloud project that holds your OAuth client. If it is off, Daymail shows a calendar error that names the CalDAV API.
- Google Contacts uses Google's CardDAV API. The **CardDAV API** must be turned on in the Google Cloud project that holds your OAuth client. If it is off, Daymail shows an address book error that names the CardDAV API. Google Contacts sync uses the `https://www.googleapis.com/auth/carddav` scope.
- Microsoft sign-in uses Microsoft Graph with the `Contacts.Read` scope to sync the Outlook address book. Microsoft sign-in does not include calendar. Use a password account with a CalDAV address for calendar.
- Google apps in testing mode work only for the test users you add. Public use needs Google verification for the Gmail, Calendar, and Contacts scopes.
- Outlook sign-in uses the Microsoft `common` endpoint with the `outlook.office.com` IMAP and SMTP scopes and the `graph.microsoft.com` Contacts.Read scope.

## Features

### Accounts
- Connect more than one mail account (password, Google, or Microsoft).
- Switch accounts from the account menu at the bottom of the sidebar. The account in use has a check mark, and each account shows its unread Inbox count.
- Each account has its own folders, mail, calendars, events, and local cache. Daymail loads the saved cache when you switch, then syncs that account.
- Daymail checks all connected accounts for new mail and calendar changes in the background. New data appears in the account in use without pressing sync. Choose the check interval in **Settings → Sync** and turn on **Instant Mail (IMAP Push)** to receive new Inbox mail right away. **Settings → Sync → Instant Mail Status** shows each account as Connected, Connecting…, Reconnecting…, Off, or Server does not support IMAP push, so you can tell if live push is working.
- **Mail folder roles:** Open **Settings → Accounts**, select the account, then **Folders** to choose which folder on each mail server Daymail uses for Inbox, Sent, Drafts, Archive, Spam, and Trash. Choose **Automatic** to let Daymail find the folder from server flags or standard folder names. One folder can be used for one role. The choices apply to sync, sending, drafts, moves, deleting to Trash, Empty Trash, Empty Spam, unread counts, and Instant Mail.
- **Download history:** Open **Settings → Sync → Download History** to choose how far back Daymail downloads email for each synced folder: **Last 1 Month** (default), **Last 2 Months**, **Last 3 Months**, **Last 6 Months**, or **All Emails**. Daymail downloads all mail inside the chosen range, not a fixed number of messages. Older mail stays on the server. A shorter range removes older cached mail from this PC on the next sync. Changing the setting starts a new sync. Expanding the range does not mark older mail as new mail.
- **Folders to sync:** Open **Settings → Accounts**, select the account, then **Folders** to choose which folders Daymail keeps in sync for each account. Inbox is always synced so new mail, unread counts, and notifications keep working. Turn off any other standard or custom folder to stop downloading it and remove its messages from this PC cache. Server mail stays untouched. Use **Select All** to sync every folder again, or **Only Inbox** to keep just Inbox. Turned-off folders are hidden from the folder list and Move menus until you turn them on again.
- Daymail runs in the background from the notification area (system tray). Select the close button to hide the window there; Daymail keeps syncing. Select the Daymail icon in the notification area to open the window again, or right-click it for **Open Daymail**, **Check for New Mail**, and **Quit Daymail**. When new mail arrives while Daymail is not in front, its notification area icon turns from blue to orange. On Windows, the taskbar button is also highlighted. Both go back when you open Daymail. While Inbox has unread mail, the notification area icon has a red dot, its tooltip and menu show the count, and the Windows taskbar icon shows the count in a red badge (up to `9+`). Open **Settings** from the profile menu or the sidebar account menu to choose an accent colour, to change the close button behavior, to empty Trash or Spam on quit, or (on Windows) to set Daymail as the default mail app.
- **Date and time formats:** Open **Settings → Appearance** to choose a **Date Format** and a **Time Format**. There are 12 date formats (month first, day first, year first, names or numbers, short or full year) and 4 time formats (12-hour or 24-hour, with or without a leading zero). Every date format works with every time format, for 48 combinations. A preview shows the current choice. The formats apply to mail list dates and times, message dates, quoted and forwarded dates, calendar titles, event times, tooltips, and calendar reminders. The event editor date and time fields use the system controls.
- **Signatures:** Open **Settings → Accounts**, select the account, then **Signature** to write an email signature for each account. Choose **Plain Text** or **HTML** for each account. Daymail adds the signature to new messages, replies, forwards, and `mailto:` links. Leave the box empty for no signature. You can edit or remove the signature in a message before you send. HTML signatures show a preview and can use links and inline styles. Daymail removes scripts, forms, style blocks, and unsafe styles. Up to 2000 characters are saved for plain text and up to 10,000 characters for HTML. Switching format keeps both versions, so you can switch back later.
- **Favourite folders:** Right-click any folder in the sidebar and choose **Add to Favourites** to add it to **Favourites** at the top of the folder list. Right-click a favourite folder and choose **Remove from Favourites** to remove it. Favourites are saved for each account, stay in the normal folder list, and still open their mail from the top list. A favourite is hidden from **Favourites** while its folder is turned off in the **Folders** settings of its account or is no longer on the server. Starred is a message view, so it cannot be a favourite.
- **Folder right-click menu:** Right-click any folder in the sidebar (or press Shift+F10 on a focused folder) to open its menu. For the active account, the menu can open the folder, create a new folder, add or remove it from Favourites, rename, move, or delete folders you created, mark all messages in the loaded folder read (with Undo), sync mail and calendar, and, when Trash or Spam has mail, empty that folder. Empty Trash, Empty Spam, and Delete Folder need a second click to confirm. For a folder in another account, the menu opens that folder in that account.
- **Create, rename, move, and delete folders:** Select **+** beside **Mailbox**, or right-click a folder and select **New Folder…**, to create a folder on the mail server. Choose **Top Level (No Parent)** or a parent folder. Right-click a folder you created and select **Rename Folder…** or **Move Folder…** to change its name or its parent folder. Messages stay in the folder, and child folders follow a renamed or moved parent. Saved favourites, email rules, and sync folder choices follow the folder. To delete an empty folder you created, right-click it and select **Delete Folder…**, then select **Click Again to Delete**. Daymail deletes it on the mail server, removes it from the cache, and drops saved favourites, email rules, and sync folder choices for it. You cannot delete a folder that has messages or child folders. Built-in folders for Inbox, Sent, Drafts, Archive, Spam, and Trash keep their roles, so they cannot be renamed, moved, or deleted. To move messages, use **Move** or drag them to a folder.
- **Email rules:** Open **Settings → Accounts**, select the account, then **Rules** to create rules for each account. A rule checks **From**, **Subject**, or **To** for text (not case-sensitive) and moves a new Inbox message to a chosen folder. Use **Edit** to change the field, text, or folder of a rule. Use the arrow buttons to move a rule up or down. Daymail checks rules from top to bottom in the saved list order and uses the first match. Rules run when new mail arrives in Inbox, including background sync and Instant Mail. They do not move mail that was already in your mailbox. If the target folder is not on the server, the message stays in Inbox. Daymail does not show a new mail notification for a message that a rule moved out of Inbox.
- **Out of office:** Open **Settings → Accounts**, select the account, then **Out of Office** to send automatic replies for an account. Turn on **Send Automatic Replies**, choose an optional first and last day, and write a subject and message. Choose **Plain Text** or **HTML** for the message format. HTML messages have a preview and are cleaned the same way as HTML signatures. Every reply sends both an HTML part and a plain-text part made from the message. Daymail sends one reply to each sender who writes to your Inbox while out of office is on. Daymail must be running. It does not reply to mailing lists, automated mail, `no-reply` addresses, or your own address. Auto-replies are not saved in Sent. Turn off out of office or clear the settings to stop replies. After you turn it off, Daymail can reply to the same sender again the next time you turn it on. Leave the dates empty to keep the reply on until you turn it off.
- **Unsaved changes:** Settings asks before it closes with unsaved changes, so a signature or a reply that you wrote is not lost.
- **Accounts in Settings:** Open **Settings → Accounts** to add, edit, or remove email accounts. Select an account to open it. **Add Account** opens the connection form for a new account. **Edit Sign-In & Servers** opens Account Settings for that account, so you can change its server details, password, or sign-in. **Remove** asks for a second click, then deletes the account and its saved mail cache from this PC. If you remove the account in use, Daymail switches to another connected account, or returns to the welcome screen when no account remains.
- Accent colour choices are Orange, Blue, Teal, Violet, and Rose. Blue is the default. The selected colour is saved and applies to the New Message button, selected mail, focus outlines, and the sidebar background fade. Cancel in Settings restores the saved colour.
- **Add Another Account** is in the account menu and in Account Settings.
- To remove the account in use, open Account Settings and select **Disconnect Account**. If other accounts remain, Daymail switches to the first one and syncs it.
- A single account from an earlier version of Daymail is moved forward automatically on first start.
- **Server sign-in details:** Password accounts can use different usernames and passwords for IMAP, SMTP, CalDAV, and CardDAV in Account Settings. Leave a server username empty to use the account email address. Leave a server password empty to use the account password. Daymail encrypts saved server passwords with your system's secure storage where available, and saved passwords are hidden in the account list. To remove a saved server password, select **Use Account Password** in that server section.
- **Mail address book:** Password accounts have an optional **Address Book (CardDAV)** field in Account Settings. Enter the address book folder address from your mail server to sync contacts for recipient suggestions. Leave it empty to skip the address book. Google sign-in accounts connect Google Contacts through CardDAV. Microsoft sign-in accounts connect Microsoft Contacts (the Outlook address book) through Microsoft Graph. These sign-in accounts show the address book status in Account Settings, and their contacts appear as recipient suggestions in new messages.

### Mail
- Three-pane layout with folders, message list, and reading pane.
- **Email list preview:** Open **Settings → Reading** to choose how many lines of the email body show under each subject in the email list: No Preview, 1 Line, 2 Lines (default), or 3 Lines. No Preview hides the body text in the list. Cancel in Settings restores the saved choice.
- **Button customisation:** Open **Settings → Appearance** to choose which buttons show when you open an email and when you write a message. Email view buttons include Reply, Reply All, Forward, Archive, Mark as Spam, Restore / Not Spam, Move, Mark Read / Unread, Star, View Source, and Delete. New message buttons include Bold, Italic, Underline, Bulleted List, Numbered List, Add a Link, Attach, and Save Draft. All buttons show by default. Send and Close always show.
- **About:** Open **Settings → About**, or **About Daymail** in the account menu at the top, to see the version, report a problem, read the privacy policy, or make a donation through GitHub Sponsors.
- **Startup and desktop shortcut:** Open **Settings → General** and turn on **Start Daymail When I Sign In to Windows** to add Daymail to your Windows startup apps. Daymail opens when you sign in to Windows. Turn the setting off to remove Daymail from startup apps. The Windows installer creates a **Daymail** shortcut on the Desktop and in the Start menu. In the Windows app, **Settings → General → Desktop Shortcut** can create or update the Desktop shortcut, including for the portable zip. The uninstaller removes the startup entry.
- **Starred emails:** Open **Settings → Reading** and turn on **Enable Starred Emails** to show the **Starred** folder, the **Starred** filter, and **Star** buttons in the email list and message view. This setting is off by default. When it is off, these star controls are hidden. Stars already saved stay on the server and show again when you turn the setting on.
- **Contact circles:** Turn off **Show Contact Circles** in **Settings → Reading** to hide the coloured circles with the initials of the sender in the email list and in open emails. Unread messages keep their dot. This setting is on by default.
- **Folder email counts:** Open **Settings → Reading** and turn on **Show Folder Email Counts** to show a pill with the full server total for each folder, including empty folders, other accounts, and mail older than the download range. The count is stored from the last sync and adjusted after read, move, delete, send, and draft actions. When **Enable Starred Emails** is on, Starred is a view across folders, so its pill shows saved starred mail on this PC and is marked `saved`. A folder whose server total is not known yet also shows `saved`. The setting is off by default. When it is off, pills show unread mail, drafts, and starred mail when starred emails are on.
- **Reply in a new window:** Open **Settings → Writing** and turn on **Reply in a New Window** to write Reply and Reply All messages in a separate Daymail window. The setting is off by default. Each reply window uses the account that received the message, even if you switch accounts in the main window. Send, Save Draft, and the window close button save or send the message and update the main window. New Message, Forward, and drafts stay in the message panel.
- Folders synced from your IMAP server: Inbox, Starred, Sent, Drafts, Archive, Spam, Trash, and any custom folders. Nested server folders keep their parent and child order. Select the arrow beside **Inbox** or another folder with children to expand or collapse its child folders. The parent expands on its own when you open a child folder.
- Search mail by subject, sender, or body text (`Ctrl+K`, `Esc` to clear). Daymail checks the messages saved on this PC first, then searches your mail server for matches outside the synced window.
- Remote images in a message are blocked by default. Select **Show Images** in the message to load them for that view.
- All / Unread / Starred filters with live counts.
- Compose, reply, reply all, and forward in a floating panel that can be minimized or expanded. When **Settings → Writing → Reply in a New Window** is on, Reply and Reply All open in a separate window instead.
- **Address book:** For password accounts, enter the optional CardDAV address in Account Settings. For Google and Microsoft sign-in accounts, Daymail connects the provider address book after sign-in. Daymail syncs those contacts and saves them on this PC. In To, Cc, or Bcc, type a name or email address to see matching contacts. Press Enter or click a contact to add it. Select the address book button next to To to pick from the list.
- **Undo send:** After you select **Send**, Daymail waits 10 seconds and shows **Undo**. Select it to stop the message and open it again with its text and files. Open **Settings → Writing → Undo Send** to choose 5, 10, 20, or 30 seconds, or to turn it off. If you quit Daymail during the wait, it sends the message first. If sending fails, the message opens again. If Daymail stops before the message is sent, it puts the message in Drafts the next time it starts and tells you.
- Send over SMTP with To, Cc, and Bcc. Bcc addresses are not written into the message headers.
- Rich text editor with bold, italic, underline, lists, and links.
- **Spell check:** Daymail underlines misspelled words while you type. Right-click one to choose a suggestion or **Add to Dictionary**. Open **Settings → Writing** to turn it off or to choose the language. The default is your Windows language. Text is checked on your PC. The dictionary is downloaded from Google once for each language.
- Right-click in a text box for Undo, Redo, Cut, Copy, Paste, and Select All, or on selected text for Copy.
- Attachments and saved drafts. Drafts are stored in your server's Drafts folder.
- Star, mark read/unread, archive, mark as spam, move to Trash, restore, and delete forever. These changes are made on the IMAP server.
- **Mark as Spam:** Select **Spam** in the open message toolbar, or the shield button in the bar for checked messages, to move mail to the Spam folder. Open the Spam folder and select **Not Spam** to move a message back to Inbox. To move several messages at once, use the checkboxes to select them, then select **Not Spam** in the bar above the list. Daymail uses the Spam folder on the mail server.
- **View Source:** Open a message and select **Source** in the toolbar to see the raw message from the mail server. The window shows the full headers and content as text. Press **Esc** or select **Close** to close it. Daymail needs a connection to the mail server to load the source.
- Open the Trash folder and select **Empty Trash** (then click again to confirm), or open the Spam folder and select **Empty Spam** (then click again to confirm), to delete all messages in that folder forever on the server. Both actions also remove those messages from the saved cache. **Settings → Reading → Empty Trash When Daymail Quits** does this for every connected account when you quit Daymail. **Settings → Reading → Empty Spam When Daymail Quits** does the same for Spam. These are two separate settings, and each is off by default. If a server cannot be reached, Daymail still quits after a short time limit.
- Multi-select mode for bulk mark read, archive, mark as spam, and delete.
- **Default mail app (Windows):** Daymail registers as a mail app for `mailto:` links. In **Settings → General**, select **Set Daymail as Default**. Daymail opens its page in Windows Default apps (Windows 10 shows the whole list); choose Daymail for email. Windows lets only the user select the default mail app. Settings then shows that Daymail is the default. Daymail opens a `mailto:` link in a new message with To, Cc, Bcc, Subject, and body filled in. If Daymail is not open, the link starts it.
- **New mail notifications:** When background sync finds new unread Inbox mail, Daymail shows a Windows notification with the sender, subject, and account. Notifications also appear when the window is hidden in the notification area. Select a notification to open Daymail. Several new messages in one account show one summary notification. Already read messages and old mail do not cause a notification.
- **Move to Folder:** Select **Move** in the open message toolbar, or select **Move to Folder** in the bar for checked messages, then choose any Inbox, standard, or custom folder. You can move mail without drag-and-drop. The move also works with **Undo** in the toast.
- Drag one or more messages from the list to a folder in the sidebar to move them. Checked messages move together in multi-select mode. Drop mail on a folder under **Other Accounts** to move it to that account. Daymail copies the message and its read and star state to the target folder on the server, then deletes it from the source folder. Use **Undo** in the toast to move messages back to the first account and folder.
- Undo from toast messages after send, archive, delete, restore, folder moves, bulk actions, event moves, and deleted events.
- Mail in Trash is deleted forever only after a second click.
- HTML email bodies are sanitized with DOMPurify before display.

### Calendar
- Month, Week, and Agenda views.
- Sync calendars and events from your CalDAV server.
- Create, edit, and delete events with title, date, all-day option, start/end time, calendar, location, guests, notes, and a reminder. Changes are saved to CalDAV. New events have a 15-minute reminder by default. Choose **No Reminder** to turn it off.
- **Calendar reminders:** Daymail reads display reminders (`VALARM`) from your CalDAV events and saves the reminder you choose to the server. When a reminder is due, Daymail shows a desktop notification with the event title, time, and calendar name. This works while Daymail is running in the notification area. Select the notification to open Daymail. Each reminder shows once, even after Daymail restarts. Daymail saves shown reminders for each account. For all-day events, reminders use 09:00 on the event day (or 09:00 on the day before for a 1-day reminder). Calendar reminders work even when mail checks are set to **Manual Only**.
- Edit or delete one event or every event in a repeating series.
- Move one event from a repeating series to another calendar. Daymail removes it from the series and saves it as a separate event.
- Multi-day all-day events show on every day they cover. Use the **Last Day** field in the event editor to set the last day.
- Add new calendars (saved to CalDAV).
- Repeating events are expanded for viewing (from one year back to two years ahead).
- Drag and drop events between days in Month view.
- Click an empty day in Month view, a time slot in Week view, or an all-day cell to create an event.
- Mini calendar and calendar list in the sidebar.
- Show or hide calendars.
- Overlapping events are arranged in columns in Week view.

The calendar works only with a CalDAV server. Google sign-in accounts connect to Google Calendar through CalDAV automatically. If the CalDAV address is empty (for example with Microsoft sign-in), the Calendar view shows a notice and a button to open Account Settings.

### Keyboard shortcuts
| Shortcut | Action |
| --- | --- |
| `Ctrl+K` | Focus mail search |
| `Esc` | Clear search, close profile menu, or close event editor |
| `C` | New message in Mail, or new event in Calendar |

## Where your data is stored

- Account Settings for all connected accounts, passwords, CalDAV addresses (for Google sign-in: `https://apidata.googleusercontent.com/caldav/v2/`), email signatures, out-of-office replies, favourite folders, email rules, mail folder role choices, folder sync choices, and OAuth sign-in tokens are saved in `accounts.json` in the app's user data folder (`%APPDATA%\Daymail` on Windows). Each account has its own id. On first start after an update, Daymail moves an old single-account `account.json` (and its cache) into this format.
- App settings (accent colour, email list preview lines, download history range, folder email counts, reply in a new window, hidden email view and compose buttons, mail check interval, Instant Mail, close to notification area, start with Windows, empty Trash on exit, and empty Spam on exit) are saved in `settings.json` in the same folder.
- The password and OAuth tokens are encrypted with the operating system's secure storage (Windows DPAPI) when available. On systems without a secure key store, Daymail uses a private base64-encoded fallback file.
- When you disconnect a Google account, Daymail asks Google to revoke the sign-in token before it deletes the local account and cache. After an OAuth disconnect, a short message says whether the provider revoked the sign-in token or whether it was only removed from this PC. Microsoft has no token revocation endpoint, so a Microsoft sign-in is only deleted from this PC; the message says so. Remove Daymail's access in your Microsoft account settings if needed.
- A message that waits to be sent is saved in the `outbox` folder in the same folder, and removed when it is sent or taken back.
- OAuth app details you enter in Account Settings are saved in `oauth-apps.json` in the same folder (client secret encrypted). When the client ID comes from environment variables, nothing is written to that file.
- Synced mail, calendar, address book data, and shown calendar reminders are saved for each account in its own folder under `account-cache` (named with the account id), so each account shows its last sync quickly when you switch to it and does not repeat reminders after a restart. Disconnecting removes that account's entry and its cache folder.
- The password is sent only to the servers you enter. Daymail has no own backend service.
- Daymail does not use `localStorage` for mail or calendar data and keeps no demo workspace.

## Sync behavior and limits

- **Background sync and notifications:** Daymail checks every connected account for new mail and calendar changes about 5 seconds after start, then at the interval selected in **Settings** (default: every 1 minute). Interval choices are every 15 seconds, 30 seconds, 1 minute, 5 minutes, 15 minutes, 30 minutes, 1 hour, or **Manual Only**. **Manual Only** turns off the scheduled check; if Instant Mail is also on, new Inbox mail still arrives by IMAP push. Changes apply as soon as you save Settings. Sync keeps running while the window is hidden in the notification area. New mail and calendar changes appear in the account in use without pressing sync, and the account menu updates its unread Inbox counts. When background sync finds new unread Inbox mail, Daymail shows a Windows notification for that account. This works while the window is hidden. Select the notification to open Daymail. One new message shows the sender, subject, and account. Several new messages show a count and a short subject summary. Messages already marked read and old mail do not cause a notification. Errors from a background check are only written to the log; press sync to see an error message.
- **Instant Mail (IMAP Push):** Instant Mail is on by default. Daymail keeps a live IMAP connection for each account and uses IMAP IDLE on Inbox. When the server reports a new message, Daymail syncs that account and shows the new mail without waiting for the next check. If the connection drops, Daymail reconnects with a short delay. If a server does not support IMAP IDLE, Daymail uses the check interval instead. Turn Instant Mail off in **Settings** to use only the check interval.
- **Notification area and exit:** By default, the close button hides Daymail to the notification area and the app keeps running. Turn this off in **Settings** to make the close button quit Daymail. **Empty Trash When Daymail Quits** and **Empty Spam When Daymail Quits** are separate settings, and both are off by default. When either is on, Daymail deletes all messages in that folder for every connected account when you quit, waits up to about 12 seconds in total, and then quits even if a server does not answer. Accounts without that folder or with an empty folder are skipped.
- **Mail sync window:** Daymail syncs the messages that fall inside the download range chosen in **Settings** (default: last 1 month). **All Emails** downloads every message in each enabled folder. A later sync updates the cached list to match the selected range, so messages found by search outside that range can be removed from the local cache. The account menu unread count is the server's total unseen Inbox count. Read, move, and delete actions adjust the stored count, and each sync refreshes it from the server.
- **Calendar sync window:** repeating events are expanded from 365 days before today to 730 days after today.
- **Folders:** Daymail uses the server's special-use folders when available, and otherwise matches folders by name. Archive, Sent, and Drafts are created on the server when a message needs them. Trash must exist on the server. The **Folders** settings of an account limit local sync to the folders you choose for each account. Inbox always stays in sync. A folder you turn off is not downloaded, its local cached messages and sync history are deleted, and it is hidden from the folder list and Move menus. Mail on the server is not changed. If a custom child folder is on, its parent folder also stays visible and in sync so the folder tree keeps its shape.
- **Sending:** After a successful SMTP send, a copy is saved to the Sent folder on the server. If that copy cannot be saved, the message is still sent and a warning is shown.
- **OAuth tokens:** Access tokens are refreshed in the main process before they expire. If a provider revokes the sign-in or the refresh token is no longer valid, Daymail shows an error and asks you to sign in again in Account Settings.
- **TLS:** Certificate checks are on by default. Unencrypted IMAP and SMTP are not supported. Ports without SSL/TLS use mandatory STARTTLS on both IMAP and SMTP.
- **Attachments:** All files in one message can be up to 20 MB together. Open **Settings → Writing → Maximum Attachment Size** to choose 5, 10, 20, 25, 50, or 100 MB. Your mail server and the server of the recipient have their own limits, and Daymail says so when your server refuses a message because of its size. Daymail enforces its limit in the app window and again before it sends a message or saves a draft. Attachments in received messages are downloaded from the server when you open the file.
- **Search:** Search checks the messages saved on this PC and then asks the IMAP server. The server search covers all folders except Spam and Trash, including messages outside the synced window. Daymail downloads up to 60 matching messages that are not saved yet and keeps them in the account cache. If the server cannot be reached, Daymail shows the saved matches and a note that the server search failed.
- **Repeating events:** If you edit or delete one occurrence of a repeating event, Daymail saves that change as a single changed occurrence (`RECURRENCE-ID`) or an excluded date (`EXDATE`) on the server. Choose **All Events in Series** in the event editor to edit or delete the whole series. To move one occurrence to another calendar, keep **This Event** selected and pick the other calendar; Daymail adds an excluded date to the old series and saves a separate event in the new calendar. Changing the date or time of a whole series shifts the series by that amount and keeps its repeat rule; existing changed occurrences keep their own times. The shift keeps the event's time zone and its local clock time across daylight-saving changes. Overrides keep their own times when you edit the whole series.
- **All-day events:** Multi-day all-day events show on every day from the start date to the last day, in Month, Week, Agenda, and the mini calendar. The event editor has a **Last Day** field for all-day events, and Daymail saves the day after it as the exclusive end date (`DTEND`).
- **Time zones:** New timed events are saved in UTC. When you edit an existing event, Daymail keeps its original time zone.
- **Browser pages:** Server sync runs in the Windows desktop app. If the web build is opened in a browser, it shows a notice and does not show any mail or data.

## Run from source

Requirements: Node.js 20 or newer and npm.

```bash
npm install
```

Start the desktop app in development mode (Vite plus Electron):

```bash
npm run dev:desktop
```

Start the browser preview on port 3000 (shows a notice only; server sync needs the desktop app):

```bash
npm run dev
```

Create a production build (typecheck plus Vite bundle into `dist/`):

```bash
npm run build
```

Run all checks with the build. This runs the typecheck and Vite build, the focused OAuth token refresh check, and the saved regression suite:

```bash
npm test
```

Run only the checks for failures that could lose or leak data (refused server changes, damaged files, removed accounts, forged sign-in responses, and blocked remote images):

```bash
npm run test:reliability
```

Run only the saved regression suite:

```bash
npm run test:regression
```

The regression suite starts local IMAP, SMTP, and CalDAV servers on `127.0.0.1` with random ports. The local CalDAV server also serves CardDAV address books. It uses a temporary data folder and covers migration from the old single-account file, account switching, mail and calendar sync, sending mail, disconnect, OAuth token refresh, repeating series date/time shifts across time zones and daylight-saving changes, series edit and delete, moving one occurrence to another calendar, multi-day all-day expansion, saved settings, manual Empty Trash and Empty Spam (including cached mail cleanup and folder roles), Empty Trash and Spam on quit for all accounts (separate settings, both on, cached mail removal, and missing folders), moving messages to Spam and back (including several checked Spam messages back to Inbox at once), creating top-level and nested mail folders (server CREATE checks, invalid names, duplicate names, and missing parents), renaming folders with child folders and cached mail (server RENAME, saved favourites, sync folders, and rule links following the change, and message source still readable), moving folders to the top level and under another folder (saved links following, server state, and blocking moves into the folder itself or its current parent), deleting empty custom folders (server DELETE, blocking folders with messages or child folders, saved favourite, rule, and sync folder cleanup, and limited sync folder cleanup), new folders joining a limited sync folder list, reading raw message source (including after a folder move and for a missing message), moving messages to a custom folder and between two accounts with Undo on the server, background sync across two accounts, active-account persistence after a real restart in a fresh Electron process, `mailto:` link parsing with Windows mail app registration entries, background new-mail notification text, click handling, hidden-window delivery, read-mail filtering, and no repeat notifications, tray and taskbar unread badges (counts, tooltips, menu labels, Windows overlay icons, macOS Dock badge, and icon assets), saved accent colour settings, the reply-in-new-window setting (default off, saved on, and invalid fallback), the folder email count setting (default off, saved on, and invalid fallback), the starred emails setting (default off, saved on, and invalid fallback), date and time format settings (defaults, saved values, invalid fallback, all 12 date formats with all 4 time formats saved, and formatted calendar reminders), Windows startup registration (default off, saved on, packaged and development paths, removal, and Windows-only behavior), Desktop shortcut creation and update options, hidden email view and compose button settings (empty defaults, saved lists, known ids only, and invalid fallback), folder count pills from full server totals including mail outside the download range and custom folders, saved counts for Starred, and server total updates after moves, sending and saving drafts with an explicit account while another account is active, configurable mail check interval, Instant Mail off behavior, IMAP IDLE live push, per-account Instant Mail status including servers without IMAP push, per-account mail folder role choices, per-account sync folder choices (including cache cleanup, Inbox always on, and reset to all folders), mail download history settings (default one month, 2, 3, and 6 month ranges, All Emails, invalid fallback, date-based downloading, older mail staying on the server, cache cleanup on a shorter range, and no false new-mail alerts when the range grows), per-account email signatures (save, plain text and HTML formats, switching format, line breaks, limits, clear, and keep on account edit), per-account favourite folders (standard and custom folders, de-duplication, clear, keep on account edit, and no change to sync), per-account email rules (From, Subject, and To match, first rule wins, editing rules in place, reordering rules and running them in the saved order, move new Inbox mail on the server and in cache, keep old mail, missing target folder, clear rules, keep on account edit), per-account out-of-office replies (one reply per sender, subject and message, plain text and HTML formats with both parts sent, preview-ready HTML, Auto-Submitted and In-Reply-To headers, skip old mail, automated mail, own address, and no-reply addresses, start and end day limits, reset when turned off, background sync, validation, clear, and keep on account edit), email list preview line settings (default 2, saved 3, saved 0 to hide, invalid fallback), editing and removing accounts that are not in use, nested folder parent links including folders under Inbox, calendar reminders (VALARM read and write, edit, clear, series and single-occurrence updates, all-day timing, due and grace checks, no repeats, saved shown reminders per account across restarts, notification text and click handling, and a background timer with mail checks off), per-server sign-in details for IMAP, SMTP, CalDAV, and CardDAV (different usernames and passwords, wrong server password rejection, empty fields falling back to the account email and password, encrypted password storage, hidden public passwords, preserving saved server passwords on account edit, and clearing them back to the shared login), CardDAV address book connections (connection test detail, wrong password rejection, vCard parsing with folded lines and structured names, duplicate email removal, multiple address books, cache updates after server changes, invalid address rejection, and cache cleanup on disconnect), and Google and Microsoft sign-in address books (Google CardDAV contacts with a Bearer token and CardDAV scope, Microsoft Graph contacts with Contacts.Read, paging, contact folders, duplicate removal, broken folders, missing permission message, and stored contacts cache). No real mail or calendar account is used. On a Linux machine without a screen, run Electron under Xvfb or another virtual display.

Run the focused OAuth token refresh check alone (two accounts refresh at the same time; the Google token answers are stubbed):

```bash
npm run test:oauth-refresh
```

Build and open the Electron app from the production bundle:

```bash
npm run start
```

## Build the Windows app

The Electron shell and `electron-builder` configuration are included. The Windows target is an x64 NSIS installer with a per-user install, optional install directory, desktop shortcut, and Start menu shortcut. The installer registers Daymail as a Windows mail app and a `mailto:` handler. Windows still requires the user to select the default mail app: open Daymail **Settings** and select **Set Daymail as Default**, then choose Daymail under Mail in Windows Default apps.

On Windows (or Linux with Wine installed):

```bash
npm run dist:win
```

The installer is written to `release/Daymail-Setup-1.0.0.exe`. An unpacked app is also created under `release/win-unpacked/`.

`release/win-unpacked/Daymail.exe` runs without an installation. It does not create a Desktop shortcut by itself. Use **Settings → General → Create Shortcut** in the Windows app.

Notes:
- Build on Windows for the most reliable result. On Linux, Wine is required to build the NSIS installer.
- The packaging step writes an unpacked Windows app to `release/win-unpacked/` before the installer step.
- The installer is not code-signed. Windows SmartScreen can show a warning until you sign it with your own certificate.
- The unpacked app registers Daymail as a mail app for the current user when Daymail starts. Use **Settings → General → Set Daymail as Default** to open Windows Default apps and choose Daymail under Mail.
- Windows does not let apps set themselves as the default mail app without the user's choice. The Daymail installer and app add Daymail to the Windows mail app list and register the `mailto:` handler.
- `npm run dist:dir` creates an unpacked app for the current platform.

## Publish on the Microsoft Store

Push a version tag such as `v1.0.0`. The release workflow in GitHub Actions then builds the package for Partner Center. [RELEASE.md](RELEASE.md) has the one-time setup and all steps. [STORE-LISTING.md](STORE-LISTING.md) has the listing text, and [PRIVACY.md](PRIVACY.md) is the privacy policy.

## Project layout

```text
electron/            Electron main process, preload bridge, and server services
  main.cjs           Window setup, notification area icon, and app lifecycle
  mailto.cjs         Mailto link parsing and Windows mail app registration
  startup.cjs        Start with Windows and the Desktop shortcut
  preload.cjs        Safe IPC bridge exposed as window.daymail
  ipc-handlers.cjs   IPC channel handlers
  account-store.cjs  Encrypted account list and per-account cache storage
  settings-store.cjs Saved app settings
  quit-actions.cjs   Empty Trash and Spam on exit for all accounts
  account-config.cjs Account input validation
  oauth-client.cjs   OAuth 2.0 + PKCE helpers and loopback sign-in (no Electron dependency)
  oauth-service.cjs  OAuth app settings, browser sign-in, token refresh
  background-sync.cjs Mail check timer, reminder timer, IMAP push watchers, and notifications
  calendar-reminders.cjs Calendar reminder timing and due checks
  calendar-notifications.cjs Calendar reminder notification text
  mail-notifications.cjs New-mail notification text
  notifications.cjs  Shows a Windows notification for mail and calendar
  tray-status.cjs    Unread count on the notification area icon and the taskbar
  spell-check.cjs    Spell check language, and the right-click menu for text
  imap-idle.cjs      Live IMAP IDLE Inbox watcher with reconnect
  mail-service.cjs   IMAP sync, SMTP send, auto-reply send, drafts, flags, moves, attachments
  outbox.cjs         Messages that wait for Undo Send
  out-of-office.cjs  Out-of-office auto-reply checks and sent-sender state
  caldav-service.cjs CalDAV sync, ICS parsing, event and calendar writes
  carddav-service.cjs CardDAV, Google, and Microsoft address book sync
  html-text.cjs      Conversion between HTML and plain text
  event-deletes.cjs  Deleted events that wait for Undo
  errors.cjs         Friendly, redacted error messages
src/                 React app
  components/        Mail, calendar, compose, onboarding, modal, toast UI
  data/              Folder labels, accent colour options, email list preview, sync, and calendar color options
  lib/               Date helpers, calendar layout, compose helpers, sanitization, utilities
  ComposeWindow.tsx  Separate Reply and Reply All window
  styles/            Base, sidebar, mail, calendar, overlay, welcome, responsive CSS
build/               App icons, Windows installer resources, and Store package assets
scripts/             Icon drawing, Microsoft Store package build, and install checks
store/               Logo for the Store listing
.github/             Windows CI, Store release, and workflow maintenance
test/                Regression and reliability suites, local test servers, and test fixtures
```

## Security

Report a security problem in private, not in a public issue. [SECURITY.md](SECURITY.md) explains how.

## Support Daymail

Donations through [GitHub Sponsors](https://github.com/sponsors/daygle) are optional and unlock nothing.

## Tech stack

- Electron 45
- React 19
- TypeScript 7
- Vite 8
- date-fns
- DOMPurify
- lucide-react
- electron-builder 26
- imapflow (IMAP client)
- nodemailer (SMTP client)
- mailparser (MIME parsing)
- ical.js (iCalendar parsing and recurrence)
- tsdav (CalDAV client)
