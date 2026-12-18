/* =============================================================
 * core/pixelate.js —— 像素化（把图压成 cols × rows 的色块矩阵）
 *
 * 逐行对应 js/create.js 里的 recomputePixel / fitTargets /
 * setTargetsFromBlock。唯一区别是这里不碰 DOM，返回值代替写全局状态。
 * ============================================================= */

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.__coreDefine('pixelate', factory);
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';

const MAX_EDGE = 400;        // 单边格数上限
const MAX_CELLS = 60000;     // 总格数上限（约 245×245）

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** 夹在合理范围内：单边 ≤ MAX_EDGE，总格数 ≤ MAX_CELLS */
function fitTargets({ cols, rows }, { lock = true } = {}) {
    let c = clamp(Math.round(cols || 1), 1, MAX_EDGE);
    let r = clamp(Math.round(rows || 1), 1, MAX_EDGE);

    if (c * r > MAX_CELLS) {
        if (lock) {
            const k = Math.sqrt(MAX_CELLS / (c * r));
            c = Math.max(1, Math.floor(c * k));
            r = Math.max(1, Math.floor(r * k));
        } else if (c >= r) {
            r = Math.max(1, Math.floor(MAX_CELLS / c));
        } else {
            c = Math.max(1, Math.floor(MAX_CELLS / r));
        }
    }
    return { cols: c, rows: r };
}

/** 只给「像素块大小」时，按锁比例推格数 */
function setTargetsFromBlock({ width, height }, { block = 12, lock = true } = {}) {
    const b = Math.max(1, block);
    let cols, rows;
    if (lock) {
        if (width >= height) {
            cols = Math.max(1, Math.round(width / b));
            rows = Math.max(1, Math.round(cols * height / width));
        } else {
            rows = Math.max(1, Math.round(height / b));
            cols = Math.max(1, Math.round(rows * width / height));
        }
    } else {
        cols = Math.max(1, Math.round(width / b));
        rows = Math.max(1, Math.round(height / b));
    }
    return fitTargets({ cols, rows }, { lock });
}

/**
 * @param {{width:number,height:number,data:Uint8ClampedArray}} img
 * @param {{cols:number,rows:number,method?:'majority'|'average'|'center',
 *          contrast?:boolean,contrastFactor?:number}} opts
 * @returns {{cols:number,rows:number,rgb:Uint8ClampedArray,alpha:Uint8Array}}
 */
function pixelate(img, opts) {
    const { cols, rows } = fitTargets(opts, { lock: opts.lock !== false });
    const method = opts.method || 'majority';

    const W = img.width;
    const H = img.height;
    const data = img.data;

    // 块尺寸允许小数：格数定了，边界就是 W/cols、H/rows
    const bw = W / cols;
    const bh = H / rows;

    const rgb = new Uint8ClampedArray(cols * rows * 3);
    const alpha = new Uint8Array(cols * rows);

    for (let ry = 0; ry < rows; ry++) {
        const y0 = Math.floor(ry * bh);
        const y1 = Math.min(H, Math.max(y0 + 1, Math.ceil((ry + 1) * bh)));

        for (let rx = 0; rx < cols; rx++) {
            const x0 = Math.floor(rx * bw);
            const x1 = Math.min(W, Math.max(x0 + 1, Math.ceil((rx + 1) * bw)));

            let outR, outG, outB, outA = 255;

            if (method === 'center') {
                const sx = Math.min(W - 1, Math.floor(x0 + (x1 - x0) / 2));
                const sy = Math.min(H - 1, Math.floor(y0 + (y1 - y0) / 2));
                const i = (sy * W + sx) * 4;
                outR = data[i]; outG = data[i + 1]; outB = data[i + 2]; outA = data[i + 3];
            } else {
                const sw = x1 - x0;
                const sh = y1 - y0;
                // 块内采样步长：大块不逐像素扫，省时间
                const stx = Math.max(1, Math.floor(sw / 8));
                const sty = Math.max(1, Math.floor(sh / 8));

                if (method === 'average') {
                    let r = 0, g = 0, b = 0, n = 0, transparent = 0, total = 0;
                    for (let y = y0; y < y1; y += sty) {
                        for (let x = x0; x < x1; x += stx) {
                            const i = (y * W + x) * 4;
                            total++;
                            if (data[i + 3] < 24) { transparent++; continue; }
                            r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
                        }
                    }
                    if (n === 0 || transparent > total * 0.6) {
                        outR = outG = outB = 255; outA = 0;
                    } else {
                        outR = Math.round(r / n); outG = Math.round(g / n); outB = Math.round(b / n);
                    }
                } else {
                    // majority：量化到 5bit/通道 后统计众数
                    const bucket = new Map();
                    let transparent = 0, total = 0;
                    for (let y = y0; y < y1; y += sty) {
                        for (let x = x0; x < x1; x += stx) {
                            const i = (y * W + x) * 4;
                            total++;
                            if (data[i + 3] < 24) { transparent++; continue; }
                            const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
                            const cur = bucket.get(key);
                            if (cur) {
                                cur.n++;
                                cur.r += data[i]; cur.g += data[i + 1]; cur.b += data[i + 2];
                            } else {
                                bucket.set(key, { n: 1, r: data[i], g: data[i + 1], b: data[i + 2] });
                            }
                        }
                    }
                    if (transparent > total * 0.6) {
                        outR = outG = outB = 255; outA = 0;
                    } else {
                        let best = null;
                        bucket.forEach(v => { if (!best || v.n > best.n) best = v; });
                        if (best) {
                            outR = Math.round(best.r / best.n);
                            outG = Math.round(best.g / best.n);
                            outB = Math.round(best.b / best.n);
                        } else {
                            outR = outG = outB = 255; outA = 0;
                        }
                    }
                }
            }

            const idx = ry * cols + rx;
            rgb[idx * 3] = outR;
            rgb[idx * 3 + 1] = outG;
            rgb[idx * 3 + 2] = outB;
            alpha[idx] = outA;
        }
    }

    // 增强对比度
    const cf = opts.contrastFactor === undefined ? 1.15 : opts.contrastFactor;
    if (opts.contrast && cf > 1.001) {
        for (let i = 0; i < rgb.length; i += 3) {
            if (alpha[i / 3] === 0) continue;
            rgb[i] = clamp(Math.round((rgb[i] - 128) * cf + 128), 0, 255);
            rgb[i + 1] = clamp(Math.round((rgb[i + 1] - 128) * cf + 128), 0, 255);
            rgb[i + 2] = clamp(Math.round((rgb[i + 2] - 128) * cf + 128), 0, 255);
        }
    }

    return { cols, rows, rgb, alpha };
}

return { pixelate, fitTargets, setTargetsFromBlock, MAX_EDGE, MAX_CELLS };
});
