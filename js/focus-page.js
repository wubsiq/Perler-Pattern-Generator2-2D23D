/* =============================================================
 * focus-page.js — 独立专注模式页
 *
 *   focus.html?pattern=<图纸 id>
 *
 * 数据来源两条：
 *   1. 点击时主页/列表页把 packedData 塞进 sessionStorage（快，不用再下一遍库）
 *   2. 兜底：直接从 data/gallery-all.json 里找（直接打开链接、刷新页面时）
 *
 * 渲染用现成的 modules/FocusModeRenderer.js，没另写一套。
 * ============================================================= */
(function () {
    'use strict';

    var VER = '20261103f';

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
        if (!d) throw new Error('解压模块没加载');
        var ip = await d.compressor.unpack(packed);
        return d.converter.fromInfoPaper(ip);
    }

    function say(text, link) {
        var el = document.getElementById('focusMsg');
        if (!el) return;
        if (!text) {
            el.hidden = true;
            el.textContent = '';
            return;
        }
        el.hidden = false;
        el.innerHTML = link
            ? text + ' <a href="' + link + '">返回</a>'
            : text;
    }

    /** 找到这张图纸的打包数据 */
    async function findPacked(id) {
        // 1) 点击时缓存的
        try {
            var raw = sessionStorage.getItem('focus-pattern');
            if (raw) {
                var c = JSON.parse(raw);
                if (c && c.id === id && c.packedData) return c.packedData;
            }
        } catch (e) { /* 存了也读不出来就走回退 */ }

        // 2) 回退：全量图纸库里找
        var r = await fetch('data/gallery-all.json?v=' + VER);
        if (!r.ok) throw new Error('图纸库加载失败 HTTP ' + r.status);
        var j = await r.json();
        var list = Array.isArray(j) ? j : (j.items || []);
        for (var i = 0; i < list.length; i++) {
            if (list[i].id === id) return list[i].packedData;
        }
        return null;
    }

    async function main() {
        var id = new URLSearchParams(location.search).get('pattern') || '';
        if (!id) {
            say('没有指定图纸。<a href="more.html">去更多图纸</a>');
            return;
        }
        try {
            say('正在载入图纸…');
            var packed = await findPacked(id);
            if (!packed) {
                say('找不到这张图纸。', 'more.html');
                return;
            }
            var sample = await decode(packed);
            say('');

            var renderer = new window.FocusModeRenderer();
            renderer.init(
                '#focusStage',
                sample.perlerColors,
                sample.width,
                sample.height,
                sample.colorSet,
                function onExit() {
                    if (history.length > 1) history.back();
                    else location.href = 'more.html';
                }
            );
        } catch (e) {
            console.error('[focus] 载入失败', e);
            say('图纸载入失败：' + e.message, 'more.html');
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', main);
    } else {
        main();
    }
})();
