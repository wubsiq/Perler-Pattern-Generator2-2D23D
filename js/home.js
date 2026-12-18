/* =============================================================
 * home.js — 主页三页共用
 *
 *   index.html  图纸墙：按 data/home.json 的格坐标摆位
 *   more.html   全部图纸（列表）
 *   mine.html   我这台机器上存过的图纸（IndexedDB）
 *
 * 解压/色板映射全部复用 modules/ 下的正式版，没有另起一套。
 * ============================================================= */
(function () {
    'use strict';

    var VER = window.HOME_VER || '20261103a';
    var DATA_HOME = 'data/gallery-home.json';
    var DATA_ALL = 'data/gallery-all.json';

    var ipm = null;

    function deps() {
        if (!ipm && window.InfoPaperCompressor && window.InfoPaperConverter) {
            ipm = {
                compressor: new window.InfoPaperCompressor(),
                converter: new window.InfoPaperConverter()
            };
        }
        return ipm;
    }

    async function decode(packed) {
        var d = deps();
        if (!d) throw new Error('解码模块没加载');
        var ip = await d.compressor.unpack(packed);
        return d.converter.fromInfoPaper(ip);
    }

    /** 解出来的图纸画成小图，和 ShowcaseMixin 的预览同一套画法 */
    function thumbOf(sample, box) {
        box = box || 220;
        var cell = Math.max(1, Math.floor(box / Math.max(sample.width, sample.height)));
        var c = document.createElement('canvas');
        c.width = sample.width * cell;
        c.height = sample.height * cell;
        var ctx = c.getContext('2d');
        for (var y = 0; y < sample.height; y++) {
            var row = sample.perlerColors[y];
            for (var x = 0; x < sample.width; x++) {
                var col = row[x];
                if (!col || col.isTransparent || !col.rgb) continue;
                ctx.fillStyle = 'rgb(' + col.rgb[0] + ',' + col.rgb[1] + ',' + col.rgb[2] + ')';
                ctx.fillRect(x * cell, y * cell, cell, cell);
            }
        }
        return c.toDataURL('image/png');
    }

    /**
     * 用格子 + 色板画一张缩略图。
     * 色板来自 colors.js 的 colorSets（顶层 const，不挂 window）。
     */
    function drawThumb(cols, rows, cells, paletteKey) {
        try {
            if (!cols || !rows || !cells) return '';
            var sets = (typeof colorSets !== 'undefined' && colorSets) || {};
            var pal = sets[paletteKey] || sets.mard221 || [];
            var fill = {};
            pal.forEach(function (c) { fill[c.name] = 'rgb(' + c.rgb[0] + ',' + c.rgb[1] + ',' + c.rgb[2] + ')'; });
            var cell = Math.max(1, Math.floor(240 / Math.max(cols, rows)));
            var c = document.createElement('canvas');
            c.width = cols * cell;
            c.height = rows * cell;
            var ctx = c.getContext('2d');
            for (var y = 0; y < rows; y++) {
                for (var x = 0; x < cols; x++) {
                    var code = cells[y * cols + x];
                    if (!code || !fill[code]) continue;
                    ctx.fillStyle = fill[code];
                    ctx.fillRect(x * cell, y * cell, cell, cell);
                }
            }
            return c.toDataURL('image/png');
        } catch (_) { return ''; }
    }

    /** 老存档只有 world 没有缩略图：拿第一个区域现画一张。 */
    function thumbFromWorld(w) {
        var r = w && w.regions && w.regions[0];
        if (!r) return '';
        return drawThumb(r.w, r.h, r.cells, w.palette);
    }

    function hashKey(s) {
        var h = 5381;
        for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
        return (h >>> 0).toString(36);
    }

    /**
     * 一次性搬运：老版本「保存」写的是 localStorage['perler.designs']，
     * 新列表只认 IndexedDB。这里把旧记录补进 designs，不清旧 key
     * （编辑器的「导入旧图纸」还要读它）。按 名称+尺寸 去重，重复跑无害。
     */
    async function migrateLegacyLocalDesigns() {
        if (!window.WorldStore) return;
        try {
            var raw = localStorage.getItem('perler.designs');
            if (!raw) return;
            var list = JSON.parse(raw);
            if (!Array.isArray(list) || !list.length) return;

            var existing = await window.WorldStore.listDesigns();
            var have = {};
            existing.forEach(function (d) { have[d.name + '|' + d.cols + '|' + d.rows] = true; });

            for (var i = 0; i < list.length; i++) {
                var d = list[i];
                if (!d || !Array.isArray(d.grid) || !d.cols || !d.rows) continue;
                var key = (d.name || '未命名') + '|' + d.cols + '|' + d.rows;
                if (have[key]) continue;
                await window.WorldStore.putDesign({
                    id: 'legacy_' + hashKey(key),
                    name: d.name || '未命名',
                    cols: d.cols, rows: d.rows,
                    palette: d.palette || 'mard221',
                    savedAt: Date.parse(d.savedAt) || (Date.now() - i * 1000),
                    thumb: drawThumb(d.cols, d.rows, d.grid, d.palette || 'mard221'),
                    doc: d,
                    legacy: true
                });
                have[key] = true;
            }
        } catch (_) { /* 迁移失败不影响列表本身 */ }
    }

    function infoOf(sample) {
        var colors = sample.colorCounts ? Object.keys(sample.colorCounts).length : 0;
        return sample.width + ' × ' + sample.height + (colors ? ' · ' + colors + ' 色' : '');
    }

    /* ---------------- 取数 ---------------- */

    function withVersion(url) {
        return url + (url.indexOf('?') >= 0 ? '&' : '?') + 'v=' + VER;
    }

    async function getJSON(url, opt) {
        // 本地预览时数据刚被管理服务器改过，绕过浏览器缓存；
        // 线上（Cloudflare）仍走正常缓存 + ?v= 版本号，不会重复下载
        if ((location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
            opt = Object.assign({ cache: 'no-store' }, opt || {});
        }
        var r = await fetch(withVersion(url), opt);
        if (!r.ok) throw new Error(url + ' → HTTP ' + r.status);
        return r.json();
    }

    /** 首页数据：优先构建产物，没有就退回原始图纸库（本地开发用） */
    async function loadGalleryHome() {
        try {
            var g = await getJSON(DATA_HOME);
            return normalizeGallery(g);
        } catch (e) {
            var raw = await getJSON('sample-patterns.json');
            return raw.map(function (p, i) {
                return { id: 'p' + i, packedData: p.packedData, bg: !!p.bg };
            });
        }
    }

    async function loadGalleryAll() {
        try {
            var g = await getJSON(DATA_ALL);
            return normalizeGallery(g);
        } catch (e) {
            var raw = await getJSON('sample-patterns.json');
            return raw.map(function (p, i) {
                return { id: 'p' + i, packedData: p.packedData, bg: !!p.bg };
            });
        }
    }

    function normalizeGallery(g) {
        var list = Array.isArray(g) ? g : (g && g.items) || [];
        return list.map(function (p) {
            return { id: p.id, packedData: p.packedData, bg: !!p.bg, w: p.w, h: p.h };
        });
    }

    /** 读主页布局配置；返回 null = 从没保存过（线上 404 或本地没有文件） */
    async function loadHomeConfig() {
        try {
            return await getJSON('data/home.json');
        } catch (e) {
            return null;
        }
    }

    /* ---------------- 首页 ---------------- */

    /* 自动布局用的位置：绕着中心一圈，给文案让出中间
       第三个数是相对格宽的倍数 —— 12 列下 1.5 ≈ 屏宽 13%，差不多 180px */
    var SPOTS = [
        [0.145, 0.30, 1.55], [0.305, 0.21, 1.30], [0.500, 0.185, 1.25], [0.695, 0.21, 1.35], [0.860, 0.30, 1.60],
        [0.110, 0.57, 1.45], [0.890, 0.59, 1.30],
        [0.150, 0.81, 1.50], [0.320, 0.865, 1.20], [0.680, 0.865, 1.15], [0.850, 0.80, 1.45]
    ];

    var ROTS = [-2.6, 1.8, -1.2, 2.4, -3.1, 1.4, -1.9, 2.8, -2.2, 1.1, -1.5];

    /** home.json 没摆过东西时，自动围一圈，开箱就有内容 */
    function autoLayout(cols, rows, n) {
        var items = [];
        for (var i = 0; i < n && i < SPOTS.length; i++) {
            var s = SPOTS[i];
            items.push({
                id: null,
                gx: s[0] * cols - 0.5,
                gy: s[1] * rows - 0.5,
                scale: s[2],
                rot: ROTS[i % ROTS.length],
                z: 1 + (i % 3)
            });
        }
        return items;
    }

    /** 背景尺寸方式 → CSS background-size */
    function bgSizeCss(bg) {
        var size = bg.size || (bg.tile ? 'tile' : 'cover');
        if (size === 'tile') return (bg.tile || 48) + 'px';
        if (size === 'contain') return 'contain';
        if (size === 'stretch') return '100% 100%';
        if (size === 'auto') return 'auto';
        return 'cover';
    }

    /** 打开专注模式：先把图纸数据塞进 sessionStorage（focus 页直接取，不用重下图库） */
    function openFocus(id, packedData) {
        if (!id) return;
        try {
            if (packedData) {
                sessionStorage.setItem('focus-pattern', JSON.stringify({ id: id, packedData: packedData }));
            }
        } catch (e) { /* 存不下就走回退路径 */ }
        location.href = 'focus.html?pattern=' + encodeURIComponent(id);
    }

    async function mountWall(root) {
        var wall = root;
        var grid = { cols: 12, rows: 8 };
        var cfg = null;
        var gallery = [];

        try {
            var pair = await Promise.all([loadHomeConfig(), loadGalleryHome()]);
            cfg = pair[0];
            gallery = pair[1] || [];
        } catch (e) {
            console.warn('[home] 首页数据加载失败', e);
            return;
        }

        // 没保存过布局才用默认值；保存过就严格照搬——items 空就是空，不自动补
        var neverSaved = !cfg;
        if (neverSaved) {
            cfg = { version: 1, grid: grid, bg: { tile: 48, opacity: 0.14 }, items: [] };
        }

        grid = (cfg.grid && cfg.grid.cols) ? cfg.grid : grid;
        var byId = {};
        gallery.forEach(function (g) { byId[g.id] = g; });

        var items = (cfg.items || []).filter(function (it) { return it && it.id; });

        // 摆过的图纸在库里找不到 → 忽略这一张，不让整页崩
        var resolved = [];
        items.forEach(function (it) {
            var g = byId[it.id];
            if (g) resolved.push({ g: g, it: it });
        });

        if (!resolved.length && neverSaved) {
            var auto = autoLayout(grid.cols, grid.rows, Math.min(11, gallery.length));
            auto.forEach(function (it, i) {
                var g = gallery[i];
                if (!g) return;
                resolved.push({ g: g, it: it });
            });
        }

        // 背景：一张图片 + 一组 CSS 属性（与管理端同一套口径）
        var bg = cfg.bg || {};
        var bgLayer = document.querySelector('.home-bg');
        var bgMask = document.querySelector('.home-bg-mask');
        if (bgLayer) {
            if (bg.src) {
                bgLayer.style.backgroundImage = 'url(' + bg.src + ')';
                bgLayer.style.backgroundSize = bgSizeCss(bg);
                bgLayer.style.backgroundRepeat = bg.repeat || 'no-repeat';
                bgLayer.style.backgroundPosition = (bg.posX != null ? bg.posX : 50) + '% ' + (bg.posY != null ? bg.posY : 50) + '%';
                bgLayer.style.backgroundAttachment = bg.attach || 'scroll';
                bgLayer.style.opacity = String(bg.opacity == null ? 0.4 : bg.opacity);
                bgLayer.style.filter = bg.blur ? 'blur(' + bg.blur + 'px)' : '';
            } else {
                bgLayer.style.backgroundImage = '';
                bgLayer.style.opacity = '0';
            }
        }
        // 边缘压暗：中间留亮，四周压下去，中心文字才读得清
        if (bgMask) {
            var dim = bg.dim != null ? bg.dim : 0.35;
            bgMask.style.opacity = String(dim);
        }

        // 一张张画，边解边出现，别等全部解完才亮
        for (var i = 0; i < resolved.length; i++) {
            // 每轮都重新 const 一份：var 是函数作用域，闭包里会全部指到最后一张
            const r = resolved[i];
            const patternId = r.g.id;
            const patternData = r.g.packedData;
            var it = r.it;
            var el = document.createElement('div');
            el.className = 'home-piece';
            el.style.setProperty('--x', String(it.gx / grid.cols));
            el.style.setProperty('--y', String(it.gy / grid.rows));
            el.style.setProperty('--w', String((1 / grid.cols) * (it.scale || 1)));
            el.style.setProperty('--rot', (it.rot || 0) + 'deg');
            el.style.setProperty('--z', String(it.z || 1));
            el.style.setProperty('--delay', (i * 55) + 'ms');

            try {
                var sample = await decode(r.g.packedData);
                var img = document.createElement('img');
                img.src = thumbOf(sample, 320);
                img.alt = '';
                img.draggable = false;
                el.dataset.info = infoOf(sample);
                el.appendChild(img);
            } catch (e) {
                continue;   // 解不开就不占位
            }

            // 点图纸 → 专注模式
            el.classList.add('is-clickable');
            el.setAttribute('role', 'button');
            el.setAttribute('tabindex', '0');
            el.dataset.pattern = patternId;
            el.title = '点击进入专注模式';
            el.addEventListener('click', function () {
                openFocus(patternId, patternData);
            });
            el.addEventListener('keydown', function (e) {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    openFocus(patternId, patternData);
                }
            });

            wall.appendChild(el);
        }
    }

    /* ---------------- 列表页 ---------------- */

    async function mountList(root, source) {
        var grid = root;
        var items = [];

        if (source === 'mine') {
            try {
                // 老版本保存进 localStorage 的图纸先补进 IndexedDB，再列
                await migrateLegacyLocalDesigns();
                // IndexedDB 在某些环境里既不成功也不报错，会一直挂着 ——
                // 这里兜个超时，宁可显示空态也别让整页卡住
                var designs = await Promise.race([
                    window.WorldStore.listDesigns(),
                    new Promise(function (_, reject) {
                        setTimeout(function () { reject(new Error('读取本地图纸超时')); }, 2500);
                    })
                ]);
                items = (designs || []).map(function (d) {
                    return { id: d.id, design: d };
                });
            } catch (e) {
                console.warn('[home] 读本地图纸失败', e.message || e);
            }
        } else {
            try {
                items = await loadGalleryAll();
            } catch (e) {
                console.warn('[home] 全部图纸加载失败', e);
            }
        }

        if (!items.length) {
            grid.innerHTML = '<div class="list-empty">' +
                (source === 'mine'
                    ? '这台机器上还没存过图纸。去「去做图」画一张，编辑器里会自己留档。'
                    : '暂时没有图纸。') +
                '</div>';
            return;
        }

        // 先铺骨架，再逐个替换，避免一屏空白
        var frag = document.createDocumentFragment();
        var holders = [];
        items.forEach(function () {
            var sk = document.createElement('div');
            sk.className = 'skeleton-card';
            frag.appendChild(sk);
            holders.push(sk);
        });
        grid.appendChild(frag);

        for (var i = 0; i < items.length; i++) {
            var item = items[i];
            var card = null;
            try {
                card = await buildCard(item, source);
            } catch (e) {
                card = null;
            }
            var holder = holders[i];
            if (card) {
                holder.replaceWith(card);
            } else if (holder.parentNode) {
                holder.remove();
            }
            // 每 6 张让一帧，滚动不卡
            if (i % 6 === 5) await new Promise(function (r) { setTimeout(r, 0); });
        }
    }

    async function buildCard(item, source) {
        var el = document.createElement('div');
        el.className = 'list-card';

        var sample;
        if (source === 'mine') {
            // designs 里存的是编辑器导出的小图（dataURL）；老存档可能只有 world，现场补一张
            var d = item.design;
            var thumb = d.thumb || d.thumbnail || thumbFromWorld(d.world);
            if (!thumb) return null;
            sample = null;
            el.innerHTML = '<img src="' + thumb + '" alt="">' +
                '<div class="meta">' + (d.name || '未命名') + '</div>';
        } else {
            sample = await decode(item.packedData);
            el.innerHTML = '<img src="' + thumbOf(sample, 300) + '" alt="">' +
                '<div class="meta">' + infoOf(sample) + '</div>';
        }

        el.addEventListener('click', function () {
            if (source === 'mine') {
                // 我的图纸存的是编辑器数据，没有打包图案，先看大图
                var img = el.querySelector('img');
                if (img && window.HomeLB) {
                    window.HomeLB.open(img.src, (item.design && item.design.name) || '');
                }
            } else {
                openFocus(item.id, item.packedData);
            }
        });
        if (source !== 'mine') {
            el.classList.add('is-clickable');
            el.title = '点击进入专注模式';
        }
        return el;
    }

    /* ---------------- 大图查看 ---------------- */

    function mountLightbox() {
        var box = document.createElement('div');
        box.className = 'lb';
        box.innerHTML = '<img alt=""><div class="lb-meta"></div>';
        document.body.appendChild(box);

        function close() { box.classList.remove('is-on'); }
        box.addEventListener('click', close);
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape') close();
        });

        return {
            open: function (src, meta) {
                box.querySelector('img').src = src;
                box.querySelector('.lb-meta').textContent = meta || '';
                box.classList.add('is-on');
            },
            close: close
        };
    }

    /* ---------------- 入口 ---------------- */

    function boot() {
        try {
            window.HomeLB = mountLightbox();
        } catch (e) {
            console.error('[home] 大图层挂了', e);
        }

        var wall = document.querySelector('.home-wall');
        if (wall) {
            mountWall(wall).catch(function (e) {
                console.error('[home] 图纸墙渲染失败', e);
                document.body.setAttribute('data-home-err', 'wall:' + e.message);
            });
        }

        var list = document.querySelector('.list-grid');
        if (list) {
            mountList(list, list.dataset.source || 'all').catch(function (e) {
                console.error('[home] 列表渲染失败', e);
                document.body.setAttribute('data-home-err', 'list:' + e.message);
                list.innerHTML = '<div class="list-empty">列表加载失败：' + e.message + '</div>';
            });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }

    window.HomePage = { decode: decode, thumbOf: thumbOf, infoOf: infoOf };
})();
