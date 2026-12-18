/*
 * 全站版本号 —— 唯一真相来源。
 *
 * 管理服务器的「版本管理」面板就是改下面这一行（/api/version 用正则替换），
 * 想手改也行，改完刷新页面即可。
 *
 * 页面里凡是写了 data-app-version 属性的元素，都会自动被填成 "v1.3.0"。
 */
window.APP_VERSION = '1.3.2';

(function () {
    'use strict';

    /** 把 '1.3.0' / 'v1.3.0' 统一成 'v1.3.0' */
    function format(raw) {
        var v = String(raw == null ? '' : raw).trim();
        if (!v) return '';
        return /^v/i.test(v) ? v : 'v' + v;
    }

    /** 把版本写进所有占位元素 */
    function paint() {
        var text = format(window.APP_VERSION);
        // 注意：只认页面里写死的占位 span。
        // 千万别给 documentElement 也加 data-app-version —— 那样下一次 paint
        // 会匹配到 <html> 自己，给它 textContent 会把整个文档清空。
        var nodes = document.querySelectorAll('span[data-app-version]');
        for (var i = 0; i < nodes.length; i++) {
            var el = nodes[i];
            el.textContent = text;
            // 版本为空时整块不占位，避免留个空 span 撑开间距
            if (text) el.removeAttribute('hidden');
            else el.setAttribute('hidden', '');
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', paint);
    } else {
        paint();
    }

    // 管理端预览之类的场景，脚本晚加载也能补上
    window.addEventListener('load', paint);

    window.appVersion = { get: function () { return window.APP_VERSION; }, format: format, paint: paint };
})();
