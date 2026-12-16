#!/usr/bin/env python3
"""空态插图的深色版（DESIGN「标志与插图 › 图像」，#472）：由浅色版 src/assets/empty-*.png 换色得到，写到同目录的 empty-*-dark.png。

浅色版是黑猫 + 白底黑线的文件夹（2x 资源）。深色外观里白底文件夹是机面上一块纯白，所以换色：
- 猫（粗的那一团黑，连同被它围住的眼白）原样：深色里仍是黑猫、白眼；外面描一圈 2px（显示 1px）轮廓光 `--cat-rim`
  （深色 `ink-faint`），原来由 CSS 的 drop-shadow 画，现在画进图里，只描猫、不描文件夹
- 其余（文件夹的线与底、地线、胡须、插头）按明暗反过来铺在两色之间：白底 → 深色机面 `face`，黑线 → 深色 `ink-mute`
  （同官网下载区插图「深色降到 ink-mute 线、底用页面底色」）；透明度不变

用法：python3 scripts/empty-art-dark.py（要 numpy、scipy、Pillow）。改了浅色版就重跑一次。
"""

from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

ASSETS = Path(__file__).resolve().parent.parent / "src" / "assets"
FACE = np.array([0x1B, 0x1B, 0x1A], dtype=float)  # 深色 face
LINE = np.array([0xB5, 0xB4, 0xAD], dtype=float)  # 深色 ink-mute
RIM = np.array([0x94, 0x93, 0x8C], dtype=float)  # 深色 ink-faint（--cat-rim）


def disk(r: int) -> np.ndarray:
    y, x = np.ogrid[-r : r + 1, -r : r + 1]
    return x * x + y * y <= r * r


def over(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    """a 叠在 b 上（非预乘 RGBA，0–255）"""
    aa, ba = a[..., 3:] / 255.0, b[..., 3:] / 255.0
    oa = aa + ba * (1 - aa)
    rgb = (a[..., :3] * aa + b[..., :3] * ba * (1 - aa)) / np.where(oa > 0, oa, 1)
    return np.concatenate([rgb, oa * 255], axis=-1)


def darken(src: Path, dst: Path) -> None:
    im = np.asarray(Image.open(src).convert("RGBA")).astype(float)
    rgb, alpha = im[..., :3], im[..., 3]
    lum = rgb.mean(axis=2)
    seen = alpha > 0

    # 猫：粗的黑团（文件夹的线细，开运算后消失），补回边缘，填上被它围住的眼白
    dark = (alpha >= 128) & (lum < 90)
    body = ndimage.binary_opening(dark, structure=disk(3))
    core = ndimage.binary_dilation(body, structure=disk(3))
    filled = ndimage.binary_fill_holes(core)
    white = (alpha >= 128) & (lum >= 200)
    labels, count = ndimage.label(white)
    eyes = np.zeros_like(white)
    for i in range(1, count + 1):
        part = labels == i
        area = part.sum()
        if not 40 <= area < 2500 or (part & filled).sum() < 0.4 * area:
            continue
        # 眼白：一大半在猫里、被黑瞳孔咬掉一口（闭运算补回的那一口是黑的）；尾巴卷里、腿间漏出的白底没有这一口，按底处理
        closed = ndimage.binary_closing(np.pad(part, 12), structure=disk(8))[12:-12, 12:-12]
        if (closed & ~part & dark).sum() >= 0.08 * area:
            eyes |= part
    cat = seen & ((filled & (lum < 200) & ~white) | eyes)

    # 其余：按明暗铺在机面与线色之间，透明度不变
    t = (1 - lum / 255.0)[..., None]
    rest = np.zeros_like(im)
    rest[..., :3] = FACE + t * (LINE - FACE)
    rest[..., 3] = np.where(seen & ~cat, alpha, 0)
    # 轮廓光：猫外一圈 2px（显示 1px），边缘抗锯齿；叠在文件夹上、垫在猫下面
    away = ndimage.distance_transform_edt(~(cat & (alpha >= 128)))
    rim = np.zeros_like(im)
    rim[..., :3] = RIM
    rim[..., 3] = np.clip(2.5 - away, 0, 1) * 255
    # 猫原样，叠在最上面
    top = np.where(cat[..., None], im, 0)
    out = over(top, over(rim, rest))
    Image.fromarray(out.round().clip(0, 255).astype(np.uint8)).save(dst, optimize=True)


def main() -> None:
    for src in sorted(ASSETS.glob("empty-*.png")):
        if src.stem.endswith("-dark"):
            continue
        dst = src.with_name(f"{src.stem}-dark.png")
        darken(src, dst)
        print(dst.relative_to(ASSETS.parent.parent))


if __name__ == "__main__":
    main()
