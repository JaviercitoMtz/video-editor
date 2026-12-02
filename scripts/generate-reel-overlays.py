"""Generate the four transparent stills used by the Clip Studio importer.

Requires Pillow. Uses the geometry and PRNG of the Clip Studio reel template.
"""
import math
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1] / "resources" / "clip-studio"
W, H = 1080, 1920
MASK = (1 << 32) - 1


def mulberry32(seed):
    while True:
        seed = (seed + 0x6D2B79F5) & MASK
        t = ((seed ^ (seed >> 15)) * (1 | seed)) & MASK
        t = ((t + ((t ^ (t >> 7)) * (61 | t))) ^ t) & MASK
        yield (t ^ (t >> 14)) / (1 << 32)


def speed_lines():
    random = mulberry32(7)
    aa = 2
    for phase in range(3):
        image = Image.new("RGBA", (W * aa, H * aa))
        draw = ImageDraw.Draw(image)
        for _ in range(34):
            angle = next(random) * math.tau
            dx, dy = math.cos(angle), math.sin(angle)
            inner = 0.78 + next(random) * 0.22
            tip = ((1 + dx * inner) * W / 2, (1 + dy * inner) * H / 2)
            outer = ((1 + dx * 1.6) * W / 2, (1 + dy * 1.6) * H / 2)
            width = 6 + next(random) * 14
            px, py = -dy * width, dx * width
            alpha = round(round(0.65 + next(random) * 0.35, 2) * 255)
            polygon = [tip, (outer[0] + px, outer[1] + py), (outer[0] - px, outer[1] - py)]
            # Composite rather than overwrite translucent polygon crossings.
            overlay = Image.new("RGBA", image.size)
            draw = ImageDraw.Draw(overlay)
            draw.polygon([(x * aa, y * aa) for x, y in polygon], fill=(255, 255, 255, alpha))
            image.alpha_composite(overlay)
        image.resize((W, H), Image.Resampling.LANCZOS).save(ROOT / f"speed-lines-{phase}.png", optimize=True)


def vignette():
    def ramp(value):
        return max(0, min(1, value))

    data = bytearray(W * H)
    x2 = [(((x + 0.5) / W - 0.5) / 0.62) ** 2 for x in range(W)]
    for y in range(H):
        y2 = (((y + 0.5) / H - 0.5) / 0.48) ** 2
        for x, dx in enumerate(x2):
            radius = math.sqrt(dx + y2)
            alpha = 0.55 * ramp((radius - 0.35) / 0.35) + 0.37 * ramp((radius - 0.7) / 0.30)
            data[y * W + x] = round(alpha * 255)
    image = Image.new("RGBA", (W, H))
    image.putalpha(Image.frombytes("L", image.size, bytes(data)))
    image.save(ROOT / "vignette.png", optimize=True)


if __name__ == "__main__":
    ROOT.mkdir(parents=True, exist_ok=True)
    speed_lines()
    vignette()
