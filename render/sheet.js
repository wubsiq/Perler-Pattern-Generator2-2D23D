/* =============================================================
 * render/sheet.js —— 出图（复用网页那一套，不另写一份）
 *
 * 关键点：这里不放任何绘制逻辑。
 * 它把 js/editor.js 里第 13 节「图纸渲染」的源码原样切出来，
 * 在 Node 里用 @napi-rs/canvas 当画布执行。
 *
 * 为什么这么做：
 *   之前我自己写过一个 renderPattern，结果 MCP 出的图和网页导出的
 *   根本不是一个东西（没有水印、没有四边标尺、没有 chip 图例）。
 *   只要存在第二份绘制代码，就一定会跑偏。
 *
 * 代价：依赖 js/editor.js 里的章节标记。标记被改动时会立刻抛错，
 * 而不是悄悄用一份过时的副本继续跑。
 * ============================================================= */

'use strict';

const fs = require('fs');
const path = require('path');
const { createCanvas, GlobalFonts } = require('@napi-rs/canvas');

const EDITOR_PATH = path.join(__dirname, '..', 'js', 'editor.js');

const SEC_START = '* 13. 图纸渲染';
const SEC_END = '* 14. 抽屉 / 弹层';

/**
 * 网页里字体写的是 `system-ui, sans-serif`，浏览器会按字形做中文回退，
 * 而 canvas 实现不会——不显式给一个带中文字形的族，摘要里的「颗/色」
 * 和图例标题会全部变成方块。
 * 所以这里把系统里能用的中文字体注册成 system-ui 这个别名。
 */
const CJK_FONTS = [
    'C:/Windows/Fonts/msyh.ttc',
    'C:/Windows/Fonts/msyhbd.ttc',
    'C:/Windows/Fonts/Deng.ttf',
    'C:/Windows/Fonts/simhei.ttf',
    '/System/Library/Fonts/PingFang.ttc',
    '/System/Library/Fonts/STHeiti Medium.ttc',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc'
];

let fontsReady = false;
function ensureFonts() {
    if (fontsReady) return;
    try { GlobalFonts.loadSystemFonts(); } catch (_) { /* 拿不到系统字体就用内置兜底 */ }

    for (const file of CJK_FONTS) {
        try {
            if (!fs.existsSync(file)) continue;
            GlobalFonts.registerFromPath(file, 'system-ui');
            break;
        } catch (_) { /* 这个字体不可用就试下一个 */ }
    }

    fontsReady = true;
}

/** 切一个具名函数的源码（按花括号配平，够处理这几个简单函数） */
function sliceFn(src, name) {
    const key = `function ${name}(`;
    const i = src.indexOf(key);
    if (i < 0) throw new Error(`js/editor.js 里找不到 ${name}()，图纸渲染逻辑可能被改过`);
    let k = src.indexOf('{', i);
    let depth = 0;
    for (; k < src.length; k++) {
        const ch = src[k];
        if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (!depth) break; }
    }
    if (depth !== 0) throw new Error(`切 ${name}() 时花括号没配平`);
    return src.slice(i, k + 1);
}

let FACTORY = null;

/** 编译一次，返回 (document, D, PAL_MAP) => { renderChart, OPT } */
function factory() {
    if (FACTORY) return FACTORY;

    const src = fs.readFileSync(EDITOR_PATH, 'utf8');

    const iSec = src.indexOf(SEC_START);
    if (iSec < 0) throw new Error(`js/editor.js 里找不到「${SEC_START}」章节，无法复用出图代码`);

    const iOpt = src.indexOf('const OPT = {', iSec);
    if (iOpt < 0) throw new Error('第 13 节里找不到 OPT 默认值');

    const iNext = src.indexOf(SEC_END, iOpt);
    if (iNext < 0) throw new Error(`js/editor.js 里找不到「${SEC_END}」章节，无法确定第 13 节的结尾`);

    // 往上退到下一节注释的 /* ==== 开头
    const iCut = src.lastIndexOf('/* ====', iNext);
    if (iCut <= iOpt) throw new Error('第 13 节的章节边界异常');

    const section = src.slice(iOpt, iCut);

    // renderChart / paintBead 依赖的几个小工具在别处，按源码切过来
    const helpers = [
        'const clamp = (v, a, b) => Math.min(b, Math.max(a, v));',
        sliceFn(src, 'hexToRgb'),
        sliceFn(src, 'luminance'),
        sliceFn(src, 'roundRect'),
        sliceFn(src, 'lidx')
    ].join('\n\n');

    const body = `${helpers}\n\n${section}\n\nreturn { renderChart, OPT };`;
    FACTORY = new Function('document', 'D', 'PAL_MAP', body);
    return FACTORY;
}

// 网页里 document.createElement('canvas') 拿到的画布，在 Node 里换成 napi 画布
const DOC_SHIM = {
    createElement(tag) {
        if (String(tag).toLowerCase() !== 'canvas') {
            throw new Error(`出图只需要 canvas，不需要 <${tag}>`);
        }
        return createCanvas(1, 1);
    }
};

/**
 * 出一张和网页「下载图纸」完全一致的图
 *
 * @param {{cols:number,rows:number,codes:string[]}} perler
 * @param {{
 *   title?:string, watermark?:string, bead?:number,
 *   style?:'color-code'|'color'|'symbol', shape?:'round-square'|'square'|'ring',
 *   legend?:'bottom'|'side'|'wrap'|'none', legendSplit?:'even'|'fill',
 *   grid?:boolean, gridColor?:string, gridWidth?:number,
 *   coords?:boolean, coordColor?:string,
 *   bigGrid?:boolean, bigGridColor?:string, bigGridSize?:number, bigGridWidth?:number,
 *   emptyColor?:string
 * }} opts
 * @returns {{buffer:Buffer,width:number,height:number,meta:object}}
 */
function renderSheet(perler, opts = {}) {
    ensureFonts();

    const D = {
        cols: perler.cols,
        rows: perler.rows,
        grid: perler.codes,
        name: opts.title || '',
        // 分板出图：这一页是整图的第几个块，标尺要接着全局往下数
        coordOffsetX: perler.coordOffsetX || 0,
        coordOffsetY: perler.coordOffsetY || 0
    };

    const PAL_MAP = opts.palMap || new Map();

    const { renderChart, OPT } = factory()(DOC_SHIM, D, PAL_MAP);

    // OPT 是网页里的默认值；外部只覆盖明确传了的项
    const o = { ...OPT };
    const keys = [
        'bead', 'style', 'shape', 'legend', 'emptyColor', 'grid', 'gridColor', 'gridWidth',
        'coords', 'coordColor', 'bigGrid', 'bigGridColor', 'bigGridSize', 'bigGridWidth',
        'watermark', 'wrapSplit'
    ];
    for (const k of keys) {
        if (opts[k] !== undefined && opts[k] !== null) o[k] = opts[k];
    }
    if (opts.legendSplit) o.wrapSplit = opts.legendSplit;

    const canvas = renderChart(o);
    return {
        buffer: canvas.toBuffer('image/png'),
        width: canvas.width,
        height: canvas.height,
        meta: canvas.__meta || null
    };
}

/** 色板 → renderChart 需要的 code→{hex} 映射 */
function palMapOf(palette) {
    return new Map(palette.colors.map(c => [c.name, { code: c.name, hex: c.hex }]));
}

module.exports = { renderSheet, palMapOf, ensureFonts, EDITOR_PATH };
