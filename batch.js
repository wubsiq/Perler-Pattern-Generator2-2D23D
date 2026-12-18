/* =============================================================
 * batch.js —— 批量出图（参数矩阵）
 *
 * 为什么需要：
 *   单张出图解决的是「给我这张图一份图纸」，但实际选型时人问的往往是
 *   「40/48/58 格哪个更像」。一张张调，光等渲染就把耐心耗完了。
 *   批量是同一个 core 跑 N 次，一次给出可比的一组结果。
 *
 * 三条设计约束：
 *   1. **同一张源图只解码一次**。解码 4K 图是整条链最贵的一步（几十到几百 ms），
 *      矩阵里换的只是小数参数，没必要重解码。所以循环是「外层图、内层变体」。
 *   2. **单张失败不中断**。一张图坏了/一张变体参数非法，记进 failures 继续跑完，
 *      否则跑 20 张在第 3 张挂掉，人会以为整个批量都废了。
 *   3. **id 和单张出图完全一致**。落盘统一走 writer.js，批量产出的图
 *      在图纸仓库里就是普通图纸，后续能 remap / get_stats，不是二等公民。
 * ============================================================= */

'use strict';

const fs = require('fs');
const path = require('path');

const { run } = require('./core');
const { getPalette } = require('./core/palette');
const { decodeImage } = require('./render/node');
const { writePattern } = require('./writer');
const store = require('./mcp/store');

/** 一次批量最多跑多少张。超过就不是「挑参数」而是「批生产」，该拆分批次了。 */
const MAX_RUNS = 60;

const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.bmp'];

/** 这些只影响那张 PNG 长什么样，不进 run()，也不进图纸 id */
const SHEET_KEYS = ['bead', 'cell', 'style', 'shape', 'legend', 'legendSplit',
    'watermark', 'coords', 'grid', 'bigGrid', 'emptyColor'];

function splitParams(params = {}) {
    const pixel = {};
    const sheet = {};
    for (const [k, v] of Object.entries(params)) {
        if (SHEET_KEYS.includes(k)) sheet[k] = v;
        else pixel[k] = v;
    }
    return { pixel, sheet };
}

/* ---------- 输入收集 ---------- */

/** 只支持 `*` 和 `?` 的单层通配，够用；不支持 `**` 递归是故意的，别让一次误操作扫全盘 */
function globToRegExp(pattern) {
    let re = '';
    for (const ch of pattern.replace(/\\/g, '/')) {
        if (ch === '*') re += '[^/]*';
        else if (ch === '?') re += '[^/]';
        else re += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp('^' + re + '$', 'i');
}

/**
 * 把各种写法收敛成一个图片绝对路径数组：
 *   'a.png' | './imgs' | './imgs/*.png' | ['a.png','b.png']
 */
function collectInputs(spec, root = process.cwd()) {
    const list = Array.isArray(spec) ? spec : [spec];
    const out = [];

    for (const raw of list) {
        if (typeof raw !== 'string' || !raw.trim()) continue;
        const abs = path.isAbsolute(raw) ? raw : path.resolve(root, raw);

        if (/[*?]/.test(raw)) {
            const dir = path.dirname(abs);
            const re = globToRegExp(path.basename(abs));
            if (!fs.existsSync(dir)) throw new Error(`目录不存在：${dir}`);
            for (const f of fs.readdirSync(dir).sort()) {
                if (re.test(f) && IMAGE_EXT.includes(path.extname(f).toLowerCase())) {
                    out.push(path.join(dir, f));
                }
            }
            continue;
        }

        if (!fs.existsSync(abs)) throw new Error(`找不到图片或目录：${raw}`);

        if (fs.statSync(abs).isDirectory()) {
            for (const f of fs.readdirSync(abs).sort()) {
                if (IMAGE_EXT.includes(path.extname(f).toLowerCase())) out.push(path.join(abs, f));
            }
            continue;
        }

        out.push(abs);
    }

    // 去重但保序：同一张图被目录和显式路径同时指到，只跑一次
    const seen = new Set();
    return out.filter(p => (seen.has(p) ? false : (seen.add(p), true)));
}

/* ---------- 变体展开 ---------- */

function variantLabel(v, i) {
    if (typeof v.name === 'string' && v.name.trim()) return v.name.trim();
    const bits = [];
    const p = v.params || v;
    if (p.cols) bits.push(`${p.cols}格`);
    if (p.rows && p.cols) bits.push(`${p.rows}行`);
    if (p.palette) bits.push(p.palette);
    if (p.mapping && p.mapping !== 'cie2000') bits.push(p.mapping);
    if (p.transparentWhite) bits.push(`抠白${p.transparentWhite}`);
    return bits.length ? bits.join('_') : `v${i + 1}`;
}

/**
 * 变体展开。两种写法，显式优先：
 *   variants: [{ name:'细', cols:64 }, { name:'粗', cols:40 }]
 *   grids: [40,48,58] × palettes: ['mard221','mard72']   ← 笛卡尔积糖
 */
function expandVariants({ variants, grids, palettes, base = {} }) {
    if (Array.isArray(variants) && variants.length) {
        return variants.map((v, i) => {
            const merged = { ...base, ...(v.params || v), ...(v.sheet ? { sheet: v.sheet } : {}) };
            delete merged.name;
            // 名字按**合并后**的参数生成：{cols:40} 叠上基线的 mard72，
            // 实际产出是 40 格 mard72，名字里就得有 mard72，否则同批两个 40 格分不清
            const name = variantLabel({ name: v.name, params: merged }, i);
            return { name, params: merged };
        });
    }

    const G = Array.isArray(grids) && grids.length ? grids : [null];
    const P = Array.isArray(palettes) && palettes.length ? palettes : [null];

    const out = [];
    for (const g of G) {
        for (const p of P) {
            const params = { ...base };
            if (g != null) {
                // 只给 cols，另一边按源图比例推 —— 和单张出图的直觉一致
                params.cols = Number(g) || undefined;
                delete params.rows;
            }
            if (p) params.palette = p;
            out.push({ name: variantLabel({ params }, out.length), params });
        }
    }
    return out;
}

/* ---------- 变体去重 ---------- */

function sortKeys(o) {
    if (Array.isArray(o)) return o.map(sortKeys);
    if (o && typeof o === 'object') {
        const r = {};
        for (const k of Object.keys(o).sort()) {
            if (o[k] !== undefined) r[k] = sortKeys(o[k]);
        }
        return r;
    }
    return o;
}

/**
 * 两个变体参数完全一样 → 跑两遍毫无意义，而且并发下会同时写同一个图纸目录。
 * 合并成一条，名字记下来（输出里能看到「A2 和 A2b 参数相同」）。
 */
function dedupeVariants(list) {
    const seen = new Map();
    const out = [];
    for (const v of list) {
        const sig = JSON.stringify(sortKeys(v.params));
        if (seen.has(sig)) {
            seen.get(sig).aliases.push(v.name);
            continue;
        }
        const item = { ...v, aliases: [v.name] };
        seen.set(sig, item);
        out.push(item);
    }
    return out;
}

/* ---------- 并发池 ---------- */
async function pool(items, limit, worker) {
    const results = new Array(items.length);
    let next = 0;
    const n = Math.max(1, Math.min(limit, items.length));

    await Promise.all(Array.from({ length: n }, async () => {
        for (;;) {
            const i = next++;
            if (i >= items.length) return;
            results[i] = await worker(items[i], i);
        }
    }));

    return results;
}

/* ---------- 主流程 ---------- */

function stamp(d = new Date()) {
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function safeName(s) {
    return String(s).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 80) || 'x';
}

/**
 * @param {{
 *   inputs: string|string[],
 *   base?: object,
 *   variants?: Array, grids?: number[], palettes?: string[],
 *   concurrency?: number,
 *   outDir?: string,
 *   onProgress?: (done:number,total:number,label:string)=>void,
 *   copy?: boolean
 * }} opts
 */
async function runBatch(opts) {
    const base = opts.base || {};
    const variants = dedupeVariants(
        expandVariants({ variants: opts.variants, grids: opts.grids, palettes: opts.palettes, base })
    );

    const inputs = collectInputs(opts.inputs, store.ROOT);
    if (!inputs.length) throw new Error('没有找到任何图片（支持 png / jpg / webp / bmp）。');

    const total = inputs.length * variants.length;
    if (total > MAX_RUNS) {
        throw new Error(`这次会跑 ${total} 张（${inputs.length} 图 × ${variants.length} 变体），超过 ${MAX_RUNS} 张上限。` +
            ` 减少图片数量或变体数，或拆成几批。`);
    }

    const outDir = opts.outDir
        ? (path.isAbsolute(opts.outDir) ? opts.outDir : path.resolve(store.ROOT, opts.outDir))
        : path.join(store.OUT_DIR, 'batch', stamp());
    fs.mkdirSync(outDir, { recursive: true });

    const jobs = [];
    for (const input of inputs) {
        for (const v of variants) jobs.push({ input, variant: v });
    }

    let done = 0;
    const usedNames = new Set();

    const results = await pool(jobs, Math.min(4, Math.max(1, opts.concurrency || 2)), async (job) => {
        const label = `${path.basename(job.input)} · ${job.variant.name}`;
        try {
            const buffer = fs.readFileSync(job.input);
            const img = await decodeImage(job.input);

            const { pixel, sheet } = splitParams(job.variant.params);
            const params = {
                crop: pixel.crop === undefined ? 'full' : pixel.crop,
                cols: pixel.cols,
                rows: pixel.rows,
                block: pixel.block || 12,
                lock: pixel.lock === true,
                method: pixel.method || 'majority',
                contrast: pixel.contrast === true,
                contrastFactor: pixel.contrastFactor === undefined ? 1.15 : pixel.contrastFactor,
                palette: getPalette(pixel.palette).key,
                mapping: pixel.mapping || 'cie2000',
                // 和单张出图保持同一个默认：近色合并开、抠白关
                mergeNear: pixel.mergeNear === false ? 0
                    : (pixel.mergeNear === undefined ? 3 : pixel.mergeNear),
                transparentWhite: pixel.transparentWhite || 0
            };

            const t0 = Date.now();
            const result = run(img, params);
            const ms = Date.now() - t0;

            const srcName = path.basename(job.input).replace(/\.[^.]+$/, '');
            const out = writePattern({
                sourcePath: job.input,
                sourceHash: store.hashSource(buffer),
                source: {
                    path: job.input,
                    width: img.width,
                    height: img.height,
                    bytes: buffer.length,
                    hash: store.hashSource(buffer)
                },
                params: { ...params, crop: result.crop.mode === 'rect' ? result.crop.rect : params.crop },
                sheetOpts: { watermark: 'dsf3d.pages.dev', ...sheet },
                grid: result.grid,
                perler: result.perler,
                stats: result.stats,
                title: `${srcName} · ${job.variant.name}`
            });

            // 批量目录里放一份扁平副本：一次交付、一次翻看，不用去 20 个 id 目录里扒
            let copyPath = null;
            if (opts.copy !== false) {
                let base2 = safeName(`${srcName}__${job.variant.name}`);
                let name = base2 + '.png';
                let i = 2;
                while (usedNames.has(name)) name = `${base2}_${i++}.png`;
                usedNames.add(name);
                copyPath = path.join(outDir, name);
                fs.writeFileSync(copyPath, out.png.buffer);
            }

            done++;
            if (opts.onProgress) opts.onProgress(done, total, label);

            return {
                ok: true,
                input: job.input,
                variant: job.variant.name,
                id: out.id,
                cols: result.grid.cols,
                rows: result.grid.rows,
                palette: result.palette,
                colors: result.stats.colors,
                beads: result.stats.beads,
                boards29: result.stats.boards.standard29,
                png: out.saved.files.png,
                file: copyPath,
                ms
            };
        } catch (err) {
            done++;
            if (opts.onProgress) opts.onProgress(done, total, label + ' ✗');
            return {
                ok: false,
                input: job.input,
                variant: job.variant.name,
                error: (err && err.message) || String(err)
            };
        }
    });

    const ok = results.filter(r => r.ok);
    const failures = results.filter(r => !r.ok);

    // 同一张图在不同变体下用色/颗数差异有多大 —— 选型时看的就是这个
    const csvCell = (v) => {
        const s = String(v);
        return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const summary = [
        '源图,变体,图纸id,列,行,色板,用色,颗数,29板,PNG,配豆ms'
    ];
    for (const r of ok) {
        summary.push([
            path.basename(r.input), r.variant, r.id, r.cols, r.rows,
            r.palette, r.colors, r.beads, r.boards29,
            (r.file || r.png).replace(/\\/g, '/'), r.ms
        ].map(csvCell).join(','));
    }

    const manifest = {
        createdAt: new Date().toISOString(),
        outDir,
        inputs,
        variants: variants.map(v => ({ name: v.name, params: v.params })),
        total,
        ok: ok.length,
        failed: failures.length,
        runs: results
    };

    fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    // BOM：Windows 上双击用 Excel 打开，中文列名不乱码
    fs.writeFileSync(path.join(outDir, 'summary.csv'), '\ufeff' + summary.join('\r\n') + '\r\n');

    return { outDir, ok, failures, results, variants, inputs, total };
}

module.exports = {
    runBatch,
    expandVariants,
    collectInputs,
    splitParams,
    MAX_RUNS,
    SHEET_KEYS
};
