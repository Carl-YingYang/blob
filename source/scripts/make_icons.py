#!/usr/bin/env python3
"""Generate Blob's icons (app icon + tray icon) with PIL - no external assets.

Run from the project root:  python3 scripts/make_icons.py
Outputs: build/icon.ico, build/icon.png, resources/tray.png, resources/icon.png
"""
from __future__ import annotations

import math
import os

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BUILD = os.path.join(ROOT, "build")
RESOURCES = os.path.join(ROOT, "resources")
os.makedirs(BUILD, exist_ok=True)
os.makedirs(RESOURCES, exist_ok=True)

GRAD_TOP = (157, 144, 255)   # 9D90FF
GRAD_BOT = (106, 89, 230)    # 6A59E6
DARK = (46, 37, 96)          # 2E2560


def make_face(size: int) -> Image.Image:
    """A rounded lavender blob with eyes and a smile, original artwork."""
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    w = size
    # radial-ish vertical gradient background circle
    body = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    bd = ImageDraw.Draw(body)
    for y in range(size):
        t = y / max(1, size - 1)
        color = tuple(int(GRAD_TOP[i] + (GRAD_BOT[i] - GRAD_TOP[i]) * t) for i in range(3)) + (255,)
        bd.line([(0, y), (size, y)], fill=color)
    # blob mask: squircle-ish blob
    mask = Image.new("L", (size, size), 0)
    md = ImageDraw.Draw(mask)
    m = size * 0.06
    md.rounded_rectangle(
        [m, m * 0.9, size - m, size - m * 0.9],
        radius=int(size * 0.44),
        fill=255,
    )
    img.paste(body, (0, 0), mask)

    # eyes
    ex = size * 0.115
    ey = size * 0.42
    er = size * 0.085
    for cx in (size * 0.36, size * 0.64):
        d.ellipse(
            [cx - er, ey - er * 1.12, cx + er, ey + er * 1.12],
            fill=DARK,
        )
        hl = er * 0.34
        d.ellipse(
            [cx + er * 0.22 - hl, ey - er * 0.5 - hl, cx + er * 0.22 + hl, ey - er * 0.5 + hl],
            fill=(255, 255, 255, 255),
        )
    # smile
    sw = size * 0.30
    sh = size * 0.16
    cy = size * 0.66
    points = []
    for i in range(33):
        t = i / 32
        x = size * 0.5 - sw / 2 + sw * t
        y = cy - sh * math.sin(math.pi * t) * 0.9
        points.append((x, y))
    d.line(points, fill=DARK, width=max(2, size // 22), joint="curve")
    return img


def main() -> None:
    face512 = make_face(512)
    face512.save(os.path.join(BUILD, "icon.png"))
    face512.resize((256, 256), Image.LANCZOS).save(os.path.join(BUILD, "icon@256.png"))
    # multi-resolution Windows icon
    sizes = [16, 24, 32, 48, 64, 128, 256]
    imgs = [make_face(s) for s in sizes]
    imgs[-1].save(os.path.join(BUILD, "icon.ico"), sizes=[(s, s) for s in sizes])
    # resources used at runtime by the tray
    tray32 = make_face(32)
    tray32.save(os.path.join(RESOURCES, "tray.png"))
    make_face(64).save(os.path.join(RESOURCES, "tray@2x.png"))
    face512.save(os.path.join(RESOURCES, "icon.png"))
    print("icons written:", BUILD, RESOURCES)


if __name__ == "__main__":
    main()
