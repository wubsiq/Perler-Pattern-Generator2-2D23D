/* =============================================================
 * mcp/tools.js —— 工具定义 + 实现
 *
 * 工具是给模型看的「说明书」，所以 description 里写清楚：
 * 干什么、参数什么单位、返回什么、什么时候该用。
 * 一个工具只做一件事，返回里带下一步建议，否则模型会乱试。
 * ============================================================= */

'use strict';

const fs = require('fs');
const path = require('path');

const { run } = require('../core');
const { getPalette, listPalettes, DEFAULT_PALETTE } = require('../core/palette');
const { mapPerler, perlerStats } = require('../core/perler');
const { pixelate } = require('../core/pixelate');
const { detectEdges, rectToPixels } = require('../core/image');
const { decodeImage } = require('../render/node');
const { palMapOf } = require('../render/sheet');
const { renderBoards, boardsToPdf } = require('../render/board');
const { writePattern } = require('../writer');
const { runBatch, MAX_RUNS } = require('../batch');
const store = require('./store');

const METHODS = ['majority', 'average', 'center'];
const MAPPINGS = ['cie2000', 'cie2000-smoothed', 'cie94', 'cie76', 'weighted-rgb', 'hsl', 'hsv'];

const text = (t) => ({ type: 'text', text: t });
const image = (buf) => ({ type: 'image', data: buf.toString('base64'), mimeType: 'image/png' });

/* ---------- 参数归一化：所有输入在这里收敛成一份确定性的形状 ---------- */

const num = (v, d) => (typeof v === 'number' && isFinite(v) ? v : d);
const intIn = (v, lo, hi) => (typeof v === 'number' && isFinite(v)
    ? Math.min(hi, Math.max(lo, Math.round(v)))
    : undefined);

function normCrop(c) {
    if (c === 'auto') return 'auto';
    if (c && typeof c === 'object') {
        const clamp01 = (v, d) => Math.min(1, Math.max(0, num(v, d)));
        const r = {
            x: clamp01(c.x, 0),
            y: clamp01(c.y, 0),
            w: clamp01(c.w, 1),
            h: clamp01(c.h, 1)
        };
        if (r.x + r.w > 1) r.w = 1 - r.x;
        if (r.y + r.h > 1) r.h = 1 - r.y;
        return r;
    }
    return 'full';
}

function resolvePath(p) {
    if (!p || typeof p !== 'string') throw new Error('需要图片路径（绝对路径最稳）。');
    const abs = path.isAbsolute(p) ? p : path.resolve(store.ROOT, p);
    if (!fs.existsSync(abs)) {
        const alt = path.resolve(process.cwd(), p);
        if (fs.existsSync(alt)) return alt;
        throw new Error(`找不到图片：${p}`);
    }
    return abs;
}

/* ---------- 图纸落盘（实现在根目录 writer.js，batch 也用同一份） ---------- */

function summaryText(r) {
    const rel = p => path.relative(store.ROOT, p).replace(/\\/g, '/');
    const s = r.stats;
    return [
        `✓ 图纸 ${r.id}`,
        `标题      ${r.record.title}`,
        `网格      ${r.record.grid.cols} × ${r.record.grid.rows} = ${(r.record.grid.cols * r.record.grid.rows).toLocaleString()} 格`,
        `色板      ${r.record.params.palette}（${getPalette(r.record.params.palette).colors.length} 色可选）`,
        `配豆      ${r.record.params.mapping}${r.record.params.contrast ? ' · 开对比度' : ''}`,
        `用色      ${s.colors} 色 / ${s.beads} 颗`,
        `分板      29×29 标准板约 ${s.boards.standard29} 块`,
        `出图      每格 ${(r.record.params.sheet && r.record.params.sheet.bead) || 30}px · 图例 ${(r.record.params.sheet && r.record.params.sheet.legend) || 'bottom'} · 与网页「下载图纸」同一套排版`,
        `图纸      ${rel(r.saved.files.png)}（${r.png.width}×${r.png.height}px）`,
        '',
        '下一步：不满意就直接说维度，例如「改 64 格」「换 mard72」「自动去边」「色号太碎，开平滑」「换色板重配」。'
    ].join('\n');
}

/* ---------- 工具实现 ---------- */

async function toolListPalettes() {
    const list = listPalettes();
    const lines = list.map(p =>
        `${p.isDefault ? '*' : ' '} ${p.key.padEnd(16)} ${String(p.count).padStart(4)} 色   ${p.label}`);
    return {
        content: [text([
            '可用色板（* 为默认）：',
            ...lines,
            '',
            `配豆算法：${MAPPINGS.join(' / ')}`,
            '  cie2000 最准（默认）；cie2000-smoothed 会顺手去掉孤立单点，色号更整齐，适合小格子；',
            '  weighted-rgb 最快；cie94 / cie76 是旧标准，一般不用。',
            `像素化取样：${METHODS.join(' / ')}`,
            '  majority 取格内出现最多的颜色（默认，边缘干净）；average 取平均（过渡自然但易糊）；center 取中心像素（保细节但易噪）。'
        ].join('\n'))]
    };
}

async function toolInspectImage(args) {
    const file = resolvePath(args.image);
    const img = await decodeImage(file);

    const edges = detectEdges(img);
    const cropRect = edges || { x: 0, y: 0, w: 1, h: 1 };
    const cropPixels = rectToPixels(img, cropRect);

    const cw = cropPixels.w;
    const ch = cropPixels.h;
    const autoCols = Math.max(1, Math.round(cw / 12));
    const autoRows = Math.max(1, Math.round(autoCols * ch / cw));

    // 便宜的一次取样，只为估「大概多少种颜色」，不做配豆
    const probeCols = Math.min(80, Math.max(8, autoCols));
    const probe = pixelate({ width: cw, height: ch, data: cropWithRect(img, cropRect).data }, {
        cols: probeCols,
        rows: Math.max(1, Math.round(probeCols * ch / cw)),
        method: 'majority'
    });
    const uniq = new Set();
    for (let i = 0; i < probe.cols * probe.rows; i++) {
        if (!probe.alpha[i]) continue;
        uniq.add((probe.rgb[i * 3] << 16) | (probe.rgb[i * 3 + 1] << 8) | probe.rgb[i * 3 + 2]);
    }

    const boards = [
        ['单板 29×29', 29],
        ['2×2 板 58×58', 58],
        ['3×3 板 87×87', 87],
        ['A4 可打印 80 格', 80]
    ].map(([label, cols]) => {
        const rows = Math.max(1, Math.round(cols * ch / cw));
        return { label, cols, rows };
    });

    return {
        content: [text([
            `源图      ${path.basename(file)}  ${img.width} × ${img.height}`,
            `去边      ${edges ? '有纯色/透明边' : '四周没有可裁的边'} → 裁后 ${cw} × ${ch}（${(cw / ch).toFixed(3)} : 1）`,
            `建议格数  40 左右起步，成品约单板 1~4 块`,
            `自动推算  cols=${autoCols} rows=${autoRows}（每格约 12px）`,
            `颜色估计  ${uniq.size} 种（${probeCols} 格取样，只作参考）`,
            '',
            '常见尺寸：',
            ...boards.map(b => `  ${b.label.padEnd(16)} cols=${b.cols} rows=${b.rows}`),
            '',
            '格式化参数（可直接给 make_pattern 用）：',
            JSON.stringify({
                image: file,
                cols: autoCols,
                rows: autoRows,
                crop: edges ? 'auto' : 'full',
                palette: DEFAULT_PALETTE
            }, null, 2)
        ].join('\n'))]
    };
}

function cropWithRect(img, rect) {
    if (rect.x === 0 && rect.y === 0 && rect.w === 1 && rect.h === 1) return img;
    const p = rectToPixels(img, rect);
    const out = new Uint8ClampedArray(p.w * p.h * 4);
    for (let row = 0; row < p.h; row++) {
        const s = ((p.y + row) * img.width + p.x) * 4;
        out.set(img.data.subarray(s, s + p.w * 4), row * p.w * 4);
    }
    return { width: p.w, height: p.h, data: out };
}

const SHEET_STYLES = ['color-code', 'color', 'symbol'];
const SHEET_SHAPES = ['round-square', 'square', 'ring'];
const SHEET_LEGENDS = ['bottom', 'side', 'wrap', 'none'];

/**
 * 出图参数（展示层）。
 * 这些不影响色号矩阵，只影响那张 PNG 长什么样 —— 所以不进图纸 id。
 */
function sheetOptionsOf(a) {
    const o = {};

    // cell 是旧名字，保留兼容
    const bead = intIn(a.bead !== undefined ? a.bead : a.cell, 8, 60);
    if (bead) o.bead = bead;

    if (SHEET_STYLES.includes(a.style)) o.style = a.style;
    if (SHEET_SHAPES.includes(a.shape)) o.shape = a.shape;
    if (SHEET_LEGENDS.includes(a.legend)) o.legend = a.legend;
    if (a.legendSplit === 'fill' || a.legendSplit === 'even') o.legendSplit = a.legendSplit;

    // 传空字符串就是「不要水印」，这时左上角会退回显示标题
    if (typeof a.watermark === 'string') o.watermark = a.watermark.slice(0, 60);
    else o.watermark = 'dsf3d.pages.dev';

    if (a.coords === false) o.coords = false;
    if (a.grid === false) o.grid = false;
    if (a.bigGrid === true) o.bigGrid = true;
    if (typeof a.emptyColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(a.emptyColor)) o.emptyColor = a.emptyColor;

    return o;
}

async function toolMakePattern(args) {
    const file = resolvePath(args.image);
    const buffer = fs.readFileSync(file);
    const img = await decodeImage(file);

    const params = {
        crop: normCrop(args.crop),
        cols: intIn(args.cols, 1, 400),
        rows: intIn(args.rows, 1, 400),
        block: intIn(args.block, 2, 200) || 12,
        lock: args.lock === true,
        method: METHODS.includes(args.method) ? args.method : 'majority',
        contrast: args.contrast === true,
        contrastFactor: Math.min(3, Math.max(0.5, num(args.contrastFactor, 1.15))),
        palette: getPalette(args.palette).key,
        mapping: MAPPINGS.includes(args.mapping) ? args.mapping : 'cie2000',
        // 色板里本来就存在几乎同色的两号（如 H1/H2 双白）。默认按 ΔE<2 合并，
        // 否则图纸上会出现"两种白"各几百颗，实际买豆却是一种。
        mergeNear: args.mergeNear === false ? 0 : num(args.mergeNear, 3),
        // 近白抠底：白底不是要拼的豆。给 0 关闭（默认），给 246 之类即把近白抠成透明
        transparentWhite: intIn(args.transparentWhite, 0, 255) || 0
    };

    const t0 = Date.now();
    const result = run(img, params);
    const title = (typeof args.title === 'string' && args.title.trim())
        ? args.title.trim().slice(0, 60)
        : path.basename(file).replace(/\.[^.]+$/, '');

    const out = writePattern({
        sourcePath: file,
        sourceHash: store.hashSource(buffer),
        source: {
            path: file,
            width: img.width,
            height: img.height,
            bytes: buffer.length,
            hash: store.hashSource(buffer)   // 源图指纹留在记录里，换色板时不必再读一遍大图
        },
        params: { ...params, crop: result.crop.mode === 'rect' ? result.crop.rect : params.crop },
        sheetOpts: sheetOptionsOf(args),
        grid: result.grid,
        perler: result.perler,
        stats: result.stats,
        title
    });

    return { content: [image(out.png.buffer), text(summaryText(out))] };
}

async function toolRemapPattern(args) {
    const id = String(args.pattern || '').trim();
    const rec = store.readPattern(id);
    const grid = store.loadGrid(id, rec);

    const params = {
        ...rec.params,
        palette: args.palette ? getPalette(args.palette).key : rec.params.palette,
        mapping: MAPPINGS.includes(args.mapping) ? args.mapping : rec.params.mapping,
        mergeNear: args.mergeNear === false ? 0
            : (args.mergeNear === undefined ? (rec.params.mergeNear || 0) : num(args.mergeNear, 2))
    };

    const perler = mapPerler(grid, {
        palette: params.palette,
        method: params.mapping,
        mergeNear: params.mergeNear || 0,
        transparentWhite: params.transparentWhite || 0
    });
    const stats = perlerStats(perler, params.palette);

    const out = writePattern({
        sourcePath: rec.source.path,
        sourceHash: rec.source.hash || store.hashSource(fs.readFileSync(rec.source.path)),
        source: rec.source,
        params,
        sheetOpts: rec.params.sheet || {},
        grid,
        perler,
        stats,
        title: rec.title
    });

    return {
        content: [image(out.png.buffer), text([
            summaryText(out),
            '',
            `换色板不重新解码源图，只重跑配豆（${grid.cols}×${grid.rows} 格）。`
        ].join('\n'))]
    };
}

async function toolGetStats(args) {
    const id = String(args.pattern || '').trim();
    const rec = store.readPattern(id);
    const s = rec.stats;

    const lines = s.rows.map((r, i) =>
        `${String(i + 1).padStart(2)}. ${String(r.code).padEnd(6)} ${r.hex}  ${String(r.count).padStart(5)} 颗  ${(r.count / s.beads * 100).toFixed(1)}%`);

    return {
        content: [text([
            `${rec.title}  ${rec.grid.cols} × ${rec.grid.rows} = ${(rec.grid.cols * rec.grid.rows).toLocaleString()} 格`,
            `色板 ${rec.params.palette} · 用色 ${s.colors} 种 · 共 ${s.beads} 颗 · 29×29 板约 ${s.boards.standard29} 块`,
            '',
            ...lines,
            '',
            `CSV：${path.relative(store.ROOT, rec.files.csv).replace(/\\/g, '/')}`
        ].join('\n'))]
    };
}

async function toolExportPattern(args) {
    const id = String(args.pattern || '').trim();
    const rec = store.readPattern(id);
    const format = ['png', 'csv', 'json'].includes(args.format) ? args.format : 'png';
    const src = rec.files[format];

    if (!fs.existsSync(src)) throw new Error(`图纸 ${id} 没有 ${format} 产物，请重新生成。`);

    if (args.dest) {
        const dest = path.isAbsolute(args.dest) ? args.dest : path.resolve(store.ROOT, args.dest);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
        const content = [text(`已导出 ${format.toUpperCase()}：${dest}`)];
        if (format === 'png') content.push(image(fs.readFileSync(dest)));
        return { content };
    }

    const content = [text(`${format.toUpperCase()} 路径：${src}`)];
    if (format === 'png') content.push(image(fs.readFileSync(src)));
    return { content };
}

async function toolExportBoards(args) {
    const id = String(args.pattern || '').trim();
    const rec = store.readPattern(id);
    const grid = store.loadGrid(id, rec);

    const size = intIn(args.size, 5, 100) || 29;
    const overlap = intIn(args.overlap, 0, 5) || 0;
    const paletteKey = args.palette ? getPalette(args.palette).key : rec.params.palette;

    // 复用已存的 grid.bin，不重新解码源图；换色板也只重跑配豆
    const perler = mapPerler(grid, {
        palette: paletteKey,
        method: rec.params.mapping || 'cie2000',
        mergeNear: rec.params.mergeNear || 0
    });
    const pal = getPalette(paletteKey);

    const boards = renderBoards(perler, {
        size,
        overlap,
        palMap: palMapOf(pal),
        title: rec.title,
        bead: intIn(args.bead, 8, 48) || 26
    });

    const pdf = await boardsToPdf(boards, { title: rec.title });

    const dest = args.dest
        ? (path.isAbsolute(args.dest) ? args.dest : path.resolve(store.ROOT, args.dest))
        : path.join(store.dirOf(id), `boards-${size}${overlap ? '_ov' + overlap : ''}.pdf`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, pdf);

    const cover = boards.pages.reduce(
        (n, p) => n + p.w * p.h, 0);

    return {
        content: [text([
            `已出分板 PDF：${path.relative(store.ROOT, dest).replace(/\\/g, '/')}`,
            `标题      ${rec.title}`,
            `整图      ${perler.cols} × ${perler.rows} 格 · ${paletteKey}`,
            `分板      每块 ${size}×${size}${overlap ? ` · 相邻重叠 ${overlap} 格` : ''} → ${boards.nCols} 列 × ${boards.nRows} 行 = ${boards.pages.length} 页 A4`,
            `覆盖      ${cover.toLocaleString()} 格${overlap ? `（含重叠 ${overlap} 格 × ${boards.nCols * boards.nRows} 块）` : ''}`,
            `文件      ${(pdf.length / 1024 / 1024).toFixed(2)} MB · A4 纵向 210×297mm`,
            '',
            '每页含：全局行列号标尺（第 3 页从 59 起，不是 1）+ 本页用色条 + 「第 x / 共 y 页」+ 左右上下接哪一页。',
            '第 1 页额外带完整图例。',
            '',
            '分页清单：',
            ...boards.pages.map(p =>
                `  ${p.page}. ${p.label.padEnd(3)} ${String(p.w * p.h).padStart(4)} 格 · ` +
                `${p.colStart + 1}–${p.colStart + p.w} 列 × ${p.rowStart + 1}–${p.rowStart + p.h} 行` +
                (p.neighbor.length ? ` · ${p.neighbor.join(' ')}` : '')
            )
        ].join('\n'))]
    };
}

/* ---------- 批量 ---------- */

async function toolMakePatternBatch(args) {
    // 一份共用参数，喂给每个变体；变体里同名的键覆盖它
    const base = {
        palette: getPalette(args.palette).key,
        mapping: MAPPINGS.includes(args.mapping) ? args.mapping : undefined,
        method: METHODS.includes(args.method) ? args.method : undefined,
        crop: args.crop ? normCrop(args.crop) : undefined,
        contrast: args.contrast === true ? true : undefined,
        mergeNear: args.mergeNear === false ? false
            : (args.mergeNear === undefined ? 3 : num(args.mergeNear, 3)),
        transparentWhite: intIn(args.transparentWhite, 0, 255) || 0,
        ...sheetOptionsOf(args)
    };
    for (const k of Object.keys(base)) if (base[k] === undefined) delete base[k];

    const t0 = Date.now();
    const res = await runBatch({
        inputs: args.images,
        base,
        variants: Array.isArray(args.variants) ? args.variants : undefined,
        grids: Array.isArray(args.grids) ? args.grids : undefined,
        palettes: Array.isArray(args.palettes) ? args.palettes : undefined,
        concurrency: intIn(args.concurrency, 1, 4) || 2,
        outDir: args.outDir,
        copy: args.copy !== false
    });
    const ms = Date.now() - t0;

    const rel = (p) => path.relative(store.ROOT, p).replace(/\\/g, '/');

    // 同一张源图的结果排在一起，人才能横向比较「40 格和 58 格差在哪」
    const byInput = new Map();
    for (const r of res.ok) {
        const k = path.basename(r.input);
        if (!byInput.has(k)) byInput.set(k, []);
        byInput.get(k).push(r);
    }

    const lines = [];
    for (const [name, rows] of byInput) {
        lines.push(`【${name}】`);
        for (const r of rows) {
            lines.push(`  ${String(r.variant).padEnd(12)} ${String(r.cols + '×' + r.rows).padStart(8)}  ` +
                `${r.palette.padEnd(10)} ${String(r.colors).padStart(3)}色 ${String(r.beads).padStart(6)}颗  ` +
                `${String(r.boards29).padStart(3)}板  ${r.id}`);
        }
    }

    if (res.failures.length) {
        lines.push('', `失败 ${res.failures.length} 张：`);
        for (const f of res.failures) {
            lines.push(`  ${path.basename(f.input)} · ${f.variant} → ${f.error}`);
        }
    }

    const aliases = res.variants.filter(v => v.aliases.length > 1);
    if (aliases.length) {
        lines.push('', '参数完全相同的变体已合并，只跑一次：');
        for (const v of aliases) lines.push(`  ${v.aliases.join(' / ')}`);
    }

    return {
        content: [text([
            `✓ 批量完成：${res.ok.length}/${res.total} 张 · ${res.inputs.length} 图 × ${res.variants.length} 变体 · ${(ms / 1000).toFixed(1)}s`,
            `输出目录  ${rel(res.outDir)}`,
            `清单      ${rel(path.join(res.outDir, 'manifest.json'))}`,
            `汇总表    ${rel(path.join(res.outDir, 'summary.csv'))}（Excel 直接开）`,
            '',
            ...lines,
            '',
            '每张图都按普通图纸落在 out/patterns/<id>/ 里，可以接着 remap_pattern / get_stats / export_boards。',
            '要单看某一张的原图，用 export_pattern 传它的 id。'
        ].join('\n'))]
    };
}

async function toolListPatterns(args) {    const limit = intIn(args.limit, 1, 100) || 20;
    const items = store.listPatterns(limit);
    if (!items.length) {
        return { content: [text('还没有生成过图纸。用 make_pattern 传一张图片路径就能开始。')] };
    }
    const lines = items.map(it =>
        `${it.id}  ${String(it.cols).padStart(3)}×${String(it.rows).padEnd(3)} ${it.palette.padEnd(10)} ${String(it.colors).padStart(3)} 色 ${String(it.beads).padStart(6)} 颗  ${it.title}`);
    return {
        content: [text([
            `最近 ${items.length} 张图纸：`,
            ...lines,
            '',
            '用 get_stats / remap_pattern / export_pattern 时传上面的 id。'
        ].join('\n'))]
    };
}

/* ---------- 说明书 ---------- */

const pngPathDesc = '图片路径，绝对路径最稳（相对路径按项目根解）。支持 PNG / JPG / WebP。';

const TOOLS = [
    {
        name: 'list_palettes',
        title: '列出可用色板',
        description: '列出所有拼豆色板（key、色数、中文名）以及可选的配豆算法和像素化取样方式。开工前先调一次，别猜色板 key。',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false }
    },
    {
        name: 'inspect_image',
        title: '读图体检',
        description: '只读检查一张图片：原始尺寸、有没有纯色/透明边、裁后尺寸与宽高比、建议的格数、粗估颜色数，并直接给出可以喂给 make_pattern 的参数。做图纸前建议先调这个，避免盲选格数。',
        inputSchema: {
            type: 'object',
            properties: { image: { type: 'string', description: pngPathDesc } },
            required: ['image'],
            additionalProperties: false
        }
    },
    {
        name: 'make_pattern',
        title: '生成拼豆图纸',
        description: '核心工具：一张图 → 一份拼豆图纸。内部完成 裁切 → 像素化 → 匹配色板色号 → 出可打印 PNG。**出图用的是网页「下载图纸」同一套排版**（水印、[WxH/N颗/M色] 摘要、四边行列标尺、颜色图例），不是另画的。返回图纸图片 + 网格/用色/分板统计 + 图纸 id。cols 和 rows 只给一个时，另一边按图片比例自动推。',
        inputSchema: {
            type: 'object',
            properties: {
                image: { type: 'string', description: pngPathDesc },
                cols: { type: 'integer', minimum: 1, maximum: 400, description: '横向格数。拼豆常用 29/40/48/58/64/80。' },
                rows: { type: 'integer', minimum: 1, maximum: 400, description: '纵向格数。省略则按图片比例自动推算。' },
                block: { type: 'integer', minimum: 2, maximum: 200, description: '不给 cols/rows 时，按「每格多少源图像素」推格数，默认 12。' },
                palette: { type: 'string', description: `色板 key，默认 ${DEFAULT_PALETTE}。可用值见 list_palettes。` },
                mapping: { type: 'string', enum: MAPPINGS, description: '配豆算法。默认 cie2000（最准）。cie2000-smoothed 会去掉孤立单点，小格子时色号更整齐。' },
                mergeNear: { type: ['number', 'boolean'], description: '近色合并阈值（ΔE2000），默认 3。色板里几乎同色的两号（如双白 H1/H2）会并成一个，避免图纸上出现两种白。给 false 或 0 关闭。' },
                transparentWhite: { type: 'integer', minimum: 0, maximum: 255, description: '近白抠底阈值（0~255，0=关闭）。白底商品图传给 240~250，整格几乎全白的格子会留空、不配豆，图例里就不会有上千颗白豆。' },
                method: { type: 'string', enum: METHODS, description: '像素化取样。默认 majority。' },
                crop: {
                    description: '裁切方式：full 整张（默认）、auto 自动去纯色/透明边、或给归一化矩形 {x,y,w,h}（0~1）。',
                    anyOf: [
                        { type: 'string', enum: ['full', 'auto'] },
                        {
                            type: 'object',
                            properties: {
                                x: { type: 'number' }, y: { type: 'number' },
                                w: { type: 'number' }, h: { type: 'number' }
                            },
                            required: ['x', 'y', 'w', 'h']
                        }
                    ]
                },
                contrast: { type: 'boolean', description: '开轻度对比度增强，颜色发灰的照片可以试。默认关。' },
                contrastFactor: { type: 'number', minimum: 0.5, maximum: 3, description: '对比度系数，默认 1.15。' },
                bead: { type: 'integer', minimum: 8, maximum: 60, description: '图纸每格像素，默认 30（和网页默认一致）。格子越小图越紧凑，但色号文字会看不清。' },
                cell: { type: 'integer', minimum: 8, maximum: 60, description: 'bead 的旧名字，等价。' },
                style: { type: 'string', enum: SHEET_STYLES, description: '格子样式：color-code 底色+色号（默认）、color 纯色、symbol 白底黑字。' },
                shape: { type: 'string', enum: SHEET_SHAPES, description: '豆子形状：round-square 圆角方（默认）、square 正方、ring 环形。' },
                legend: { type: 'string', enum: SHEET_LEGENDS, description: '颜色图例位置：bottom 底部（默认）、side 右侧、wrap 环绕、none 不要。' },
                watermark: { type: 'string', description: '左上角水印文字，默认 dsf3d.pages.dev。传空字符串则不显示水印、改显示标题。' },
                coords: { type: 'boolean', description: '四边行列标尺，默认开。座位表/数格子靠它。' },
                grid: { type: 'boolean', description: '网格线，默认开。' },
                bigGrid: { type: 'boolean', description: '每 5 格的加粗辅助线，默认关。' },
                title: { type: 'string', description: '图纸标题，默认取文件名。只在没有水印时显示在左上角。' }
            },
            required: ['image'],
            additionalProperties: false
        }
    },
    {
        name: 'remap_pattern',
        title: '换色板重配',
        description: '对已有图纸换色板或换配豆算法，只重跑配豆，不重新解码源图。想「用更少颜色」「换成 Mard 72」时用这个，比重新 make_pattern 快。',
        inputSchema: {
            type: 'object',
            properties: {
                pattern: { type: 'string', description: '图纸 id（p_xxxxxxxxxx），来自 make_pattern 或 list_patterns。' },
                palette: { type: 'string', description: '新色板 key。' },
                mapping: { type: 'string', enum: MAPPINGS, description: '新的配豆算法。' },
                mergeNear: { type: ['number', 'boolean'], description: '近色合并阈值（ΔE2000）。省略则沿用原图纸设置。' }
            },
            required: ['pattern'],
            additionalProperties: false
        }
    },
    {
        name: 'get_stats',
        title: '用色清单',
        description: '查一张图纸的完整用色表：每个色号、HEX、颗数、占比，以及总颗数和需要几块 29×29 标准板。买豆/备料时用。',
        inputSchema: {
            type: 'object',
            properties: { pattern: { type: 'string', description: '图纸 id。' } },
            required: ['pattern'],
            additionalProperties: false
        }
    },
    {
        name: 'export_pattern',
        title: '导出产物',
        description: '把图纸导出成 PNG（可打印）/ CSV（Excel 用色清单）/ JSON（全部参数）到指定路径。不传 dest 就返回仓库里已有的路径（PNG 会顺便显示图片）。',
        inputSchema: {
            type: 'object',
            properties: {
                pattern: { type: 'string', description: '图纸 id。' },
                format: { type: 'string', enum: ['png', 'csv', 'json'], description: '默认 png。' },
                dest: { type: 'string', description: '目标路径（含文件名）。相对路径按项目根解。' }
            },
            required: ['pattern'],
            additionalProperties: false
        }
    },
    {
        name: 'export_boards',
        title: '出分板 A4 PDF',
        description: '把一张图纸按标准板切块，每块印成一页 A4，合成一个 PDF。100 格以上的图纸整张塞进一页 A4 每格只有 1.7mm、色号看不清，拆页后能看清大概。每页带全局行列号、本页用色、页码和邻页提示。' +
            '**注意：页面按 150dpi 合成，是拼装示意 / 版式核对用的，不是印刷级。** 要色号绝对清晰，用 export_pattern 出原尺寸 PNG。',
        inputSchema: {
            type: 'object',
            properties: {
                pattern: { type: 'string', description: '图纸 id（p_xxxxxxxxxx），来自 make_pattern 或 list_patterns。' },
                size: { type: 'integer', minimum: 5, maximum: 100, description: '每块边长（格），默认 29（标准板）。' },
                overlap: { type: 'integer', minimum: 0, maximum: 5, description: '相邻块重叠格数，默认 0。剪纸拼接想留对齐余量时给 1。' },
                bead: { type: 'integer', minimum: 8, maximum: 48, description: '每格像素，默认 26。越大打印越清晰，但页内能放的格数不会变（还是 size）。' },
                palette: { type: 'string', description: '换色板重新配豆（可选，默认沿用原图）。' },
                dest: { type: 'string', description: 'PDF 存放路径。省略则放到图纸目录下 boards-29.pdf。' }
            },
            required: ['pattern'],
            additionalProperties: false
        }
    },
    {
        name: 'make_pattern_batch',
        title: '批量出图（参数矩阵）',
        description: '一次跑「多张图 × 多套参数」，用来横向比较和批量交付，不是拿来出单张的（单张用 make_pattern 更快拿到图）。' +
            '典型用法：grids=[40,48,58] 让同一张图出三档粗细；images 给一个目录，把整批素材一次做完。' +
            '同一张源图只解码一次；某一张失败不影响其它张（失败原因写进返回结果）。' +
            '每张都按普通图纸落在 out/patterns/ 里，产物另在输出目录里放一份扁平副本 + manifest.json + summary.csv。' +
            '**只返回汇总表，不返回图片本身**——要看某一张，拿表里的 id 去调 export_pattern。' +
            `单次上限 ${MAX_RUNS} 张（图数 × 变体数），超了请拆批。`,
        inputSchema: {
            type: 'object',
            properties: {
                images: {
                    description: '图片来源：单个文件路径、目录（取目录下所有 png/jpg/webp/bmp）、通配符（如 ./imgs/*.png），或它们的数组。',
                    anyOf: [
                        { type: 'string' },
                        { type: 'array', items: { type: 'string' } }
                    ]
                },
                variants: {
                    type: 'array',
                    description: '显式变体列表。每个变体是「基础参数的部分覆盖 + name」，例如 [{name:"细",cols:64},{name:"粗",cols:40,palette:"mard72"}]。给了这个就不用 grids/palettes。',
                    items: {
                        type: 'object',
                        properties: {
                            name: { type: 'string', description: '变体名，进文件名和汇总表。省略则按参数自动生成。' }
                        },
                        additionalProperties: true
                    }
                },
                grids: {
                    type: 'array',
                    items: { type: 'integer', minimum: 1, maximum: 400 },
                    description: '格数档位，如 [40,48,58]。与 palettes 取笛卡尔积。每个档位只当 cols 用，rows 按源图比例推。'
                },
                palettes: {
                    type: 'array',
                    items: { type: 'string' },
                    description: '色板档位，如 ["mard221","mard72"]。与 grids 取笛卡尔积；都不给就沿用 palette。'
                },
                concurrency: { type: 'integer', minimum: 1, maximum: 4, description: '并发数，默认 2。设太高反而抢内存变慢。' },
                outDir: { type: 'string', description: '输出目录，默认 out/batch/<时间戳>/。相对路径按项目根解。' },
                copy: { type: 'boolean', description: '是否在输出目录里放一份扁平 PNG 副本（默认 true）。只要仓库里的图就传 false。' },

                palette: { type: 'string', description: '所有变体共用的色板，默认 mard221。' },
                mapping: { type: 'string', enum: MAPPINGS, description: '配豆算法，默认 cie2000。' },
                mergeNear: { type: ['number', 'boolean'], description: '近色合并阈值，默认 3。传 false 关闭。' },
                transparentWhite: { type: 'integer', minimum: 0, maximum: 255, description: '近白抠底阈值，默认 0（关）。白底素材这批都传 246。' },
                method: { type: 'string', enum: METHODS, description: '像素化取样，默认 majority。' },
                crop: {
                    description: '裁切方式，默认 full。这批素材都是白底居中物件时，传 auto 一次全裁。',
                    anyOf: [
                        { type: 'string', enum: ['full', 'auto'] },
                        {
                            type: 'object',
                            properties: {
                                x: { type: 'number' }, y: { type: 'number' },
                                w: { type: 'number' }, h: { type: 'number' }
                            },
                            required: ['x', 'y', 'w', 'h']
                        }
                    ]
                },
                contrast: { type: 'boolean', description: '开轻度对比度增强，默认关。' },
                bead: { type: 'integer', minimum: 8, maximum: 60, description: '每格像素，默认 30。批量比较形态时给小一点（如 18），图更小更好翻。' },
                style: { type: 'string', enum: SHEET_STYLES, description: '格子样式，默认 color-code。' },
                shape: { type: 'string', enum: SHEET_SHAPES, description: '豆子形状，默认 round-square。' },
                legend: { type: 'string', enum: SHEET_LEGENDS, description: '图例位置，默认 bottom。' },
                watermark: { type: 'string', description: '左上角水印，默认 dsf3d.pages.dev。' },
                coords: { type: 'boolean', description: '四边行列标尺，默认开。' },
                grid: { type: 'boolean', description: '网格线，默认开。' }
            },
            required: ['images'],
            additionalProperties: false
        }
    },
    {
        name: 'list_patterns',
        title: '历史图纸',
        description: '列出最近生成过的图纸（id、尺寸、色板、用色数、颗数、标题）。想接着改之前做过的图时先看这个。',
        inputSchema: {
            type: 'object',
            properties: { limit: { type: 'integer', minimum: 1, maximum: 100, description: '默认 20。' } },
            additionalProperties: false
        }
    }
];

const HANDLERS = {
    list_palettes: toolListPalettes,
    inspect_image: toolInspectImage,
    make_pattern: toolMakePattern,
    remap_pattern: toolRemapPattern,
    get_stats: toolGetStats,
    export_pattern: toolExportPattern,
    export_boards: toolExportBoards,
    make_pattern_batch: toolMakePatternBatch,
    list_patterns: toolListPatterns
};

module.exports = { TOOLS, HANDLERS, MAPPINGS, METHODS };
