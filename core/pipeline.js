/* =============================================================
 * core/pipeline.js —— 一条龙：图 → 裁切 → 像素化 → 配豆
 *
 * 没有状态、没有 DOM，进去是像素、出来是矩阵。
 * 网页、CLI、MCP、Worker 都调这一个函数，结果必须一样。
 * ============================================================= */

'use strict';

const { crop, detectEdges, rectToPixels, cutNearWhite } = require('./image');
const { pixelate, fitTargets, setTargetsFromBlock } = require('./pixelate');
const { mapPerler, perlerStats } = require('./perler');
const { getPalette, DEFAULT_PALETTE } = require('./palette');

/**
 * @param {{width:number,height:number,data:Uint8ClampedArray}} img
 * @param {{
 *   crop?: 'full'|'auto'|{x,y,w,h},
 *   cols?: number, rows?: number, block?: number, lock?: boolean,
 *   method?: 'majority'|'average'|'center',
 *   contrast?: boolean, contrastFactor?: number,
 *   palette?: string, mapping?: string
 * }} opts
 */
function run(img, opts = {}) {
    // ---- 1. 裁切 ----
    const cropMode = opts.crop === undefined ? 'full' : opts.crop;
    let rect = { x: 0, y: 0, w: 1, h: 1 };
    let cropNote = 'full';

    if (cropMode === 'auto') {
        const found = detectEdges(img);
        if (found) { rect = found; cropNote = 'auto'; }
        else cropNote = 'auto:no-edge';
    } else if (cropMode && typeof cropMode === 'object') {
        rect = {
            x: Number(cropMode.x) || 0,
            y: Number(cropMode.y) || 0,
            w: Number(cropMode.w) || 1,
            h: Number(cropMode.h) || 1
        };
        cropNote = 'rect';
    }

    let cropped = (rect.x === 0 && rect.y === 0 && rect.w === 1 && rect.h === 1)
        ? img
        : crop(img, rect);

    // ---- 1.5 近白抠底（可选）----
    // 白底商品图/插画的背景不是"要拼的豆"，抠成透明后 pixelate 的 alpha 规则
    // 会把整格几乎全白的格子判成空，图例里就不会出现上千颗白豆。
    if (opts.transparentWhite > 0) {
        cropped = cutNearWhite(cropped, opts.transparentWhite);
    }

    // ---- 2. 像素化 ----
    let targets;
    if (opts.cols && opts.rows) {
        targets = fitTargets({ cols: opts.cols, rows: opts.rows }, { lock: !!opts.lock });
    } else if (opts.cols || opts.rows) {
        // 只给一边时，另一边按裁切后的宽高比推 —— 符合「我要横向 64 格」的直觉
        const c = opts.cols || Math.round(opts.rows * cropped.width / cropped.height);
        const r = opts.rows || Math.round(opts.cols * cropped.height / cropped.width);
        targets = fitTargets({ cols: c, rows: r }, { lock: true });
    } else {
        targets = setTargetsFromBlock(cropped, { block: opts.block || 12, lock: opts.lock !== false });
    }

    const grid = pixelate(cropped, {
        cols: targets.cols,
        rows: targets.rows,
        lock: !!opts.lock,
        method: opts.method || 'majority',
        contrast: !!opts.contrast,
        contrastFactor: opts.contrastFactor === undefined ? 1.15 : opts.contrastFactor
    });

    // ---- 3. 配豆 ----
    const paletteKey = opts.palette || DEFAULT_PALETTE;
    const perler = mapPerler(grid, {
        palette: paletteKey,
        method: opts.mapping || 'cie2000',
        mergeNear: opts.mergeNear === undefined ? 0 : opts.mergeNear
    });
    const stats = perlerStats(perler, paletteKey);

    return {
        crop: {
            mode: cropNote,
            rect,
            pixels: rectToPixels(img, rect),
            source: { width: img.width, height: img.height },
            cropped: { width: cropped.width, height: cropped.height }
        },
        grid,
        perler,
        stats,
        palette: paletteKey
    };
}

/** 用色清单 → CSV（带 BOM，Excel 打开中文不乱码） */
function perlerCsv(result) {
    const lines = ['色号,颜色,数量'];
    result.stats.rows.forEach(r => {
        lines.push(`${r.code},${r.hex},${r.count}`);
    });
    lines.push(`合计,,${result.stats.beads}`);
    return '\ufeff' + lines.join('\r\n') + '\r\n';
}

module.exports = { run, perlerCsv, getPalette };
