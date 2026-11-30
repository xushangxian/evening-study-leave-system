#!/usr/bin/env node
/* ============================================================
 * 晚自习请假收集系统 · 名单管理命令行工具
 *
 * 通过服务端 API Key 直接读写 PostgreSQL，绕过前端与口令。
 * 使用前：复制 config.example.json 为 config.json 并填入环境信息。
 *
 * 用法：
 *   node tools/roster.js list                    列出当前班级名单
 *   node tools/roster.js add 张三 李四            追加姓名到名单末尾
 *   node tools/roster.js import names.txt         从文本文件批量导入（每行一个姓名）
 *   node tools/roster.js replace names.txt        用文件内容整体替换名单
 *   node tools/roster.js remove 张三              从名单删除指定姓名
 *   node tools/roster.js reset                    清空名单（危险）
 *   node tools/roster.js leaves [YYYY-MM-DD]      查看请假记录（可选按日期）
 *   node tools/roster.js clear-leaves             清空全部请假记录（危险）
 *   node tools/roster.js class "示例班级"         修改班级名称
 * ============================================================ */
'use strict';

// ---- Node 环境垫片（js-sdk 浏览器版在纯 Node 下需要）----
global.window = global;
if (!global.localStorage) {
  const _s = {};
  global.localStorage = {
    getItem: k => (k in _s ? _s[k] : null),
    setItem: (k, v) => { _s[k] = String(v); },
    removeItem: k => { delete _s[k]; },
    clear: () => { for (const k in _s) delete _s[k]; },
  };
}

const fs = require('fs');
const path = require('path');

function loadConfig() {
  const p = path.join(__dirname, 'config.json');
  if (!fs.existsSync(p)) {
    console.error('缺少 tools/config.json。请复制 tools/config.example.json 为 config.json 并填入 envId / serverApiKey。');
    process.exit(1);
  }
  const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (!cfg.envId || !cfg.serverApiKey || /YOUR_/.test(cfg.envId + cfg.serverApiKey)) {
    console.error('tools/config.json 尚未填写真实 envId / serverApiKey。');
    process.exit(1);
  }
  return cfg;
}

function loadSdk() {
  // 优先用项目内已有的 js-sdk，其次尝试 tools/node_modules
  const candidates = [
    path.join(__dirname, '..', 'functions', 'dailyPush', 'node_modules', '@cloudbase', 'js-sdk'),
    path.join(__dirname, 'node_modules', '@cloudbase', 'js-sdk'),
  ];
  for (const c of candidates) {
    try { return require(c); } catch (e) { /* try next */ }
  }
  console.error('未找到 @cloudbase/js-sdk。请在 tools 目录执行：npm install @cloudbase/js-sdk@3.11.2');
  process.exit(1);
}

function check(res, what) {
  if (res && res.error) throw new Error((what || '操作') + '失败：' + (res.error.message || JSON.stringify(res.error)));
  return res.data;
}
function readNames(file) {
  const txt = fs.readFileSync(file, 'utf8');
  return txt.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
}

async function main() {
  const cfg = loadConfig();
  const pkg = loadSdk();
  const cloudbase = pkg.default || pkg;
  const app = cloudbase.init({ env: cfg.envId, accessKey: cfg.serverApiKey });
  const db = app.rdb();

  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd) {
    console.error('请指定命令，例如：node tools/roster.js list');
    process.exit(1);
  }

  if (cmd === 'list') {
    const rows = check(await db.from('roster').select('name,sort_order').order('sort_order'), '读取名单');
    console.log('当前班级名单（共 ' + rows.length + ' 人）：');
    rows.forEach((r, i) => console.log('  ' + (i + 1) + '. ' + r.name));
    return;
  }

  if (cmd === 'add') {
    const names = args.map(s => s.trim()).filter(Boolean);
    if (!names.length) throw new Error('请提供要添加的姓名');
    const cur = check(await db.from('roster').select('sort_order').order('sort_order'), '读取名单');
    let order = cur.length ? Math.max.apply(null, cur.map(r => r.sort_order)) : 0;
    for (const n of names) {
      const dup = check(await db.from('roster').select('id').eq('name', n), '查重');
      if (dup.length) { console.log('  跳过（已存在）：' + n); continue; }
      check(await db.from('roster').insert({ name: n, sort_order: ++order }), '添加 ' + n);
      console.log('  已添加：' + n);
    }
    return;
  }

  if (cmd === 'import' || cmd === 'replace') {
    const file = args[0];
    if (!file) throw new Error('请提供文件路径');
    const names = readNames(file);
    if (!names.length) throw new Error('文件为空或没有有效姓名');
    if (cmd === 'replace') {
      // 重建前保留原学号（按姓名映射，学号仅服务端可读）
      const oldRows = check(await db.from('roster').select('name,student_id'), '读取原名单') || [];
      const sidByName = {};
      oldRows.forEach(r => { sidByName[String(r.name).trim()] = r.student_id || ''; });
      check(await db.from('roster').delete().gte('id', 0), '清空名单');
      check(await db.from('roster').insert(names.map((n, i) => ({ name: n, sort_order: i + 1, student_id: sidByName[n] || '' }))), '写入名单');
      console.log('已整体替换为 ' + names.length + ' 人（原学号已按姓名保留）。');
    } else {
      const cur = check(await db.from('roster').select('sort_order').order('sort_order'), '读取名单');
      let order = cur.length ? Math.max.apply(null, cur.map(r => r.sort_order)) : 0;
      let added = 0, skipped = 0;
      for (const n of names) {
        const dup = check(await db.from('roster').select('id').eq('name', n), '查重');
        if (dup.length) { skipped++; continue; }
        check(await db.from('roster').insert({ name: n, sort_order: ++order }), '添加');
        added++;
      }
      console.log('导入完成：新增 ' + added + ' 人，跳过重复 ' + skipped + ' 人。');
    }
    return;
  }

  if (cmd === 'remove') {
    const names = args.map(s => s.trim()).filter(Boolean);
    if (!names.length) throw new Error('请提供要删除的姓名');
    for (const n of names) {
      check(await db.from('roster').delete().eq('name', n), '删除 ' + n);
      console.log('  已删除：' + n);
    }
    return;
  }

  if (cmd === 'reset') {
    check(await db.from('roster').delete().gte('id', 0), '清空名单');
    console.log('名单已清空。');
    return;
  }

  if (cmd === 'leaves') {
    const date = args[0];
    let q = db.from('leaves').select('leave_date,name,slot,reason').order('created_at');
    if (date) q = q.eq('leave_date', date);
    const rows = check(await q, '读取请假记录');
    console.log('请假记录（共 ' + rows.length + ' 条）' + (date ? ' · ' + date : '') + '：');
    rows.forEach(r => console.log('  ' + r.leave_date + ' | ' + r.name + ' | ' + r.slot + ' | ' + r.reason));
    return;
  }

  if (cmd === 'clear-leaves') {
    check(await db.from('leaves').delete().gte('id', 0), '清空请假记录');
    console.log('请假记录已清空。');
    return;
  }

  if (cmd === 'class') {
    const name = args.join(' ').trim();
    if (!name) throw new Error('请提供班级名称');
    check(await db.from('app_config').update({ class_name: name }).eq('key', 'main'), '修改班级名');
    console.log('班级名称已改为：' + name);
    return;
  }

  throw new Error('未知命令：' + cmd + '（用 node tools/roster.js 查看用法）');
}

main()
  .then(() => process.exit(0))
  .catch(e => { console.error('错误：' + (e && e.message || e)); process.exit(1); });
