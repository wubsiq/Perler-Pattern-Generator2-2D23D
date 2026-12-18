/* =============================================================
 * core/index.js —— core 的唯一出口
 *
 * 想接新的运行环境（Workers、小程序、浏览器 Worker），
 * 只需要在那边实现一个「读图 / 出图」的适配层，core 原样复用。
 * ============================================================= */

'use strict';

module.exports = {
    ...require('./pipeline'),
    ...require('./image'),
    ...require('./pixelate'),
    deep: {
        ...require('./perler'),
        ...require('./palette'),
        ...require('./legacy')
    }
};
