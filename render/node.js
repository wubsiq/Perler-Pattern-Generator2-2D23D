/* =============================================================
 * render/node.js —— 解码层（Node 专用）
 *
 * 只干一件事：文件 → { width, height, data: RGBA }。
 * 画图不在这里 —— 出图统一走 render/sheet.js（复用网页的 renderChart）。
 *
 * 换到 Cloudflare Workers 时只需要替换本文件（纯 JS 解码），
 * core 和 sheet 的算法一行不用改。
 * ============================================================= */

'use strict';

const fs = require('fs');
const { createCanvas, loadImage } = require('@napi-rs/canvas');

const MAX_SOURCE_EDGE = 3200;   // 和网页 adoptImage 一致：源图长边上限

/**
 * 读图 → RGBA。
 * 超过 3200px 长边先缩（和网页同一条规则），避免几千万像素把内存吃掉。
 */
async function decodeImage(file) {
    const img = await loadImage(fs.readFileSync(file));
    let w = img.width;
    let h = img.height;

    const scale = Math.min(1, MAX_SOURCE_EDGE / Math.max(w, h));
    if (scale >= 1 && w && h) {
        const c = createCanvas(w, h);
        const ctx = c.getContext('2d');
        // 1:1 搬图必须关掉平滑。踩过的坑：imageSmoothingQuality='high' 时
        // Skia 即使同尺寸也会走一遍高级滤波，边缘会往内渗 1px（实测 320×240
        // 的测试图有 3120 个像素被改），和浏览器解码结果就对不上了。
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(img, 0, 0);
        const id = ctx.getImageData(0, 0, w, h);
        return { width: w, height: h, data: id.data };
    }

    w = Math.max(1, Math.round(w * scale));
    h = Math.max(1, Math.round(h * scale));
    const c = createCanvas(w, h);
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    const id = ctx.getImageData(0, 0, w, h);
    return { width: w, height: h, data: id.data };
}

module.exports = { decodeImage, MAX_SOURCE_EDGE };
