"""Derive all Zennex app/extension icons from the provided brand
source icon in assets/brand-source/. The banner source is kept
there for future use but intentionally NOT integrated (owner)."""
from PIL import Image
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC_ICON = ROOT / "assets" / "brand-source" / "zennex-icon-source.png"
SRC_BANNER = ROOT / "assets" / "brand-source" / "zennex-banner-source.png"

icon = Image.open(SRC_ICON).convert("RGB")

# Tauri desktop icons
tauri = ROOT / "src-tauri" / "icons"
tauri.mkdir(parents=True, exist_ok=True)
img512 = icon.resize((512, 512), Image.LANCZOS)
img512.save(tauri / "icon.png")
img512.save(tauri / "icon.ico", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])

# Extension icon
ext = ROOT / "extension" / "public" / "icons"
ext.mkdir(parents=True, exist_ok=True)
icon.resize((128, 128), Image.LANCZOS).save(ext / "icon128.png")

# Web app brand assets (served from app/public/brand/)
web = ROOT / "app" / "public" / "brand"
web.mkdir(parents=True, exist_ok=True)
img512.save(web / "icon.png")
# NOTE: banner intentionally not copied into the app (owner decision).

for p in [tauri / "icon.png", tauri / "icon.ico", ext / "icon128.png", web / "icon.png"]:
    print(p.relative_to(ROOT), p.stat().st_size)
