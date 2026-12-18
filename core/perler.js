/* =============================================================
 * core/perler.js —— 配豆（把像素色映射到色板色号）
 *
 * 逐行对应 js/create.js 的 recomputePerler / smoothCodes。
 * 最近色带缓存：同一个 RGB 只算一次 deltaE，几千格也不会卡。
 * ============================================================= */

(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require);
    else root.__coreDefine('perler', factory);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (require) {
    'use strict';

const { rgbToLab, deltaE2000, calculateColorDistance } = require('./legacy');
const { getPalette } = require('./palette');

/**
 * @param {{cols:number,rows:number,rgb:Uint8ClampedArray,alpha:Uint8Array}} grid
 * @param {{palette?:string, method?:string}} opts
 * @returns {{cols:number,rows:number,codes:string[],used:Map<string,number>}}
 */
function mapPerler(grid, opts = {}) {
    const { cols, rows, rgb, alpha } = grid;
    const pal = getPalette(opts.palette);
    if (!pal.colors.length) throw new Error(`色板为空：${opts.palette}`);

    const method = opts.method || 'cie2000';
    const useLab = method === 'cie2000' || method === 'cie2000-smoothed';
    const cache = new Map();
    const codes = new Array(cols * rows);
    const used = new Map();

    function nearest(r, g, b) {
        const ck = (r << 16) | (g << 8) | b;
        const hit = cache.get(ck);
        if (hit !== undefined) return hit;

        let best = 0;
        let bestD = Infinity;

        if (useLab) {
            const lab = rgbToLab(r, g, b);
            for (let i = 0; i < pal.labs.length; i++) {
                const d = deltaE2000(lab, pal.labs[i]);
                if (d < bestD) { bestD = d; best = i; }
            }
        } else {
            for (let i = 0; i < pal.colors.length; i++) {
                const d = calculateColorDistance([r, g, b], pal.colors[i].rgb, method);
                if (d < bestD) { bestD = d; best = i; }
            }
        }

        const name = pal.colors[best].name;
        cache.set(ck, name);
        return name;
    }

    for (let i = 0; i < cols * rows; i++) {
        if (alpha[i] === 0) {
            codes[i] = '';
            continue;
        }
        const code = nearest(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]);
        codes[i] = code;
        used.set(code, (used.get(code) || 0) + 1);
    }

    // 近色合并：色板里本来就存在几乎同色的两号（如 H1=#fdfbff / H2=#feffff，
    // T1=#ffffff / H2=#feffff）。源图底色会随机落到两号上，图纸就变成"两种白"，
    // 实际买豆会当成一种。按用量大的为准合并，ΔE 阈值默认 3（远小于可辨差异）。
    if (opts.mergeNear > 0) mergeNearColors(codes, used, pal, opts.mergeNear);

    // 大色块优化：去掉孤立单点（只做一轮）
    if (method === 'cie2000-smoothed') smoothCodes(codes, cols, rows, used);

    return { cols, rows, codes, used };
}

/**
 * 把近乎同色的色号并到用量最大的那个。
 * 只做一层映射（保留色本身不再被并），避免链式 A→B→C 绕成环。
 * @param {string[]} codes
 * @param {Map<string,number>} used 就地更新
 * @param {{colors:{name:string}[],labs:number[][]}} pal
 * @param {number} threshold ΔE2000
 * @returns {number} 被合并掉的色号数
 */
function mergeNearColors(codes, used, pal, threshold) {
    const labOf = new Map(pal.colors.map((c, i) => [c.name, pal.labs[i]]));
    const order = [...used.entries()].sort((a, b) => b[1] - a[1]);
    const alias = new Map();
    const kept = [];

    for (const [name] of order) {
        const lab = labOf.get(name);
        if (!lab) { kept.push(name); continue; }

        let target = null;
        for (const k of kept) {
            const lk = labOf.get(k);
            if (lk && deltaE2000(lab, lk) < threshold) { target = k; break; }
        }
        if (target) alias.set(name, target);
        else kept.push(name);
    }

    if (!alias.size) return 0;

    for (let i = 0; i < codes.length; i++) {
        const c = codes[i];
        if (!c) continue;
        const t = alias.get(c);
        if (!t) continue;
        codes[i] = t;
        used.set(c, (used.get(c) || 0) - 1);
        used.set(t, (used.get(t) || 0) + 1);
    }
    for (const [k, v] of [...used]) if (v <= 0) used.delete(k);

    return alias.size;
}

/** 孤立单点（周围没有同色邻格）并入八邻里出现最多的那个色号 */
function smoothCodes(codes, cols, rows, used) {
    const snapshot = codes.slice();
    const counts = new Map(used);

    for (let y = 0; y < rows; y++) {
        for (let x = 0; x < cols; x++) {
            const i = y * cols + x;
            const c = snapshot[i];
            if (!c) continue;
            if ((counts.get(c) || 0) > 1) continue;   // 不是孤点

            const nbs = [];
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    if (!dx && !dy) continue;
                    const nx = x + dx, ny = y + dy;
                    if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
                    const v = snapshot[ny * cols + nx];
                    if (v && v !== c) nbs.push(v);
                }
            }
            if (!nbs.length) continue;

            const tally = new Map();
            nbs.forEach(v => tally.set(v, (tally.get(v) || 0) + 1));
            let bestV = nbs[0], bestN = 0;
            tally.forEach((n, v) => { if (n > bestN) { bestN = n; bestV = v; } });

            codes[i] = bestV;
            counts.set(c, counts.get(c) - 1);
            counts.set(bestV, (counts.get(bestV) || 0) + 1);
            // used 必须同步：counts 只是判定用的副本，落了 codes 却不改 used，
            // 图例和 CSV 就会留着已经被并掉的"幽灵色号"（一颗都没了的色号还在列）。
            used.set(c, (used.get(c) || 0) - 1);
            used.set(bestV, (used.get(bestV) || 0) + 1);
        }
    }

    for (const [k, v] of [...used]) if (v <= 0) used.delete(k);
}

/**
 * 用豆量统计（给 AI 和 CSV 用）
 * @returns {{colors:number,beads:number,rows:{code,hex,count}[],boards:{}}}
 */
function perlerStats(perlerGrid, paletteKey) {
    const pal = getPalette(paletteKey);
    const hexOf = new Map(pal.colors.map(c => [c.name, c.hex]));

    const rows = [...perlerGrid.used.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([code, count]) => ({ code, hex: hexOf.get(code) || '', count }));

    const beads = rows.reduce((n, r) => n + r.count, 0);

    return {
        colors: rows.length,
        beads,
        rows,
        // 一块标准 29×29 板大约能站 841 颗（按豆子实占算，留边更稳）
        boards: {
            cells: perlerGrid.cols * perlerGrid.rows,
            standard29: Math.ceil(beads / 841)
        }
    };
}

return { mapPerler, smoothCodes, mergeNearColors, perlerStats };
});
