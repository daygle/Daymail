/**
 * Build the Microsoft Store upload package (x64 and arm64) on Windows.
 *
 *   node scripts/build-store-package.mjs [X.Y.Z]
 *
 * The package identity comes from Partner Center (see RELEASE.md) through
 * STORE_APP_NAME, STORE_PUBLISHER, and STORE_PUBLISHER_DISPLAY_NAME. The version
 * defaults to the one in package.json. Run `npm run build` first.
 *
 * The result is release/store/Daymail-StoreUpload.msixupload. It is not signed,
 * because the Store signs it.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Arch, Platform, build } from 'electron-builder';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUTPUT = path.join(ROOT, 'release', 'store');
const PACKAGES = path.join(OUTPUT, 'packages');
const CHECK = path.join(OUTPUT, 'check');
const ARCHITECTURES = ['x64', 'arm64'];

function fail(message) {
  console.error(`Store package: ${message}`);
  process.exit(1);
}

function requiredVariable(name) {
  const value = (process.env[name] || '').trim();
  if (!value) {
    fail(
      `${name} is not set. Copy it from Partner Center (Product management > Product identity). See RELEASE.md.`,
    );
  }
  return value;
}

/** The newest makeappx.exe of the installed Windows SDKs. */
function findMakeAppx() {
  const kits = path.join(process.env['ProgramFiles(x86)'] || '', 'Windows Kits', '10', 'bin');
  const versions = fs.existsSync(kits)
    ? fs.readdirSync(kits).filter((name) => /^10\./.test(name))
    : [];
  versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  const tool = versions
    .map((version) => path.join(kits, version, 'x64', 'makeappx.exe'))
    .find((file) => fs.existsSync(file));
  return tool || fail('makeappx.exe was not found. Install the Windows SDK.');
}

function run(tool, args) {
  execFileSync(tool, args, { stdio: ['ignore', 'ignore', 'inherit'] });
}

function manifestValue(manifest, pattern, label) {
  const match = manifest.match(pattern);
  if (!match) fail(`the package manifest has no ${label}.`);
  return match[1]
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Read the identity back from the finished package. Partner Center refuses any difference. */
function checkPackage(makeAppx, bundle, expected) {
  const bundleDir = path.join(CHECK, 'bundle');
  run(makeAppx, ['unbundle', '/o', '/p', bundle, '/d', bundleDir]);
  for (const arch of ARCHITECTURES) {
    const file = fs.readdirSync(bundleDir).find((name) => name.endsWith(`-${arch}.msix`));
    if (!file) fail(`the bundle has no ${arch} package.`);
    const packageDir = path.join(CHECK, arch);
    run(makeAppx, ['unpack', '/o', '/p', path.join(bundleDir, file), '/d', packageDir]);
    if (fs.existsSync(path.join(packageDir, 'AppxSignature.p7x'))) {
      fail(`the ${arch} package is signed. The Store needs an unsigned package.`);
    }
    const manifest = fs.readFileSync(path.join(packageDir, 'AppxManifest.xml'), 'utf8');
    const actual = {
      name: manifestValue(manifest, /<Identity[^>]*\sName="([^"]*)"/, 'identity name'),
      publisher: manifestValue(manifest, /<Identity[^>]*\sPublisher="([^"]*)"/, 'publisher'),
      version: manifestValue(manifest, /<Identity[^>]*\sVersion="([^"]*)"/, 'version'),
      architecture: manifestValue(
        manifest,
        /<Identity[^>]*\sProcessorArchitecture="([^"]*)"/,
        'architecture',
      ),
      publisherDisplayName: manifestValue(
        manifest,
        /<PublisherDisplayName>([^<]*)</,
        'publisher display name',
      ),
    };
    for (const [key, value] of Object.entries({ ...expected, architecture: arch })) {
      if (actual[key] !== value) {
        fail(`${key} in the ${arch} package is "${actual[key]}" but must be "${value}".`);
      }
    }
    console.log(`Checked ${arch}:`, actual);
  }
}

if (process.platform !== 'win32') fail('this script needs Windows.');
const packageJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = process.argv[2] || packageJson.version;
if (!/^[1-9]\d*\.\d+\.\d+$/.test(version)) {
  fail(`"${version}" is not a valid version. Use X.Y.Z with X of 1 or more.`);
}
if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) fail('run "npm run build" first.');
const identity = {
  name: requiredVariable('STORE_APP_NAME'),
  publisher: requiredVariable('STORE_PUBLISHER'),
  publisherDisplayName: requiredVariable('STORE_PUBLISHER_DISPLAY_NAME'),
};
const makeAppx = findMakeAppx();
fs.rmSync(OUTPUT, { recursive: true, force: true });

await build({
  projectDir: ROOT,
  targets: Platform.WINDOWS.createTarget('appx', ...ARCHITECTURES.map((name) => Arch[name])),
  publish: 'never',
  // electron-builder adds this to the "build" field of package.json. Repeating a
  // list from there, such as the protocols, would put its items in twice.
  config: {
    directories: { output: OUTPUT },
    extraMetadata: { version },
    appx: {
      identityName: identity.name,
      publisher: identity.publisher,
      publisherDisplayName: identity.publisherDisplayName,
    },
  },
});

fs.mkdirSync(PACKAGES);
for (const name of fs.readdirSync(OUTPUT).filter((file) => file.endsWith('.msix'))) {
  fs.renameSync(path.join(OUTPUT, name), path.join(PACKAGES, name));
}
const uploadDir = path.join(OUTPUT, 'upload');
fs.mkdirSync(uploadDir);
const bundle = path.join(uploadDir, `Daymail-${version}.msixbundle`);
run(makeAppx, ['bundle', '/o', '/bv', `${version}.0`, '/d', PACKAGES, '/p', bundle]);
checkPackage(makeAppx, bundle, { ...identity, version: `${version}.0` });

// An upload package is a ZIP file that holds the bundle. Windows includes this tar.
const zip = path.join(OUTPUT, 'upload.zip');
const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
run(tar, ['-a', '-c', '-f', zip, '-C', uploadDir, path.basename(bundle)]);
const upload = path.join(OUTPUT, 'Daymail-StoreUpload.msixupload');
fs.renameSync(zip, upload);
console.log(`Created ${upload} (${Math.round(fs.statSync(upload).size / 1024 / 1024)} MB).`);
