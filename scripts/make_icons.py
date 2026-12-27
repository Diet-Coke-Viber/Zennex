"""Generate Zennex app icons (Tauri + extension) with PIL."""
from PIL import Image, ImageDraw, ImageFont
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

def gradient(size, top=(124, 58, 237), mid=(217, 70, 239), bottom=(6, 182, 212)):
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * size)
            if t < 0.5:
                k = t * 2
                c = tuple(int(top[i] + (mid[i] - top[i]) * k) for i in range(3))
            else:
                k = (t - 0.5) * 2
                c = tuple(int(mid[i] + (bottom[i] - mid[i]) * k) for i in range(3))
            px[x, y] = c
    return img.convert("RGBA")

def rounded(img, radius_frac=0.22):
    size = img.size[0]
    mask = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(mask)
    d.rounded_rectangle([0, 0, size, size], radius=int(size * radius_frac), fill=255)
    img.putalpha(mask)
    return img

def make(size):
    img = rounded(gradient(size))
    d = ImageDraw.Draw(img)
    font_path = r"C:\Windows\Fonts\arialbd.ttf"
    font = ImageFont.truetype(font_path, int(size * 0.62))
    text = "Z"
    bbox = d.textbbox((0, 0), text, font=font)
    tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
    d.text(((size - tw) / 2 - bbox[0], (size - th) / 2 - bbox[1]), text, font=font, fill=(255, 255, 255, 255))
    return img

tauri_icons = ROOT / "src-tauri" / "icons"
tauri_icons.mkdir(parents=True, exist_ok=True)
icon512 = make(512)
icon512.save(tauri_icons / "icon.png")
icon512.save(tauri_icons / "icon.ico", sizes=[(16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])

ext_icons = ROOT / "extension" / "public" / "icons"
ext_icons.mkdir(parents=True, exist_ok=True)
make(128).save(ext_icons / "icon128.png")

print("icons written:", tauri_icons / "icon.png", tauri_icons / "icon.ico", ext_icons / "icon128.png")
