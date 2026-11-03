/**
 * build-gallery.js — 从 sample-patterns.json 派生主页用的图纸数据
 *
 * 为什么不在运行时拆：
 *   线上是 Cloudflare Pages 纯静态，没有后端。
 *
 * 所以这里做两件事：
 *   1. 给每张图纸算一个内容哈希 id（数组顺序变了 id 也不变）
 *   2. 按 data/home.json 引用，产出
 *        data/gallery-home.json  首页要用的那几张（几十 KB）
 *        data/gallery-all.json   全部（给「更多图纸」）
 *
 * 主文件 sample-patterns.json 保持唯一真相，管理页照旧读写它，
 * 这两个产物只是派生物，不进管理流程。
 *
 * 用法：node tools/build-gallery.js
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const PATTERNS_FILE = path.join(ROOT, 'sample-patterns.json');
const HOME_FILE = path.join(ROOT, 'data', 'home.json');
const OUT_HOME = path.join(ROOT, 'data', 'gallery-home.json');
const OUT_ALL = path.join(ROOT, 'data', 'gallery-all.json');

const MAGIC = 'INFOPAPER_V1:';
const HOME_MIN = 12;          // 首页至少准备这么多张，给自动布局留余量

function patternId(s) {
    return crypto.createHash('sha1').update(String(s || '')).digest('hex').slice(0, 12);
}

/** 只取宽高，不整解 —— 省 CPU */
function metaOf(packed) {
    try {
        if (typeof packed === 'string' && packed.startsWith(MAGIC)) {
            const json = zlib.gunzipSync(Buffer.from(packed.slice(MAGIC.length), 'base64')).toString('utf8');
            const obj = JSON.parse(json);
            const m = obj && obj.metadata;
            if (m && m.width && m.height) {
                return { w: m.width, h: m.height, colorSet: m.colorSet || '' };
            }
        }
    } catch (_) { /* 解不开就当没有元信息 */ }
    return { w: 0, h: 0, colorSet: '' };
}

function readJSON(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (_) {
        return fallback;
    }
}

function build() {
    if (!fs.existsSync(PATTERNS_FILE)) {
        throw new Error('找不到 sample-patterns.json');
    }

    const raw = readJSON(PATTERNS_FILE, []);
    const homeCfg = readJSON(HOME_FILE, { items: [] });

    const all = raw.map((p, i) => {
        const id = patternId(p.packedData);
        const meta = metaOf(p.packedData);
        return {
            id,
            index: i,
            w: meta.w,
            h: meta.h,
            colorSet: meta.colorSet,
            bg: !!p.bg,
            packedData: p.packedData
        };
    });

    // 首页配置里引用了哪些（顺序就是摆位顺序）
    const refOrder = [];
    (homeCfg.items || []).forEach((it) => {
        if (it && it.id && refOrder.indexOf(it.id) < 0) refOrder.push(it.id);
    });

    const byId = new Map(all.map(p => [p.id, p]));
    const picked = [];
    const seen = new Set();

    refOrder.forEach((id) => {
        const p = byId.get(id);
        if (p && !seen.has(id)) {
            seen.add(id);
            picked.push(p);
        }
    });

    // 没摆过东西（或者摆得不够）→ 补齐，首页才不至于空着
    if (picked.length < HOME_MIN) {
        const bgs = all.filter(p => p.bg);
        // 背景图纸优先入围（首页要拿它当底纹）
        bgs.forEach((p) => {
            if (!seen.has(p.id) && picked.length < HOME_MIN) {
                seen.add(p.id);
                picked.push(p);
            }
        });
        for (const p of all) {
            if (picked.length >= HOME_MIN) break;
            if (seen.has(p.id)) continue;
            seen.add(p.id);
            picked.push(p);
        }
    }

    const home = {
        version: 1,
        generatedAt: new Date().toISOString(),
        source: 'sample-patterns.json',
        items: picked
    };

    const full = {
        version: 1,
        generatedAt: new Date().toISOString(),
        source: 'sample-patterns.json',
        total: all.length,
        items: all
    };

    fs.mkdirSync(path.dirname(OUT_HOME), { recursive: true });
    fs.writeFileSync(OUT_HOME, JSON.stringify(home), 'utf8');
    fs.writeFileSync(OUT_ALL, JSON.stringify(full), 'utf8');

    const kb = (f) => (fs.statSync(f).size / 1024).toFixed(1) + ' KB';
    console.log('[gallery] 图纸总数 ' + all.length);
    console.log('[gallery] 首页 ' + picked.length + ' 张 → ' + path.relative(ROOT, OUT_HOME) + '  ' + kb(OUT_HOME));
    console.log('[gallery] 全部 ' + all.length + ' 张 → ' + path.relative(ROOT, OUT_ALL) + '  ' + kb(OUT_ALL));

    return { home, full };
}

module.exports = build;

if (require.main === module) {
    build();
}
