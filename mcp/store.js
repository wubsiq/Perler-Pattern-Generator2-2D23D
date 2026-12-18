/* =============================================================
 * mcp/store.js —— 图纸仓库（文件即状态）
 *
 * 每个图纸一个目录：out/patterns/<id>/
 *   pattern.json   参数 + 统计 + 产物路径
 *   grid.bin       像素化后的色块矩阵（换色板时不用重新解码源图）
 *   pattern.png    可打印图纸
 *   palette.csv    用色清单
 *
 * id = hash(源图内容 + 归一化参数)，所以「同图同参」必然同 id：
 * 天然可复现、可缓存，也不需要任何内存态。
 * ============================================================= */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const OUT_DIR = process.env.DOU_OUT_DIR || path.join(ROOT, 'out');
const PATTERN_DIR = path.join(OUT_DIR, 'patterns');

const sha1 = (buf, len = 40) =>
    crypto.createHash('sha1').update(buf).digest('hex').slice(0, len);

/** 源图内容指纹 —— 只管像素字节，不管文件路径 */
function hashSource(buffer) {
    return sha1(buffer, 16);
}

/** 确定性 id：参数变了就是新图纸，参数没变就命中同一份 */
function patternId(sourceHash, params) {
    return 'p_' + sha1(Buffer.from(sourceHash + '|' + JSON.stringify(params), 'utf8'), 10);
}

const dirOf = (id) => path.join(PATTERN_DIR, id);

function ensureDir(id) {
    const d = dirOf(id);
    fs.mkdirSync(d, { recursive: true });
    return d;
}

/** {cols,rows,rgb(Uint8ClampedArray RGB),alpha(Uint8Array)} → RGBa 字节流 */
function packGrid(grid) {
    const n = grid.cols * grid.rows;
    const out = Buffer.allocUnsafe(n * 4);
    for (let i = 0; i < n; i++) {
        out[i * 4] = grid.rgb[i * 3];
        out[i * 4 + 1] = grid.rgb[i * 3 + 1];
        out[i * 4 + 2] = grid.rgb[i * 3 + 2];
        out[i * 4 + 3] = grid.alpha[i] ? 255 : 0;
    }
    return out;
}

function unpackGrid(buf, cols, rows) {
    const n = cols * rows;
    const rgb = new Uint8ClampedArray(n * 3);
    const alpha = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
        rgb[i * 3] = buf[i * 4];
        rgb[i * 3 + 1] = buf[i * 4 + 1];
        rgb[i * 3 + 2] = buf[i * 4 + 2];
        alpha[i] = buf[i * 4 + 3];
    }
    return { cols, rows, rgb, alpha };
}

/**
 * 落盘一张图纸
 * @returns {{id:string, dir:string, files:{json:string,png:string,csv:string,grid:string}}}
 */
function savePattern(id, { record, grid, pngBuffer, csvText }) {
    const dir = ensureDir(id);
    const files = {
        json: path.join(dir, 'pattern.json'),
        png: path.join(dir, 'pattern.png'),
        csv: path.join(dir, 'palette.csv'),
        grid: path.join(dir, 'grid.bin')
    };

    fs.writeFileSync(files.grid, packGrid(grid));
    fs.writeFileSync(files.png, pngBuffer);
    fs.writeFileSync(files.csv, csvText);
    fs.writeFileSync(files.json, JSON.stringify({ ...record, files }, null, 2));

    return { id, dir, files };
}

/** 读回一份图纸（不存在就抛，让工具层翻成 AI 看得懂的话） */
function readPattern(id) {
    const file = path.join(dirOf(id), 'pattern.json');
    if (!fs.existsSync(file)) {
        const err = new Error(`找不到图纸 ${id}。先调 list_patterns 看看有哪些，或者用 make_pattern 新建一张。`);
        err.code = 'NO_PATTERN';
        throw err;
    }
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    return record;
}

function loadGrid(id, record) {
    const file = path.join(dirOf(id), 'grid.bin');
    if (!fs.existsSync(file)) {
        const err = new Error(`图纸 ${id} 缺少中间数据（grid.bin），无法换色板。请用 make_pattern 重新生成。`);
        err.code = 'NO_GRID';
        throw err;
    }
    const { cols, rows } = record.grid;
    return unpackGrid(fs.readFileSync(file), cols, rows);
}

/** 最近的图纸，按目录 mtime 排 */
function listPatterns(limit = 20) {
    if (!fs.existsSync(PATTERN_DIR)) return [];
    const ids = fs.readdirSync(PATTERN_DIR).filter(d => {
        try { return fs.statSync(path.join(PATTERN_DIR, d)).isDirectory(); } catch (_) { return false; }
    });

    const items = [];
    for (const id of ids) {
        const file = path.join(PATTERN_DIR, id, 'pattern.json');
        if (!fs.existsSync(file)) continue;
        try {
            const r = JSON.parse(fs.readFileSync(file, 'utf8'));
            items.push({
                id,
                title: r.title,
                mtime: fs.statSync(file).mtimeMs,
                cols: r.grid.cols,
                rows: r.grid.rows,
                palette: r.params.palette,
                beads: r.stats.beads,
                colors: r.stats.colors,
                png: path.join(PATTERN_DIR, id, 'pattern.png')
            });
        } catch (_) { /* 坏记录直接跳过，不影响其它图纸 */ }
    }

    items.sort((a, b) => b.mtime - a.mtime);
    return items.slice(0, limit);
}

module.exports = {
    ROOT,
    OUT_DIR,
    PATTERN_DIR,
    hashSource,
    patternId,
    dirOf,
    packGrid,
    unpackGrid,
    savePattern,
    readPattern,
    loadGrid,
    listPatterns
};
