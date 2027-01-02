/**
 * Draw every Daymail icon from the logo in this file: the app icon, the tray
 * icons, the taskbar badges, the Store tiles, and the SVG that the app shows.
 *
 * Run after a logo change:  npm run icons
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const ROOT = path.join(__dirname, '..');

const BLUE = { from: '#5B8BFF', to: '#2746C4', flap: '#2F57DF' };
// New mail turns the whole icon orange, like the sun in the logo.
const ORANGE = { from: '#FFB054', to: '#EE4B2B', flap: '#EE5A30' };

// An envelope with the sun rising behind it. Small sizes get a larger and
// simpler drawing, because thin lines disappear there.
const LARGE = `<circle cx="256" cy="200" r="98" fill="SUN"/>
  <rect x="76" y="198" width="360" height="226" rx="46" fill="#fff"/>
  <path d="M108 232L228 322a46 46 0 0 0 56 0L404 232" fill="none" stroke="FLAP" stroke-width="30" stroke-linecap="round" stroke-linejoin="round"/>`;
const SMALL = `<circle cx="256" cy="200" r="122" fill="SUN"/>
  <rect x="44" y="206" width="424" height="250" rx="48" fill="#fff"/>
  <path d="M84 250L256 366L428 250" fill="none" stroke="FLAP" stroke-width="50" stroke-linecap="round" stroke-linejoin="round"/>`;

function logo({ small = false, colors = BLUE, dot = false } = {}) {
  const sun = colors === BLUE ? 'url(#sun)' : '#FFF0C9';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${colors.from}"/>
      <stop offset="1" stop-color="${colors.to}"/>
    </linearGradient>
    <linearGradient id="sun" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#FFCB5C"/>
      <stop offset="1" stop-color="#FF8A3D"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="${small ? 104 : 116}" fill="url(#sky)"/>
  ${(small ? SMALL : LARGE).replace('SUN', sun).replace('FLAP', colors.flap)}${
    dot
      ? '\n  <circle cx="382" cy="130" r="130" fill="#fff"/><circle cx="382" cy="130" r="98" fill="#E5202B"/>'
      : ''
  }
</svg>
`;
}

function badge(text) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
  <circle cx="16" cy="16" r="16" fill="#fff"/><circle cx="16" cy="16" r="14.5" fill="#E5202B"/>
  <text x="16" y="${text.length > 1 ? 22 : 24}" text-anchor="middle" fill="#fff" font-family="Manrope" font-weight="800" font-size="${text.length > 1 ? 17 : 23}" letter-spacing="-0.5">${text}</text>
</svg>`;
}

/** An icon file. Sizes below 256 use the plain bitmap format that every Windows tool reads. */
function ico(images) {
  const blocks = images.map(({ size, png, rgba }) => {
    if (size >= 256) return png;
    const maskRow = Math.ceil(size / 32) * 4;
    const block = Buffer.alloc(40 + size * size * 4 + maskRow * size);
    block.writeUInt32LE(40, 0);
    block.writeInt32LE(size, 4);
    block.writeInt32LE(size * 2, 8);
    block.writeUInt16LE(1, 12);
    block.writeUInt16LE(32, 14);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const from = (y * size + x) * 4;
        const to = 40 + ((size - 1 - y) * size + x) * 4;
        block[to] = rgba[from + 2];
        block[to + 1] = rgba[from + 1];
        block[to + 2] = rgba[from];
        block[to + 3] = rgba[from + 3];
        if (rgba[from + 3] === 0) {
          block[40 + size * size * 4 + (size - 1 - y) * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
        }
      }
    }
    return block;
  });
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size }, index) => {
    const at = 6 + 16 * index;
    header[at] = size % 256;
    header[at + 1] = size % 256;
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(blocks[index].length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += blocks[index].length;
  });
  return Buffer.concat([header, ...blocks]);
}

async function main() {
  await app.whenReady();
  const win = new BrowserWindow({ show: false });
  await win.loadURL('about:blank');
  const fontFile = path.join(
    path.dirname(require.resolve('@fontsource-variable/manrope/package.json')),
    'files',
    'manrope-latin-wght-normal.woff2',
  );
  const font = `data:font/woff2;base64,${fs.readFileSync(fontFile).toString('base64')}`;

  /** Draw an SVG in the center of a transparent image. */
  const draw = async (svg, size, width = size, height = size) => {
    const source = svg.replace(
      /^<svg[^>]*>/,
      `$&<style>@font-face{font-family:Manrope;src:url(${font});font-weight:200 800}</style>`,
    );
    const result = await win.webContents.executeJavaScript(`(async () => {
      const image = new Image();
      image.src = 'data:image/svg+xml;base64,${Buffer.from(source).toString('base64')}';
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = ${width};
      canvas.height = ${height};
      const context = canvas.getContext('2d');
      context.imageSmoothingQuality = 'high';
      context.drawImage(image, ${(width - size) / 2}, ${(height - size) / 2}, ${size}, ${size});
      return {
        png: canvas.toDataURL('image/png').split(',')[1],
        rgba: Array.from(context.getImageData(0, 0, ${width}, ${height}).data),
      };
    })()`);
    return { size, png: Buffer.from(result.png, 'base64'), rgba: result.rgba };
  };
  const write = (file, data) => fs.writeFileSync(path.join(ROOT, file), data);
  const drawLogo = (size, options) => draw(logo({ small: size <= 32, ...options }), size);
  const writeIco = async (file, sizes, options) => {
    const images = [];
    for (const size of sizes) images.push(await drawLogo(size, options));
    write(file, ico(images));
  };

  write('src/assets/logo.svg', logo());
  write('build/icon.png', (await drawLogo(512)).png);
  const appSizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
  await writeIco('build/icon.ico', appSizes);
  await writeIco('build/icon-newmail.ico', appSizes, { colors: ORANGE });

  // Windows picks the size that fits the screen scale. Other systems use the PNG.
  for (const [name, options] of Object.entries({
    'tray-unread': { dot: true },
    'tray-newmail': { dot: true, colors: ORANGE },
  })) {
    const tray = { small: true, ...options };
    await writeIco(`build/${name}.ico`, [16, 20, 24, 32, 40, 48, 256], tray);
    write(`build/${name}.png`, (await drawLogo(64, tray)).png);
  }
  for (const text of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '9+']) {
    write(`build/overlay-${text.replace('+', 'plus')}.png`, (await draw(badge(text), 32)).png);
  }

  // Store tiles: width, height, and logo size at 100 % scale. electron-builder
  // finds these file names on its own.
  for (const [name, [width, height, size]] of Object.entries({
    StoreLogo: [50, 50, 50],
    Square44x44Logo: [44, 44, 44],
    SmallTile: [71, 71, 48],
    Square150x150Logo: [150, 150, 84],
    Wide310x150Logo: [310, 150, 84],
    LargeTile: [310, 310, 150],
    SplashScreen: [620, 300, 150],
  })) {
    write(`build/appx/${name}.png`, (await draw(logo(), size, width, height)).png);
    write(
      `build/appx/${name}.scale-200.png`,
      (await draw(logo(), size * 2, width * 2, height * 2)).png,
    );
  }
  // The taskbar and the Start list use these without a colored plate.
  for (const size of [16, 24, 32, 48, 256]) {
    write(
      `build/appx/Square44x44Logo.targetsize-${size}_altform-unplated.png`,
      (await drawLogo(size)).png,
    );
  }
  write('store/Square300x300AppTileIcon.png', (await drawLogo(300)).png);
}

main().then(
  () => app.exit(0),
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
