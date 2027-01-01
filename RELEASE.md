# Releasing Daymail on the Microsoft Store

The [`Release Windows Application`](.github/workflows/release-windows.yml) workflow builds the file to upload. It starts when you push a tag such as `v1.0.0`. The tag sets the version of the app and the package.

You do not need a code-signing certificate. Partner Center accepts the unsigned package, and the Store signs it.

## One-time setup

1. Create a [Partner Center](https://partner.microsoft.com/dashboard) developer account and reserve the app name.
2. Open **Product management → Product identity** for the app.
3. In this GitHub repository, open **Settings → Secrets and variables → Actions → Variables**. Add these three **variables** (not secrets):

   | Variable | Value in Partner Center |
   |---|---|
   | `STORE_APP_NAME` | **Package/Identity/Name**, for example `daygle.Daymail`. This is not the app name on its own. |
   | `STORE_PUBLISHER` | **Package/Identity/Publisher**, which starts with `CN=` |
   | `STORE_PUBLISHER_DISPLAY_NAME` | **Package/Properties/PublisherDisplayName**, for example `daygle` |

   Partner Center refuses a package when one of them is different. The workflow stops if one is missing, and it compares all three with the finished package.

## For each release

1. Make sure **Windows CI** is green on `main`.
2. Push a new version tag. The first number must be 1 or more, and each release needs a higher version than the last one:

   ```bash
   git tag v1.0.0
   git push origin v1.0.0
   ```

3. Download the **Daymail-StoreUpload** artifact from the workflow run and unzip it once. Upload `Daymail-StoreUpload.msixupload` in Partner Center under **Packages**.
4. Fill in the listing with the text in [STORE-LISTING.md](STORE-LISTING.md) and submit it for certification.

To build the package on your own Windows PC, install the Windows SDK, set the three variables in the terminal, and run `npm run dist:store`.

## The `runFullTrust` question

Every Electron app needs the `runFullTrust` capability, and Partner Center asks for a reason. You can paste this text:

> Daymail is a desktop mail and calendar app built with Electron. Electron apps are Win32 desktop programs, so they need runFullTrust to start from an MSIX package. Daymail uses it to run its own process, show a notification area icon, and save its mail cache and settings in the app data folder of the user. It does not ask for administrator rights, install other software, or download and run code.

## Notes for certification

The reviewer needs a mail account to test the app. Create an account for this on a mail server that accepts a password over IMAP and SMTP. Put the address, the password, and the server names in **Notes for certification**. Do not put them in this repository.

Add this text about the **Donate** button as well:

> Settings → About has an optional Donate button. It opens GitHub Sponsors (https://github.com/sponsors/daygle) in the web browser, and GitHub handles the payment there. A donation unlocks nothing, and the app does not ask for or receive payment details.

## How the Store app differs from the installer

| | Microsoft Store | `Daymail-Setup` installer |
|---|---|---|
| Updates | The Store installs them | Install the new version yourself |
| Start with Windows | In the Windows startup apps list. **Settings → General** has a button that opens it | A checkbox in **Settings → General** |
| `mailto:` links | Registered by the package | Registered by the installer and the app |
| Desktop shortcut | Not available | **Settings → General** |
| App data | Removed when you uninstall the app | Stays in `%APPDATA%\Daymail` |

The two versions do not share their data. Connect your accounts again when you change from one to the other.
