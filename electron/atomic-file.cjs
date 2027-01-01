'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/**
 * Write a file without leaving a hand-written or empty file on a crash.
 * The data goes to a private temporary file in the same folder, is flushed,
 * then replaces the target with one rename. With `backup`, the previous file
 * is copied to `<file>.bak` before the rename so a parse failure can fall back.
 */
function writeFileAtomic(filePath, data, options = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const mode = options.mode === undefined ? 0o600 : options.mode;
  const backup = Boolean(options.backup);
  const temp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  let fd = null;
  try {
    if (backup && fs.existsSync(filePath)) {
      try {
        fs.copyFileSync(filePath, `${filePath}.bak`);
      } catch {
        // A missing backup must not stop the new write.
      }
    }
    fd = fs.openSync(temp, 'w', mode);
    fs.writeFileSync(fd, data, options.encoding ? { encoding: options.encoding } : undefined);
    try {
      fs.fsyncSync(fd);
    } catch {
      // Some file systems do not support fsync. The rename still protects the file.
    }
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temp, filePath);
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors after a failed write.
      }
    }
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
    throw error;
  }
}

async function writeFileAtomicAsync(filePath, data, options = {}) {
  const dir = path.dirname(filePath);
  await fs.promises.mkdir(dir, { recursive: true });
  const mode = options.mode === undefined ? 0o600 : options.mode;
  const backup = Boolean(options.backup);
  const temp = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  let handle = null;
  try {
    if (backup && fs.existsSync(filePath)) {
      try {
        await fs.promises.copyFile(filePath, `${filePath}.bak`);
      } catch {
        // A missing backup must not stop the new write.
      }
    }
    handle = await fs.promises.open(temp, 'w', mode);
    await handle.writeFile(data, options.encoding ? { encoding: options.encoding } : undefined);
    try {
      await handle.sync();
    } catch {
      // Some file systems do not support fsync. The rename still protects the file.
    }
    await handle.close();
    handle = null;
    await fs.promises.rename(temp, filePath);
  } catch (error) {
    if (handle !== null) {
      try {
        await handle.close();
      } catch {
        // Ignore close errors after a failed write.
      }
    }
    try {
      await fs.promises.rm(temp, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
    throw error;
  }
}

module.exports = { writeFileAtomic, writeFileAtomicAsync };
