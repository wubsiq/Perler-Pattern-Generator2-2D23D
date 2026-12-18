#!/usr/bin/env node
/* =============================================================
 * mcp/server.js —— MCP 服务（stdio，JSON-RPC 2.0）
 *
 * 传输：一行一条 JSON 消息，走 stdin/stdout。
 * stdout 是协议通道，任何日志都必须走 stderr —— 所以文件开头
 * 就把 console.log 抢过来指向 stderr，防止误输出把协议打断。
 *
 * 启动：node mcp/server.js
 * 客户端配置（Claude Desktop / WorkBuddy）：
 *   { "command": "node", "args": ["<项目路径>/mcp/server.js"] }
 * ============================================================= */

'use strict';

// 先抢 console.log，再加载别的模块（避免任何模块顺手 console.log 污染 stdout）
const writeErr = process.stderr.write.bind(process.stderr);
console.log = (...a) => writeErr(a.map(String).join(' ') + '\n');
console.info = console.log;
console.warn = console.log;

const readline = require('readline');
const { TOOLS, HANDLERS } = require('./tools');

const SERVER_INFO = { name: 'dou-shifu', title: '豆师傅拼豆图纸', version: '0.2.0' };

// 从新到旧，客户端要哪个给哪个；都不认识就给最新的
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const LATEST = PROTOCOLS[0];

const INSTRUCTIONS = [
    '豆师傅：把任意图片做成拼豆图纸。',
    '',
    '推荐流程：',
    '1. 不确定格数时先调 inspect_image，它会给出裁后尺寸和建议格数。',
    '2. make_pattern 出图纸，返回里带 PNG 图片，直接看图判断好坏。',
    '3. 要调整就只改一个维度重跑：格数（cols）、色板（palette）、去边（crop:auto）、',
    '   色号是否整齐（mapping:cie2000-smoothed）。一次改多个参数会看不清因果。',
    '4. 交付前 get_stats 出用色清单，export_pattern 把 PNG/CSV 存到用户指定位置。',
    '',
    '经验值：29 格 = 单块标准板；48~64 格适合头像和单体图案；80 格以上细节多但要的分板也多。',
    '色板默认 mard221；想省豆或做小图用 mard72 / mard48；做黑白灰图用 mardGray。',
    '图纸 id 由「源图内容 + 参数」决定，同图同参必然同 id，可以放心重跑。'
].join('\n');

/* ---------- 发送 ---------- */

function send(msg) {
    process.stdout.write(JSON.stringify(msg) + '\n');
}

const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

/* ---------- 方法 ---------- */

async function handleInitialize(id, params) {
    const asked = params && params.protocolVersion;
    const version = PROTOCOLS.includes(asked) ? asked : LATEST;

    reply(id, {
        protocolVersion: version,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS
    });
}

async function handleToolsCall(id, params) {
    const name = params && params.name;
    const handler = HANDLERS[name];

    if (!handler) {
        fail(id, -32602, `没有这个工具：${name}。可用：${Object.keys(HANDLERS).join(', ')}`);
        return;
    }

    try {
        const result = await handler(params.arguments || {});
        reply(id, { content: result.content });
    } catch (err) {
        // 业务错误不当作协议错误：按 isError 回给模型，让它自己纠参数
        reply(id, {
            content: [{ type: 'text', text: `出错：${err && err.message ? err.message : String(err)}` }],
            isError: true
        });
    }
}

async function dispatch(msg) {
    const { id, method, params } = msg;
    const isNotification = !Object.prototype.hasOwnProperty.call(msg, 'id');

    try {
        switch (method) {
            case 'initialize':
                return handleInitialize(id, params);

            case 'ping':
                return reply(id, {});

            case 'tools/list':
                return reply(id, { tools: TOOLS });

            case 'tools/call':
                return handleToolsCall(id, params);

            // 没实现这两类能力，但明确回空表比报错对客户端更友好
            case 'resources/list':
                return reply(id, { resources: [] });
            case 'prompts/list':
                return reply(id, { prompts: [] });

            default:
                if (method && method.startsWith('notifications/')) return;   // 通知不回包
                if (isNotification) return;
                return fail(id, -32601, `不支持的方法：${method}`);
        }
    } catch (err) {
        if (isNotification) return;
        fail(id, -32603, err && err.message ? err.message : String(err));
    }
}

/* ---------- 主循环 ---------- */

let pending = 0;
let closed = false;

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', (line) => {
    const s = line.trim();
    if (!s) return;

    let msg;
    try {
        msg = JSON.parse(s);
    } catch (_) {
        fail(null, -32700, '不是合法的 JSON');
        return;
    }

    pending++;
    Promise.resolve(dispatch(msg)).finally(() => {
        pending--;
        if (closed && pending === 0) process.exit(0);
    });
});

rl.on('close', () => {
    // stdin 关了（客户端退出）。等在跑的活儿收尾再走。
    closed = true;
    if (pending === 0) process.exit(0);
});

process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

console.log(`[dou-shifu] MCP ready · ${TOOLS.length} tools · ${LATEST}`);
