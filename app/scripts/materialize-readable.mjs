/**
 * Yinmo 30 前置：把一次原型读取整理成按页面打开的目录，并写出读取完整度。
 * 不改 Java，不写确认单。
 * node materialize-readable.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readableDir } from './paths.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const toolRoot = path.resolve(here, '../..');
const config = JSON.parse(fs.readFileSync(path.join(toolRoot, '配置.json'), 'utf8'));
const pointer = JSON.parse(fs.readFileSync(path.join(toolRoot, '当前工作空间.json'), 'utf8'));
const relative = String(pointer.workspace_root || '').replace(/\\/g, '/').trim();
if (!relative.startsWith('项目工作空间/') || relative.includes('..')) {
  console.error('当前工作空间无效，请先在 Yinmo 面板执行任意步骤以自动创建工作空间');
  process.exit(1);
}
const projectName = path.basename(config['java项目目录']);
const runsRoot = path.join(toolRoot, '运行', projectName);
const workspace = path.join(toolRoot, pointer.workspace_root);
if (!fs.existsSync(workspace)) {
  console.error('工作空间目录不存在：' + relative);
  process.exit(1);
}
const readable = readableDir(workspace);

function safeName(value) {
  const name = String(value ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '');
  return name || '未命名';
}

function accountFolder(name) {
  const text = String(name || '当前账号');
  const mark = text.indexOf('·');
  return safeName(mark >= 0 ? text.slice(mark + 1).trim() : text);
}

function pickRunId() {
  const pointerFile = path.join(runsRoot, '当前运行.json');
  if (fs.existsSync(pointerFile)) {
    const current = JSON.parse(fs.readFileSync(pointerFile, 'utf8'));
    if (current.status === 'completed' && current.run_id && fs.existsSync(path.join(runsRoot, current.run_id))) {
      return current.run_id;
    }
  }
  const ids = fs.existsSync(runsRoot) ? fs.readdirSync(runsRoot).filter((name) => name.startsWith('RD-')).sort().reverse() : [];
  for (const id of ids) {
    const recordFile = path.join(runsRoot, id, '00_运行记录.json');
    if (!fs.existsSync(recordFile)) continue;
    const item = JSON.parse(fs.readFileSync(recordFile, 'utf8'));
    if (item.status === 'completed' && item.scope === 'full') return id;
  }
  return null;
}

const runId = pickRunId();
if (!runId) {
  console.error('没有找到读取结果');
  process.exit(1);
}
const runDir = path.join(runsRoot, runId);
const record = JSON.parse(fs.readFileSync(path.join(runDir, '00_运行记录.json'), 'utf8'));
const pageList = JSON.parse(fs.readFileSync(path.join(runDir, '01_原型原文', '页面清单.json'), 'utf8'));
const stateIndex = JSON.parse(fs.readFileSync(path.join(runDir, '01_原型原文', '状态索引.json'), 'utf8'));

const staging = readable + '.__new';
fs.rmSync(staging, { recursive: true, force: true });
fs.mkdirSync(staging, { recursive: true });

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function renameRetry(from, to) {
  let last = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      last = error;
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      pause(250);
    }
  }
  const error = new Error('正文目录被占用，旧正文已保留。请关掉正在打开该目录的窗口后再执行。');
  error.code = last && last.code;
  throw error;
}

function swapDir(from, to) {
  const backup = to + '.__old';
  fs.rmSync(backup, { recursive: true, force: true });
  if (fs.existsSync(to)) renameRetry(to, backup);
  try {
    renameRetry(from, to);
  } catch (error) {
    if (!fs.existsSync(to) && fs.existsSync(backup)) renameRetry(backup, to);
    throw error;
  }
  fs.rmSync(backup, { recursive: true, force: true });
}

let swapped = false;
try {
const byRole = {};
for (const page of pageList.pages) {
  const roleDir = path.join(staging, safeName(page.role_name), safeName(page.title));
  fs.mkdirSync(roleDir, { recursive: true });
  const source = path.join(runDir, page.requirement_path);
  fs.copyFileSync(source, path.join(roleDir, '需求说明.md'));
  if (!byRole[page.role_name]) byRole[page.role_name] = [];
  byRole[page.role_name].push(page.title);
}

let leftPage = 0;
let emptyBody = 0;
for (const state of stateIndex.states) {
  const dir = path.join(
    staging,
    safeName(state.role_name),
    safeName(state.page_title),
    accountFolder(state.actor_name)
  );
  fs.mkdirSync(dir, { recursive: true });
  const source = path.join(runDir, state.path);
  fs.copyFileSync(source, path.join(dir, safeName(state.action_name) + '.md'));
  if (state.on_expected_page === false) leftPage += 1;
  if (state.body_status !== 'present') emptyBody += 1;
}

const missingNotes = pageList.pages.filter((page) => page.requirement_status !== 'present');
const errors = record.errors || [];
const passed = record.scope === 'full'
  && record.status === 'completed'
  && errors.length === 0
  && emptyBody === 0
  && pageList.pages.length > 0
  && stateIndex.states.length > 0;

const lines = [
  '# 读取完整度',
  '',
  passed ? '结论：通过。' : '结论：不通过。',
  '',
  '- 运行编号：' + runId,
  '- 范围：只看二期页面',
  '- 状态：' + record.status,
  '- 页面：' + pageList.pages.length,
  '- 情景正文：' + stateIndex.states.length,
  '- 需求说明缺失：' + missingNotes.length,
  '- 画面为空：' + emptyBody,
  '- 原型把账号带离本页：' + leftPage,
  '- 读取失败：' + errors.length,
  '',
  '## 各入口页面',
  ''
];
for (const [role, titles] of Object.entries(byRole)) {
  lines.push('### ' + role + '（' + titles.length + '）', '', titles.map((title) => '- ' + title).join('\n'), '');
}
if (missingNotes.length) {
  lines.push('## 需求说明缺失', '', missingNotes.map((page) => '- ' + page.role_name + ' / ' + page.title).join('\n'), '');
}
if (errors.length) {
  lines.push('## 读取失败', '', errors.map((item) => '- ' + [item.role, item.page_id, item.action, item.message].filter(Boolean).join(' / ')).join('\n'), '');
}
lines.push('给人看的正文在本工作空间的 `10_原型原文_Playwright读取`。机器原文留在 `运行/' + projectName + '/' + runId + '`。', '');

const summary = {
  passed,
  pages: pageList.pages.length,
  states: stateIndex.states.length,
  missingNotes: missingNotes.length,
  emptyBody,
  leftPage,
  errors: errors.length
};
  if (!passed) {
    console.log(JSON.stringify(summary));
    process.exitCode = 1;
  } else {
    swapDir(staging, readable);
    swapped = true;
    const report = path.join(workspace, '00_工作进度_人类只读', '读取完整度.md');
    fs.mkdirSync(path.dirname(report), { recursive: true });
    fs.writeFileSync(report, lines.join('\n'));
    console.log(JSON.stringify(summary));
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  if (!swapped) fs.rmSync(staging, { recursive: true, force: true });
}
