/* =============================================================
 * writer.js —— 把「一次跑完的结果」落成一张图纸
 *
 * 单独抽出来是因为两个调用方必须落成同一个东西：
 *   mcp/tools.js  → 单张 make_pattern / remap_pattern
 *   batch.js      → 批量矩阵
 *
 * 如果各写一份，迟早会在 id 规则上分叉 —— 那 batch 出的图和单张出的图
 * 就会变成两个不同的 id，缓存和「同图同参」的保证全废。
 * ============================================================= */

'use strict';

const { getPalette } = require('./core/palette');
const { perlerCsv } = require('./core');
const { renderSheet, palMapOf } = require('./render/sheet');
const store = require('./mcp/store');

/**
 * @param {{sourcePath:string, sourceHash:string, source:object,
 *          params:object, sheetOpts:object, grid:object,
 *          perler:object, stats:object, title:string}} a
 */
function writePattern({ sourcePath, sourceHash, source, params, sheetOpts, grid, perler, stats, title }) {
    const pal = getPalette(params.palette);

    // 出图走和网页「下载图纸」同一份代码（render/sheet.js 切的是 js/editor.js 第 13 节）
    const sheet = renderSheet(perler, {
        title,
        palMap: palMapOf(pal),
        ...(sheetOpts || {})
    });

    // id 只由「影响像素结果的东西」决定，标题和单格像素属于展示层，不进 id
    const id = store.patternId(sourceHash, {
        cols: grid.cols,
        rows: grid.rows,
        crop: params.crop,
        method: params.method,
        contrast: !!params.contrast,
        contrastFactor: params.contrast ? params.contrastFactor : null,
        palette: params.palette,
        mapping: params.mapping,
        mergeNear: params.mergeNear || 0,
        transparentWhite: params.transparentWhite || 0
    });

    const record = {
        id,
        title,
        createdAt: new Date().toISOString(),
        source,
        params: { ...params, title, sheet: sheetOpts || {} },
        grid: { cols: grid.cols, rows: grid.rows },
        stats
    };

    const saved = store.savePattern(id, {
        record,
        grid,
        pngBuffer: sheet.buffer,
        csvText: perlerCsv({ stats })
    });

    return { id, record, saved, png: sheet, stats, perler };
}

module.exports = { writePattern };
