/* =============================================================
 * core/palette.js —— 色板
 *
 * 色板数据本身来自 js/colors.js（网页和 core 共用）。
 * 这里只做三件事：补 hex、预算 Lab、缓存。
 * ============================================================= */

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require);
    else root.__coreDefine('palette', factory);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (require) {
    'use strict';

const { colorSets, rgbToLab } = require('./legacy');

// 和 create.js 里的 PALETTE_LABELS 保持一致；MCP 要靠它告诉 AI「有哪些色板可选」
const PALETTE_LABELS = {
    mard221: 'Mard 221 色',
    mard291: 'Mard 291 色',
    mard291Refined: 'Mard 291 色 · 精炼',
    mard120: 'Mard 120 色',
    mard72: 'Mard 72 色',
    mard48: 'Mard 48 色',
    mard24: 'Mard 24 色',
    mardGray: 'Mard 黑白灰 23 色',
    mardH: 'Mard H 系中性色 23 色',
    perler24: 'Perler 24 色',
    perler48: 'Perler 48 色',
    perler72: 'Perler 72 色',
    hama: 'Hama 10 色'
};

const DEFAULT_PALETTE = 'mard221';

const hexOf = (r, g, b) => '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');

const cache = new Map();

/**
 * @param {string} key 色板 key
 * @returns {{key:string, colors:{name:string,rgb:number[],hex:string}[], labs:number[][]}}
 */
function getPalette(key) {
    const k = PALETTE_LABELS[key] ? key : DEFAULT_PALETTE;
    const hit = cache.get(k);
    if (hit) return hit;

    const arr = colorSets[k] || [];
    const colors = arr.map(c => ({
        name: c.name,
        rgb: c.rgb,
        hex: hexOf(c.rgb[0], c.rgb[1], c.rgb[2])
    }));
    const labs = colors.map(c => rgbToLab(c.rgb[0], c.rgb[1], c.rgb[2]));

    const pal = { key: k, colors, labs };
    cache.set(k, pal);
    return pal;
}

/** 给 AI / CLI 看的色板清单 */
function listPalettes() {
    return Object.keys(PALETTE_LABELS).map(key => ({
        key,
        label: PALETTE_LABELS[key],
        count: (colorSets[key] || []).length,
        isDefault: key === DEFAULT_PALETTE
    }));
}

return { getPalette, listPalettes, PALETTE_LABELS, DEFAULT_PALETTE };
});
