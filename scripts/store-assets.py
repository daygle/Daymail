"""Create the Microsoft Store tiles and logos from build/icon.png.

Run after an icon change:  pip install Pillow && python scripts/store-assets.py

build/appx/ goes into the Store package. electron-builder finds these file names
on its own. store/ holds the logo for the Partner Center listing.
"""

from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ICON = Image.open(ROOT / "build" / "icon.png").convert("RGBA")
PACKAGE = ROOT / "build" / "appx"


def tile(path, width, height, icon_size):
    """Write a transparent image with the icon in the center."""
    image = Image.new("RGBA", (width, height))
    icon = ICON.resize((icon_size, icon_size), Image.Resampling.LANCZOS)
    image.alpha_composite(icon, ((width - icon_size) // 2, (height - icon_size) // 2))
    image.save(path, optimize=True)


# name: width, height, icon size, all at 100 % scale
TILES = {
    "StoreLogo": (50, 50, 50),
    "Square44x44Logo": (44, 44, 44),
    "SmallTile": (71, 71, 48),
    "Square150x150Logo": (150, 150, 84),
    "Wide310x150Logo": (310, 150, 84),
    "LargeTile": (310, 310, 150),
    "SplashScreen": (620, 300, 150),
}

for name, (width, height, icon) in TILES.items():
    tile(PACKAGE / f"{name}.png", width, height, icon)
    tile(PACKAGE / f"{name}.scale-200.png", width * 2, height * 2, icon * 2)

# The taskbar and the Start list use these without a colored plate.
for size in (16, 24, 32, 48, 256):
    tile(PACKAGE / f"Square44x44Logo.targetsize-{size}_altform-unplated.png", size, size, size)

tile(ROOT / "store" / "Square300x300AppTileIcon.png", 300, 300, 300)
