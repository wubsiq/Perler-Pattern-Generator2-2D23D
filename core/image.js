/* =============================================================
 * core/image.js —— 图像操作（纯 typed array，零 canvas 依赖）
 *
 * 统一的数据形状：{ width, height, data: Uint8ClampedArray(RGBA) }
 * 这样 node-canvas、浏览器 canvas、Cloudflare Workers 里的纯 JS
 * 解码器都能喂进来，core 不需要知道图是从哪来的。
 * ============================================================= */

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.__coreDefine('image', factory);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** 裁切（rect 为归一化坐标，和网页的 S.crop 同口径） */
function crop(img, rect) {
    const x = clamp(Math.round(rect.x * img.width), 0, img.width - 1);
    const y = clamp(Math.round(rect.y * img.height), 0, img.height - 1);
    const w = clamp(Math.round(rect.w * img.width), 1, img.width - x);
    const h = clamp(Math.round(rect.h * img.height), 1, img.height - y);

    const out = new Uint8ClampedArray(w * h * 4);
    for (let row = 0; row < h; row++) {
        const srcStart = ((y + row) * img.width + x) * 4;
        out.set(img.data.subarray(srcStart, srcStart + w * 4), row * w * 4);
    }
    return { width: w, height: h, data: out };
}

/**
 * 面积平均缩放（纯 JS）。
 * 网页那边是 ctx.drawImage 缩小，浏览器用双线性；这里用盒式平均，
 * 只在「手机直出大图缩到 700px 做边缘检测」这种场景用，
 * 目的是判背景色，不需要像素级还原。
 */
function resampleBox(img, w, h) {
    const out = new Uint8ClampedArray(w * h * 4);
    const sx = img.width / w;
    const sy = img.height / h;

    for (let y = 0; y < h; y++) {
        const y0 = Math.floor(y * sy);
        const y1 = Math.max(y0 + 1, Math.min(img.height, Math.floor((y + 1) * sy)));
        for (let x = 0; x < w; x++) {
            const x0 = Math.floor(x * sx);
            const x1 = Math.max(x0 + 1, Math.min(img.width, Math.floor((x + 1) * sx)));

            let r = 0, g = 0, b = 0, a = 0, n = 0;
            for (let yy = y0; yy < y1; yy++) {
                let i = (yy * img.width + x0) * 4;
                for (let xx = x0; xx < x1; xx++) {
                    r += img.data[i]; g += img.data[i + 1]; b += img.data[i + 2]; a += img.data[i + 3];
                    i += 4; n++;
                }
            }
            const o = (y * w + x) * 4;
            out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = a / n;
        }
    }
    return { width: w, height: h, data: out };
}

/**
 * 自动去边：找四周的纯色/透明边并收进来。
 * 逻辑与 create.js 的 detectEdges 一致（参考色取四角平均，容差 30，
 * 单边最多收 45%，收缩不足 2% 视为没有边）。
 * @returns {{x,y,w,h}|null} 归一化坐标；没有可裁的边时返回 null
 */
function detectEdges(img) {
    const k = Math.min(1, 700 / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * k));
    const h = Math.max(1, Math.round(img.height * k));
    const small = resampleBox(img, w, h);
    const data = small.data;

    const at = (x, y) => (y * w + x) * 4;
    const corners = [at(0, 0), at(w - 1, 0), at(0, h - 1), at(w - 1, h - 1)];
    const ref = [0, 1, 2].map(ch => Math.round(corners.reduce((a, i) => a + data[i + ch], 0) / 4));

    const tol = 30;
    const isBg = (i) => {
        if (data[i + 3] < 16) return true;
        const dr = data[i] - ref[0], dg = data[i + 1] - ref[1], db = data[i + 2] - ref[2];
        return Math.sqrt(dr * dr + dg * dg + db * db) < tol;
    };

    const rowClean = (y) => {
        for (let x = 0; x < w; x++) if (!isBg(at(x, y))) return false;
        return true;
    };
    const colClean = (x) => {
        for (let y = 0; y < h; y++) if (!isBg(at(x, y))) return false;
        return true;
    };

    const limitY = Math.floor(h * 0.45);
    const limitX = Math.floor(w * 0.45);

    let top = 0;
    while (top < limitY && rowClean(top)) top++;
    let bottom = h - 1;
    while (bottom > h - 1 - limitY && rowClean(bottom)) bottom--;
    let left = 0;
    while (left < limitX && colClean(left)) left++;
    let right = w - 1;
    while (right > w - 1 - limitX && colClean(right)) right--;

    const rx = left / w, ry = top / h;
    const rw = (right - left + 1) / w, rh = (bottom - top + 1) / h;
    if (rx < 0.02 && ry < 0.02 && rw > 0.98 && rh > 0.98) return null;

    return { x: rx, y: ry, w: rw, h: rh };
}

/** 把归一化矩形换算成像素矩形（给统计/日志用） */
function rectToPixels(img, rect) {
    const x = clamp(Math.round(rect.x * img.width), 0, img.width - 1);
    const y = clamp(Math.round(rect.y * img.height), 0, img.height - 1);
    const w = clamp(Math.round(rect.w * img.width), 1, img.width - x);
    const h = clamp(Math.round(rect.h * img.height), 1, img.height - y);
    return { x, y, w, h };
}

/**
 * 近白抠底：把三通道都 ≥ 阈值的像素改成透明。
 *
 * 白底商品图/插画的背景不是「要拼的豆」。抠成透明后 pixelate 的 alpha 规则
 * 会把整格几乎全白的格子判成空，图例里就不会出现上千颗白豆。
 *
 * 单独抽出来是因为它作用在**源图**上，不属于像素化本身；
 * 网页（create.js）和 Node（pipeline）都要能调同一份。
 *
 * @param {{width:number,height:number,data:Uint8ClampedArray}} img
 * @param {number} threshold 1~255，越大抠得越狠（246 只抠极白，200 连浅灰都抠）
 * @returns 新对象，不改入参
 */
function cutNearWhite(img, threshold) {
    const t = clamp(Math.round(threshold), 1, 255);
    const out = {
        width: img.width,
        height: img.height,
        data: new Uint8ClampedArray(img.data)
    };
    const d = out.data;
    for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] > 0 && d[i] >= t && d[i + 1] >= t && d[i + 2] >= t) d[i + 3] = 0;
    }
    return out;
}

return { crop, resampleBox, detectEdges, rectToPixels, cutNearWhite };
});
