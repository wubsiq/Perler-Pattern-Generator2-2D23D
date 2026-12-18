/* =============================================================
 * render/board.js —— 分板出图（一块标准板一页 A4）
 *
 * 为什么需要：
 *   110×48 的图纸如果整张塞进一张 A4，每格只有 1.7mm，色号糊成黑点，
 *   打印出来根本没法照着拼。分板就是按标准板切开，一页一块板，
 *   每格 6mm 以上，色号看得清。
 *
 * 三条硬约束：
 *   1. 每页的四边标尺必须是**全局行列号**（第 3 页从 59 起），
 *      否则几页摊在桌上对不上位置。
 *   2. 每页要写清"第几页 / 共几页"和"左右上下接哪一页"。
 *   3. 绘制仍然只走 render/sheet.js → js/editor.js 那段源码，
 *      这里不写任何画格子的逻辑。
 *
 * 已知限制（2026-12 定调，不做）：
 *   页面按 150dpi 合成（A4 = 1240×1754），图纸再 JPEG 0.92 压一次。
 *   好处是 8 页只有 0.3MB，坏处是打印出来色号偏软、细线发虚。
 *   所以 PDF 的定位是「拼装示意 / 快速核对版式」，不是印刷交付。
 *   要真正清晰的成品图，走 export_pattern 出 PNG（原尺寸、无二次压缩），
 *   再自己排版打印 —— 用户的实际反馈也是这条：PNG 够清楚，PDF 需求不强。
 *   真要做印刷级再动这个文件：A4 提到 2480×3508、字号同比例放大，
 *   同时 renderSheet 的 bead 得给到 60 以上，否则只是把小图放大，一样糊。
 * ============================================================= */

'use strict';

const { createCanvas, loadImage } = require('@napi-rs/canvas');
const { renderSheet, ensureFonts } = require('./sheet');

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** 0→A, 25→Z, 26→AA …… 列号转字母（跟表格列名一个规则） */
function columnLabel(i) {
    let s = '';
    let n = i;
    do {
        s = LETTERS[n % 26] + s;
        n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return s;
}

/**
 * 规划分板：整图切成 nCols × nRows 块
 * @param {number} cols
 * @param {number} rows
 * @param {{size?:number, overlap?:number}} opts size=每块边长(格)，overlap=相邻块重叠格数
 */
function planBoards(cols, rows, opts = {}) {
    const size = Math.max(5, Math.round(opts.size || 29));
    const overlap = Math.max(0, Math.round(opts.overlap || 0));

    const nCols = Math.ceil(cols / size);
    const nRows = Math.ceil(rows / size);
    const boards = [];

    for (let ry = 0; ry < nRows; ry++) {
        for (let rx = 0; rx < nCols; rx++) {
            const colStart = rx * size;
            const rowStart = ry * size;
            // 重叠只加在"右边还有内容"的块上，最后一列/行不越界
            const w = Math.min(size + (rx < nCols - 1 ? overlap : 0), cols - colStart);
            const h = Math.min(size + (ry < nRows - 1 ? overlap : 0), rows - rowStart);

            boards.push({
                index: boards.length,
                label: columnLabel(rx) + (ry + 1),
                col: rx,
                row: ry,
                colStart,
                rowStart,
                w,
                h
            });
        }
    }

    return { cols, rows, size, overlap, nCols, nRows, boards };
}

/** "左侧接 A2 · 下侧接 B1"，页脚用 */
function neighborText(b, plan) {
    const parts = [];
    if (b.col > 0) parts.push(`左侧接 ${columnLabel(b.col - 1)}${b.row + 1}`);
    if (b.col < plan.nCols - 1) parts.push(`右侧接 ${columnLabel(b.col + 1)}${b.row + 1}`);
    if (b.row > 0) parts.push(`上侧接 ${columnLabel(b.col)}${b.row}`);
    if (b.row < plan.nRows - 1) parts.push(`下侧接 ${columnLabel(b.col)}${b.row + 2}`);
    return parts;
}

/**
 * 逐块渲染成图纸 PNG
 * @param {{cols:number,rows:number,codes:string[]}} perler
 * @param {{size?:number,overlap?:number,palMap:Map,title?:string,bead?:number,
 *          legend?:string,watermark?:string,style?:string,shape?:string}} opts
 */
function renderBoards(perler, opts = {}) {
    const plan = planBoards(perler.cols, perler.rows, opts);
    const total = plan.boards.length;

    const pages = plan.boards.map((b, i) => {
        const codes = new Array(b.w * b.h);
        for (let y = 0; y < b.h; y++) {
            for (let x = 0; x < b.w; x++) {
                codes[y * b.w + x] = perler.codes[(b.rowStart + y) * perler.cols + (b.colStart + x)] || '';
            }
        }

        const sheet = renderSheet(
            { cols: b.w, rows: b.h, codes, coordOffsetX: b.colStart, coordOffsetY: b.rowStart },
            {
                // 标题由 A4 页眉负责，图里再写一遍就是重复
                title: '',
                palMap: opts.palMap,
                bead: opts.bead,
                style: opts.style,
                shape: opts.shape,
                watermark: opts.watermark,
                // 图例只印第一页：八页都印一遍纯属浪费纸，其余页在页脚指路
                legend: i === 0 ? (opts.legend || 'bottom') : 'none'
            }
        );

        // 本页用色：分板图纸散落在桌上时，单拿一页也能知道要备哪些豆
        const usedMap = new Map();
        for (const c of codes) if (c) usedMap.set(c, (usedMap.get(c) || 0) + 1);
        const used = [...usedMap.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

        return {
            ...b,
            page: i + 1,
            total,
            neighbor: neighborText(b, plan),
            used: used.map(([code, count]) => ({
                code,
                count,
                hex: (opts.palMap && opts.palMap.get(code) || {}).hex || '#dddddd'
            })),
            png: sheet.buffer,
            width: sheet.width,
            height: sheet.height
        };
    });

    return { ...plan, pages };
}

/* ---------------- A4 页面合成 ---------------- */

const A4 = { w: 1240, h: 1754, margin: 60 };   // 150 dpi 的 A4

/**
 * 把一张分页图纸贴到 A4 版面上（页眉页码 + 图纸 + 页脚接缝说明）
 * @returns {Promise<{buffer:Buffer,width:number,height:number}>}
 */
async function composeA4(page, opts = {}) {
    ensureFonts();

    const { w: W, h: H, margin: M } = A4;
    const canvas = createCanvas(W, H);
    const g = canvas.getContext('2d');

    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, W, H);

    const HEAD = 118;
    const FOOT = 96;

    // ---- 页眉 ----
    g.fillStyle = '#22252b';
    g.font = '500 34px system-ui, sans-serif';
    g.textAlign = 'left';
    g.textBaseline = 'top';
    const title = `${opts.title || '图纸'} · 第 ${page.label} 块`;
    g.fillText(fitText(g, title, W - M * 2 - 220), M, 44);

    g.fillStyle = '#8a909b';
    g.font = '400 28px system-ui, sans-serif';
    g.textAlign = 'right';
    g.fillText(`第 ${page.page} / ${page.total} 页`, W - M, 48);

    g.strokeStyle = '#e2e5ea';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(M, HEAD - 8);
    g.lineTo(W - M, HEAD - 8);
    g.stroke();

    // ---- 图纸 ----
    // 关键：所有页用同一个 scale（由 boardsToPdf 算好传进来）。
    // 每页各自撑满宽度的话，29×19 的块格子会比 29×29 的块大一截，
    // 摊在桌上大小不一致，拼的时候手感全错。
    const img = await loadImage(page.png);
    const maxW = W - M * 2;
    const maxH = H - HEAD - FOOT;
    const k = opts.scale || Math.min(maxW / img.width, maxH / img.height);
    const dw = Math.round(img.width * k);
    const dh = Math.round(img.height * k);
    const dx = Math.round((W - dw) / 2);
    const dy = Math.round(HEAD + 6);
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, dx, dy, dw, dh);

    // ---- 本页用色（填在图纸下方的空白里）----
    drawPageLegend(g, page, M, dy + dh + 34, maxW, H - FOOT - 12);

    // 图纸在本页里占多少格，标出来（拼的时候知道这块是什么范围）
    const range = `${page.colStart + 1}–${page.colStart + page.w} 列 × ${page.rowStart + 1}–${page.rowStart + page.h} 行`;

    // ---- 页脚 ----
    const fy = H - FOOT + 18;
    g.strokeStyle = '#e2e5ea';
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(M, fy - 14);
    g.lineTo(W - M, fy - 14);
    g.stroke();

    g.textAlign = 'left';
    g.textBaseline = 'top';
    g.fillStyle = '#22252b';
    g.font = '500 30px system-ui, sans-serif';
    g.fillText(`${page.label} 块 · ${range}`, M, fy);

    g.fillStyle = '#5c626d';
    g.font = '400 27px system-ui, sans-serif';
    const nb = page.neighbor.length ? page.neighbor.join('  ·  ') : '单块图纸，无需拼接';
    g.fillText(fitText(g, nb, W - M * 2), M, fy + 40);

    // 每页都自带本页用色条了，不需要再指回第 1 页。
    // 第 1 页补一句打印设置：按"适应页面"缩放会让每格物理尺寸变掉，拼的时候全错。
    if (page.page === 1) {
        g.textAlign = 'right';
        g.fillStyle = '#8a909b';
        g.font = '400 24px system-ui, sans-serif';
        g.fillText('打印请选 100% 比例，勿用「适应页面」', W - M, fy + 40);
    }

    // PDF 里用 JPEG：8 页 PNG 要 5MB，JPEG 约 1/5，打印看丝毫无差
    const jpeg = opts.format !== 'png';
    return {
        buffer: jpeg ? canvas.toBuffer('image/jpeg', 0.92) : canvas.toBuffer('image/png'),
        width: W,
        height: H,
        mime: jpeg ? 'image/jpeg' : 'image/png'
    };
}

/** 文字超宽就截断加省略号，绝不写出去压边框 */
function fitText(g, text, maxW) {
    if (g.measureText(text).width <= maxW) return text;
    let s = text;
    while (s.length > 1 && g.measureText(s + '…').width > maxW) s = s.slice(0, -1);
    return s + '…';
}

/**
 * 本页用色条：色块 + 「H7×130」。
 * 分板图纸经常只拿一页上桌，每页自带用色比翻回第 1 页实在。
 */
function drawPageLegend(g, page, x, y, maxW, bottomLimit) {
    if (!page.used || !page.used.length) return;

    const SW = 26;
    const GAP = 14;
    const ROWH = 46;
    const maxRows = Math.floor((bottomLimit - y) / ROWH);
    if (maxRows <= 0) return;

    g.textAlign = 'left';
    g.textBaseline = 'top';
    g.font = '400 20px system-ui, sans-serif';

    let cx = x;
    let cy = y;
    let row = 0;
    let shown = 0;

    for (const it of page.used) {
        const label = `${it.code}×${it.count}`;
        const w = SW + 8 + g.measureText(label).width;

        if (cx + w > x + maxW) {
            if (row + 1 >= maxRows) break;
            row++;
            cx = x;
            cy += ROWH;
        }

        g.fillStyle = it.hex;
        g.fillRect(cx, cy, SW, SW);
        g.strokeStyle = '#cfd3d9';
        g.lineWidth = 1;
        g.strokeRect(cx + 0.5, cy + 0.5, SW - 1, SW - 1);

        g.fillStyle = '#3a3f47';
        g.fillText(label, cx + SW + 8, cy + 4);

        cx += w + GAP;
        shown++;
    }

    if (shown < page.used.length) {
        g.fillStyle = '#8a909b';
        g.fillText(`另有 ${page.used.length - shown} 色`, cx, cy + 4);
    }
}

/**
 * 分板 → A4 PDF
 * @param {{pages:Array}} boards renderBoards 的结果
 * @param {{title?:string, format?:'A4'}} opts
 * @returns {Promise<Buffer>}
 */
async function boardsToPdf(boards, opts = {}) {
    const PDFDocument = require('pdfkit');

    const doc = new PDFDocument({
        size: 'A4',
        layout: 'portrait',
        margin: 0,
        info: {
            Title: opts.title || '拼豆图纸',
            Creator: '豆师傅 · 分板打印'
        }
    });

    const chunks = [];
    const done = new Promise((resolve, reject) => {
        doc.on('data', c => chunks.push(c));
        doc.on('end', () => resolve(Buffer.concat(chunks)));
        doc.on('error', reject);
    });

    // A4 = 595.28 × 841.89 pt
    const PW = doc.page.width;
    const PH = doc.page.height;

    // 统一缩放：取所有页里最"紧"的那个比例，保证每页每格的物理尺寸一致
    const maxW = A4.w - A4.margin * 2;
    const maxH = A4.h - 118 - 96;
    let scale = Infinity;
    for (const p of boards.pages) scale = Math.min(scale, maxW / p.width, maxH / p.height);

    for (let i = 0; i < boards.pages.length; i++) {
        if (i > 0) doc.addPage({ size: 'A4', layout: 'portrait', margin: 0 });
        const sheet = await composeA4(boards.pages[i], { ...opts, scale });
        doc.image(sheet.buffer, 0, 0, { width: PW, height: PH });
    }

    doc.end();
    return done;
}

module.exports = { planBoards, renderBoards, boardsToPdf, composeA4, columnLabel, neighborText, A4 };
