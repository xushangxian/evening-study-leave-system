#!/usr/bin/env node
/**
 * 晚自习请假收集系统 · 数据备份
 * 通过 CloudBase CLI（tcb db execute）拉取线上 PostgreSQL 全部业务表，
 * 导出为 JSON + CSV（带 UTF-8 BOM，Excel 可直接打开），按日期戳归档。
 *
 * 用法：
 *   node tools/backup.js                # 备份到 ./backups/<时间戳>/
 *   node tools/backup.js --out <目录>   # 指定输出目录
 *
 * 前提：已 tcb login，且当前登录账号对该环境有数据库读权限。
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ENV = 'autonomous-bonobo-d4d3wceaacda7e';
// 备份的业务表（spatial_ref_sys 为 PostGIS 系统表，不备份）
const TABLES = [
  { name: 'roster', order: 'sort_order' },
  { name: 'leaves', order: 'leave_date, created_at' },
  { name: 'leaves_bak_20261130', order: 'leave_date, created_at' },
  { name: 'long_leaves', order: 'start_date' },
  { name: 'app_config', order: 'key' },
  { name: 'student_pins', order: 'name' },
];

function stampNow() {
  const d = new Date(Date.now() + 8 * 3600 * 1000); // 上海时间
  const p = n => (n < 10 ? '0' : '') + n;
  return d.toISOString().slice(0, 10).replace(/-/g, '') + '_' +
    p(d.getUTCHours()) + p(d.getUTCMinutes()) + p(d.getUTCSeconds());
}

function runSql(sql) {
  // 必须用 shell:true 才能解析 PATH 中的 tcb.cmd；此时 SQL 含空格需整体加引号，
  // 否则会被拆成多个参数导致 tcb 只拿到 "SELECT"（返回空结果）。
  const quoted = '"' + sql.replace(/"/g, '\\"') + '"';
  const r = spawnSync('tcb', ['db', 'execute', '-e', ENV, '--json', '--sql', quoted], {
    encoding: 'utf8', shell: true, maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) throw r.error;
  const txt = (r.stdout || '') + (r.status !== 0 ? '\n' + (r.stderr || '') : '');
  const i = txt.indexOf('{');
  if (i < 0) throw new Error('无法解析 tcb 输出：' + txt.slice(0, 300));
  let j;
  try { j = JSON.parse(txt.slice(i)); } catch (e) { throw new Error('tcb 输出非 JSON：' + txt.slice(i, i + 300)); }
  if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
  return j.data;
}

function parseRows(data) {
  const cols = data.Columns || [];
  const rows = (data.Rows || []).map(line => {
    let arr;
    try { arr = JSON.parse(line); } catch (e) { arr = [line]; }
    const o = {};
    cols.forEach((c, i) => { o[c] = arr[i]; });
    return o;
  });
  return { cols, rows };
}

function csvCell(v) {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}
function toCsv(cols, rows) {
  const lines = [cols.map(csvCell).join(',')];
  rows.forEach(r => lines.push(cols.map(c => csvCell(r[c])).join(',')));
  return '\uFEFF' + lines.join('\r\n');
}

(async () => {
  const argOut = process.argv.indexOf('--out');
  const outDir = argOut >= 0 ? path.resolve(process.argv[argOut + 1]) : path.resolve(__dirname, '..', 'backups', stampNow());
  fs.mkdirSync(outDir, { recursive: true });

  const manifest = { envId: ENV, createdAt: new Date().toISOString(), tables: {} };
  let total = 0;

  for (const t of TABLES) {
    process.stdout.write('备份 ' + t.name + ' ... ');
    try {
      const data = runSql(`SELECT * FROM ${t.name} ORDER BY ${t.order}`);
      const { cols, rows } = parseRows(data);
      fs.writeFileSync(path.join(outDir, t.name + '.json'), JSON.stringify(rows, null, 2), 'utf8');
      fs.writeFileSync(path.join(outDir, t.name + '.csv'), toCsv(cols, rows), 'utf8');
      manifest.tables[t.name] = { rows: rows.length, columns: cols };
      total += rows.length;
      console.log(rows.length + ' 行');
    } catch (e) {
      manifest.tables[t.name] = { error: String(e.message || e) };
      console.log('失败：' + (e.message || e));
    }
  }

  manifest.totalRows = total;
  fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log('\n备份完成：' + outDir);
  console.log('合计 ' + total + ' 行');
  console.log(JSON.stringify(manifest.tables, null, 2));
})();
