/**
 * Yinmo · 引码 — 本机面板服务。
 * 只监听 127.0.0.1；不改 Java 业务代码；访问码只在内存中用于脱敏日志。
 * node yinmo-server.mjs
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openReviewDialog } from './open-review-dialog.mjs';
import { sheetRows, followUpOf, followUpShouldStayOpen, planProblems, statusNeedsReply, isPlanReady } from './confirm-status.mjs';
import {
  DIRS, FILES, PRODUCT_DIRS,
  catalogFile, sheetFile as sheetPathOf, planFile as planPathOf, progressDir
} from './paths.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const toolRoot = path.resolve(here, '../..');
const port = Number(process.env.YINMO_PORT || process.env.PIPELINE_PORT || 4731);
// 本机默认只绑回环；Docker 里设 YINMO_HOST=0.0.0.0 才能从宿主机打开页面
const host = String(process.env.YINMO_HOST || '127.0.0.1').trim() || '127.0.0.1';
const pageFile = path.join(toolRoot, 'app', 'panel', 'index.html');

const stages = [
  { id: 'read', name: '读取原型', status: 'idle', detail: '', display: '待初次执行', note: '', mode: '', attempt: 0, started_at: '', finished_at: '' },
  { id: 'code', name: '理解代码', status: 'idle', detail: '', display: '待初次执行', note: '', mode: '', attempt: 0, started_at: '', finished_at: '' },
  { id: 'review', name: '需求复核', status: 'idle', detail: '', display: '待初次执行', note: '', mode: '', attempt: 0, started_at: '', finished_at: '' },
  { id: 'plan', name: '按计划编码', status: 'idle', detail: '', display: '待初次执行', note: '', mode: '', attempt: 0, started_at: '', finished_at: '' }
];
const logs = [];
const clients = new Set();
let running = false;
let cancelRequested = false;
const children = new Set();
let secret = '';

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function workspaceRelativeOk(relative) {
  const text = String(relative || '').replace(/\\/g, '/').trim();
  return text.startsWith('项目工作空间/') && !text.includes('..');
}

/** 配置里的路径：绝对路径照旧；相对路径相对 Yinmo 根目录，不依赖启动 cwd */
function resolveConfigPath(input) {
  const text = String(input || '').trim();
  if (!text) return '';
  return path.isAbsolute(text) ? path.resolve(text) : path.resolve(toolRoot, text);
}

function portableConfigPath(abs) {
  const resolved = path.resolve(abs);
  const rel = path.relative(toolRoot, resolved);
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
  return slash(resolved);
}

function loadRoots() {
  const config = readJson(path.join(toolRoot, '配置.json'));
  const pointer = softJson(path.join(toolRoot, '当前工作空间.json'), {});
  secret = String(config['访问码'] || '');
  const relative = String(pointer.workspace_root || '').trim();
  return {
    config,
    pointer,
    projectName: path.basename(config['java项目目录'] || ''),
    // 无效指针时不要回落到 toolRoot，避免清空/写出误伤根目录
    workspace: workspaceRelativeOk(relative) ? path.join(toolRoot, relative) : '',
    runsRoot: path.join(toolRoot, '运行', path.basename(config['java项目目录'] || 'unknown'))
  };
}

function redact(line) {
  const text = String(line || '');
  return secret ? text.split(secret).join('****') : text;
}

function send(payload) {
  const body = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) res.write(body);
}

/** 30/40 唤不起 Cursor 草稿时，把可贴话术推到面板 */
function publishCopyPrompt(dialog, stageId) {
  if (!dialog || !dialog.need_manual_copy || !dialog.prompt) return;
  send({
    type: 'copy_prompt',
    stage: stageId || (dialog.stage === 'plan' ? 'plan' : 'review'),
    title: (dialog.stage === 'plan' ? '40' : '30') + ' · 请复制话术到 Cursor',
    text: dialog.reason || '无法自动打开 Cursor 对话草稿，请复制话术后到 Cursor 粘贴执行。',
    prompt: dialog.prompt,
    brief: dialog.brief || ''
  });
}

function log(stage, line) {
  const item = { stage, line: redact(line).slice(0, 500), at: new Date().toISOString() };
  logs.push(item);
  if (logs.length > 2000) logs.shift();
  send({ type: 'log', item });
  console.log(`[${stage}] ${item.line}`);
}

function publish() {
  // 展示状态只算一次，再发给面板并供 progress 复用
  refreshDisplays();
  send({
    type: 'state',
    running,
    stages,
    freshness: freshness(),
    progress: currentStep(false),
    needsReply: sheetNeedsReply(),
    outputs: outputs()
  });
}

function clearStageLogs(ids) {
  for (let index = logs.length - 1; index >= 0; index -= 1) {
    if (ids.has(logs[index].stage)) logs.splice(index, 1);
  }
  send({ type: 'trim', stages: [...ids] });
}

function stageOf(id) {
  return stages.find((item) => item.id === id);
}

function softJson(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function sheetFile(roots) {
  if (!roots.workspace) return '';
  return sheetPathOf(roots.workspace);
}

function planFile(roots) {
  if (!roots.workspace) return '';
  return planPathOf(roots.workspace);
}

function hasSheet(roots) {
  return fs.existsSync(sheetFile(roots));
}

function hasPlanFile(roots) {
  return fs.existsSync(planFile(roots));
}

function hasCodeCatalog(roots) {
  return fs.existsSync(catalogPath(roots));
}

function reviewFacts(roots) {
  if (!hasSheet(roots)) return { hasSheet: false, hasPlan: false, needsReply: false, ready: false, openCount: 0, note: '' };
  const sheetText = fs.readFileSync(sheetFile(roots), 'utf8');
  const rows = sheetRows(sheetText);
  const followUp = followUpOf(sheetText);
  const needsReply = followUpShouldStayOpen(rows, followUp);
  const openCount = rows.filter((row) => row.status === '否' || row.status === '根据最终答复重新描述疑问').length;
  const listed = prototypePages(roots);
  const planText = hasPlanFile(roots) ? fs.readFileSync(planFile(roots), 'utf8') : '';
  const ready = !listed.error && isPlanReady(sheetText, planText, listed.pages).ready;
  const notes = [];
  if (needsReply && openCount) notes.push('还有 ' + openCount + ' 行未确认');
  if (!hasPlanFile(roots)) notes.push('计划未写出');
  else if (!ready && listed.error) notes.push(listed.error);
  else if (!ready) notes.push('计划未就绪');
  return { hasSheet: true, hasPlan: hasPlanFile(roots), needsReply, ready, openCount, note: notes.join(' · ') };
}

function lastReviewAttempt(roots, mode) {
  const index = softJson(path.join(progressDir(roots.workspace), FILES.dialogIndex), { attempts: [] });
  const wanted = mode === 'reply' ? 'reply' : 'clear';
  const same = (index.attempts || []).filter((item) => item && (item.stage || 'review') === 'review' && (item.mode || 'clear') === wanted);
  const last = same[same.length - 1];
  return last && last.n ? last.n : 0;
}

function runningLabel(stage) {
  if (stage.mode === 'reply') {
    return stage.attempt ? ('确认回复第 ' + stage.attempt + ' 次执行中') : '确认回复执行中';
  }
  if (stage.mode === 'first') return '初次执行中';
  return '清空重跑执行中';
}

/** 失败/停止后的人工重跑提示：不自动清盘，也不回落成「完成」 */
function retryHint(id, roots) {
  const prior = id === 'read' ? !!completedRead(roots)
    : id === 'code' ? hasCodeCatalog(roots)
      : id === 'review' ? hasSheet(roots)
        : false;
  if (id === 'plan') {
    return '失败后不会改确认单和计划。修好 30 后，再点本步右侧按钮重试。';
  }
  if (id === 'review' && prior) {
    return '不会自动清理旧确认单/计划。整步重来请点「清空重跑」；只交回填好的确认单请点「确认回复」。';
  }
  if (prior) return '不会自动清理旧成果。要重来请点右侧「清空重跑」。';
  return '请点右侧「初次执行」再试。';
}

function displayFor(id) {
  const stage = stageOf(id);
  const roots = loadRoots();
  // 失败/停止：保持失败态，不偷偷回落「完成」；只提示人去点清空重跑/初次执行
  if (stage.status === 'failed') {
    return {
      display: stage.detail ? ('失败-' + stage.detail) : '失败',
      note: retryHint(id, roots)
    };
  }
  if (stage.status === 'cancelled') {
    return {
      display: '已停止',
      note: (stage.detail ? stage.detail + '。' : '') + retryHint(id, roots)
    };
  }
  if (stage.status === 'running') {
    return { display: runningLabel(stage), note: stage.detail || '' };
  }
  if (id === 'read') {
    const current = completedRead(roots);
    if (current) return { display: '完成-原型已全部读取', note: '沿用 ' + current.run_id };
    return { display: '待初次执行', note: '' };
  }
  if (id === 'code') {
    if (hasCodeCatalog(roots)) return { display: '完成-代码索引已创建', note: '已有代码目录' };
    return { display: '待初次执行', note: '' };
  }
  if (id === 'review') {
    const facts = reviewFacts(roots);
    if (!facts.hasSheet) return { display: '待初次执行', note: '' };
    if (facts.ready) return { display: '完成-最终执行计划已就绪', note: '' };
    if (!facts.hasPlan) {
      if (stage.mode === 'reply' && stage.attempt) {
        return { display: '确认回复第 ' + stage.attempt + ' 次执行中', note: facts.note };
      }
      return { display: '等待 Cursor 写出成果', note: facts.note || (stage.attempt ? ('第 ' + stage.attempt + ' 次已交出去') : '') };
    }
    if (stage.mode === 'reply' && stage.status === 'waiting' && stage.attempt) {
      return { display: '确认回复第 ' + stage.attempt + ' 次执行中', note: facts.note };
    }
    return { display: '需求确认单待确认', note: facts.note };
  }
  if (id === 'plan') {
    if (stage.status === 'done') return { display: '完成-计划已校验，可编码', note: '' };
    return { display: '待初次执行', note: '' };
  }
  return { display: stage.detail || stage.status, note: '' };
}

function reconcileReview(roots) {
  const stage = stageOf('review');
  if (stage.status === 'running' || stage.status === 'failed' || stage.status === 'cancelled') return;
  const facts = reviewFacts(roots);
  if (!facts.hasSheet) {
    if (stage.status === 'done' || stage.status === 'waiting' || stage.status === 'skipped') {
      stage.status = 'idle';
      stage.finished_at = '';
    }
    return;
  }
  if (facts.ready) {
    stage.status = 'done';
    if (!stage.finished_at) stage.finished_at = new Date().toISOString();
    return;
  }
  stage.status = 'waiting';
}

/** 10/20 的 idle/done 跟磁盘对齐，避免进度里还是 done 但当前运行已没了 */
function reconcileUpstream(roots) {
  for (const id of ['read', 'code']) {
    const stage = stageOf(id);
    if (stage.status === 'running' || stage.status === 'failed' || stage.status === 'cancelled') continue;
    const ready = id === 'read' ? !!completedRead(roots) : hasCodeCatalog(roots);
    stage.status = ready ? 'done' : 'idle';
    if (!ready) {
      stage.finished_at = '';
      stage.mode = '';
      stage.attempt = 0;
    } else if (!stage.finished_at) {
      stage.finished_at = new Date().toISOString();
    }
  }
}

function refreshDisplays() {
  const roots = loadRoots();
  reconcileUpstream(roots);
  reconcileReview(roots);
  for (const stage of stages) {
    const view = displayFor(stage.id);
    stage.display = view.display;
    stage.note = view.note;
  }
}

function mark(id, status, detail, options) {
  const stage = stageOf(id);
  if (options && options.mode) stage.mode = options.mode;
  if (options && options.attempt != null) stage.attempt = options.attempt;
  if (status === 'running' && stage.status !== 'running') stage.started_at = new Date().toISOString();
  if (status === 'running') stage.finished_at = '';
  stage.status = status;
  stage.detail = detail || '';
  if (status === 'done' || status === 'failed' || status === 'cancelled' || status === 'skipped') {
    stage.finished_at = new Date().toISOString();
  }
  publish();
  saveProgress();
}

function beginMode(id, strategy) {
  const roots = loadRoots();
  const stage = stageOf(id);
  if (strategy === 'reply') {
    stage.mode = 'reply';
    return;
  }
  const hasResult = id === 'read' ? !!completedRead(roots)
    : id === 'code' ? hasCodeCatalog(roots)
      : id === 'review' ? hasSheet(roots)
        : stage.status === 'done';
  stage.mode = hasResult ? 'clear' : 'first';
  stage.attempt = 0;
}

const stepNo = { read: '10', code: '20', review: '30', plan: '40' };

function progressFile(name) {
  return path.join(progressDir(loadRoots().workspace), name);
}

/** @param {boolean} [refresh=true] 为 false 时假定调用方刚算过展示状态 */
function currentStep(refresh = true) {
  if (refresh) refreshDisplays();
  const running = stages.find((item) => item.status === 'running');
  if (running) return stepNo[running.id] + ' ' + (running.display || running.name);
  const waiting = stages.find((item) => item.status === 'waiting');
  if (waiting) return stepNo[waiting.id] + ' ' + (waiting.display || waiting.name);
  const failed = stages.find((item) => item.status === 'failed');
  if (failed) return stepNo[failed.id] + ' ' + (failed.display || failed.name);
  const done = [...stages].reverse().find((item) => item.status === 'done');
  if (done) return stepNo[done.id] + ' ' + (done.display || done.name);
  return '尚未开始';
}

function renderProgress(payload) {
  const rows = payload.stages.map((item) => {
    return '| ' + item.no + ' | ' + item.name + ' | ' + (item.display || item.status_text) + ' | ' + (item.note || item.detail || '') + ' | ' + (item.result || '还没有') + ' |';
  });
  return [
    '# 工作进度',
    '',
    '面板：' + payload.panel,
    '工作空间：' + payload.workspace_id,
    '更新时间：' + payload.updated_at,
    '',
    '当前大步骤：' + payload.current_step,
    '',
    '| 步骤 | 名称 | 状态 | 说明 | 成果 |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
    '',
    '本目录只给人看。关闭面板再打开后，按这里的步骤和成果恢复。',
    ''
  ].join('\n');
}

function saveProgress() {
  try {
    const roots = loadRoots();
    if (!roots.workspace || !fs.existsSync(roots.workspace)) return;
    const dir = progressDir(roots.workspace);
    fs.mkdirSync(dir, { recursive: true });
    refreshDisplays();
    const results = {};
    for (const item of outputs()) results[item.id] = results[item.id] ? results[item.id] + '、' + item.label : item.label;
    const payload = {
      panel: 'http://127.0.0.1:' + port,
      workspace_id: roots.pointer.workspace_id || '',
      updated_at: new Date().toISOString(),
      current_step: currentStep(false),
      stages: stages.map((item) => ({
        id: item.id,
        no: stepNo[item.id],
        name: item.name,
        status: item.status,
        status_text: item.display || item.status,
        display: item.display || '',
        note: item.note || '',
        mode: item.mode || '',
        attempt: item.attempt || 0,
        detail: item.detail,
        started_at: item.started_at,
        finished_at: item.finished_at,
        result: results[item.id] || ''
      })),
      logs: logs.slice(-80)
    };
    fs.writeFileSync(path.join(dir, FILES.progressJson), JSON.stringify(payload, null, 2));
    fs.writeFileSync(path.join(dir, FILES.progressMd), renderProgress(payload));
  } catch (error) {
    console.log('[progress] ' + (error instanceof Error ? error.message : String(error)));
  }
}

function restoreProgress() {
  try {
    const file = progressFile(FILES.progressJson);
    if (!fs.existsSync(file)) return;
    const saved = readJson(file);
    for (const item of saved.stages || []) {
      const stage = stageOf(item.id);
      if (!stage) continue;
      stage.status = item.status || 'idle';
      stage.detail = item.detail || '';
      stage.mode = item.mode || '';
      stage.attempt = item.attempt || 0;
      stage.started_at = item.started_at || '';
      stage.finished_at = item.finished_at || '';
      if (stage.status === 'running') {
        stage.status = 'failed';
        stage.detail = '面板关闭时这一步还没结束，请重跑';
      }
    }
    for (const item of saved.logs || []) {
      if (item && item.line) logs.push({ stage: item.stage || '', line: String(item.line).slice(0, 500), at: item.at || '' });
    }
    refreshDisplays();
  } catch (error) {
    console.log('[progress] ' + (error instanceof Error ? error.message : String(error)));
  }
}

function outputs() {
  const { workspace } = loadRoots();
  if (!workspace) return [];
  return [
    { id: 'read', label: DIRS.read, path: path.join(workspace, DIRS.read) },
    { id: 'code', label: FILES.catalog, path: catalogFile(workspace) },
    { id: 'review', role: 'sheet', label: FILES.sheet, path: sheetPathOf(workspace) },
    { id: 'review', role: 'plan', label: FILES.plan, path: planPathOf(workspace) }
  ].filter((item) => fs.existsSync(item.path)).map((item) => {
    const resolved = path.resolve(item.path);
    const dir = fs.statSync(resolved).isDirectory() ? resolved : path.dirname(resolved);
    return {
      id: item.id,
      role: item.role || '',
      label: item.label,
      path: resolved.split(path.sep).join('/'),
      dir: dir.split(path.sep).join('/'),
      single: statIsFile(resolved)
    };
  });
}

function insideRoot(target) {
  const root = path.resolve(toolRoot);
  const resolved = path.resolve(String(target || ''));
  const rootCmp = root.toLowerCase();
  const fileCmp = resolved.toLowerCase();
  return fileCmp === rootCmp || fileCmp.startsWith(rootCmp + path.sep);
}

function statIsFile(resolved) {
  return fs.statSync(resolved).isFile();
}

function previewTarget(target) {
  if (!insideRoot(target) || !fs.existsSync(target)) return null;
  const resolved = path.resolve(target);
  const hit = outputs().find((item) => item.single && path.resolve(item.path).toLowerCase() === resolved.toLowerCase());
  if (!hit) return null;
  const text = fs.readFileSync(resolved, 'utf8');
  const limit = 120000;
  const shown = resolved.split(path.sep).join('/');
  return {
    kind: 'file',
    path: shown,
    text: text.length > limit ? text.slice(0, limit) : text,
    truncated: text.length > limit,
    chars: text.length
  };
}

function openResult(target) {
  if (!insideRoot(target) || !fs.existsSync(target)) return { ok: false, error: '目录不在工程里。' };
  const resolved = path.resolve(target);
  if (!fs.statSync(resolved).isDirectory()) return { ok: false, error: '单个文件请用预览。' };
  if (process.platform !== 'win32') {
    return { ok: false, error: '当前环境不能打开资源管理器，请在面板里复制路径：' + slash(resolved) };
  }
  const child = spawn('explorer.exe', [resolved], { detached: true, stdio: 'ignore' });
  child.unref();
  return { ok: true };
}

function runningInDocker() {
  try {
    if (fs.existsSync('/.dockerenv')) return true;
  } catch {
    // ignore
  }
  return Boolean(process.env.YINMO_IN_DOCKER);
}

/**
 * Windows 本机：系统「选择文件夹 / 选择文件」对话框。
 * 产品只支持 Windows；Docker 容器里没有桌面，不能也不该浏览容器内 /etc。
 */
function pickPath(kind, startPath) {
  if (runningInDocker()) {
    return Promise.resolve({
      ok: false,
      error: '当前是 Docker 容器：不能弹 Windows 选目录。请用本机「打开Yinmo.bat」配路径；或在 deploy/acr.env 写 YINMO_JAVA_HOST / YINMO_DATA_DIR，容器内 Java 固定为 /work/java。'
    });
  }
  if (process.platform !== 'win32') {
    return Promise.resolve({ ok: false, error: '选择目录/文件仅支持 Windows 本机面板。' });
  }
  const wantDir = kind === 'directory' || kind === 'dir' || kind === 'folder';
  const pickKind = wantDir ? 'directory' : 'file';
  // 相对路径先落到绝对，方便对话框定位；选完再 portableConfigPath 收回相对
  const rawStart = String(startPath || '').trim();
  const absoluteStart = rawStart
    ? (path.isAbsolute(rawStart) ? path.resolve(rawStart) : resolveConfigPath(rawStart))
    : '';
  const script = path.join(here, 'pick-path.ps1');

  return new Promise((resolve) => {
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-STA',
      '-ExecutionPolicy', 'Bypass',
      '-File', script,
      '-Kind', pickKind,
      '-Start', absoluteStart
    ], {
      windowsHide: false,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const chunks = [];
    let err = '';
    child.stdout.on('data', (chunk) => { chunks.push(Buffer.from(chunk)); });
    child.stderr.on('data', (chunk) => { err += String(chunk); });
    child.on('error', (error) => {
      resolve({ ok: false, error: '无法打开系统对话框：' + (error.message || String(error)) });
    });
    child.on('exit', (code) => {
      const b64 = Buffer.concat(chunks).toString('utf8').replace(/\s+/g, '').trim();
      if (!b64) {
        resolve({
          ok: false,
          cancelled: true,
          error: err.trim() || (code ? ('选择对话框异常退出：' + code) : '已取消选择')
        });
        return;
      }
      let chosen = '';
      try {
        chosen = Buffer.from(b64, 'base64').toString('utf8').trim();
      } catch {
        resolve({ ok: false, error: '选择路径解码失败' });
        return;
      }
      if (!chosen) {
        resolve({ ok: false, cancelled: true, error: err.trim() || '已取消选择' });
        return;
      }
      resolve({ ok: true, path: portableConfigPath(chosen) });
    });
  });
}

const stepOrder = ['read', 'code', 'review', 'plan'];

function parseRun(body) {
  const list = Array.isArray(body.steps) ? body.steps : [];
  const unique = [...new Set(list)];
  if (!unique.length) return { ok: false, error: '没有选择清空重跑。' };
  if (unique.some((id) => !stepOrder.includes(id))) return { ok: false, error: '步骤只能是 10、20、30、40。' };
  const steps = stepOrder.filter((id) => unique.includes(id));
  const raw = body.strategies && typeof body.strategies === 'object' ? body.strategies : {};
  const modes = steps.map((id) => raw[id]);
  if (modes.some((mode) => mode !== 'clear' && mode !== 'reply')) {
    return { ok: false, error: '清空重跑才会执行。跳过的步骤不要提交。' };
  }
  const reply = modes.every((mode) => mode === 'reply');
  if (!reply && modes.some((mode) => mode === 'reply')) {
    return { ok: false, error: '清空重跑和确认回复要分开执行。' };
  }
  if (reply && (steps.length !== 1 || steps[0] !== 'review')) {
    return { ok: false, error: '确认回复只用于 30。' };
  }
  const strategies = {};
  for (const id of steps) strategies[id] = reply ? 'reply' : 'clear';
  return { ok: true, steps, strategies };
}

function freshness() {
  const roots = loadRoots();
  const current = completedRead(roots);
  const read = current ? '沿用 ' + current.run_id : '还没有完整读取';
  const code = fs.existsSync(catalogPath(roots)) ? '沿用已有代码目录' : '还没有代码目录';
  const review = fs.existsSync(sheetFile(roots)) ? '已有确认单' : '还没有确认单';
  return { read, code, review };
}

function sheetNeedsReply() {
  const roots = loadRoots();
  const sheet = sheetFile(roots);
  if (!fs.existsSync(sheet)) return false;
  try {
    const text = fs.readFileSync(sheet, 'utf8');
    const rows = sheetRows(text);
    if (!rows.length) return false;
    return followUpShouldStayOpen(rows, followUpOf(text));
  } catch {
    return false;
  }
}

function catalogPath(roots) {
  if (!roots.workspace) return '';
  return catalogFile(roots.workspace);
}

function completedRead(roots) {
  const currentFile = path.join(roots.runsRoot, '当前运行.json');
  if (!fs.existsSync(currentFile)) return null;
  try {
    const current = readJson(currentFile);
    if (current.status !== 'completed' || !current.run_id) return null;
    const runDir = path.join(roots.runsRoot, current.run_id);
    const pages = path.join(runDir, '01_原型原文', '页面清单.json');
    const states = path.join(runDir, '01_原型原文', '状态索引.json');
    if (!fs.existsSync(pages) || !fs.existsSync(states)) return null;
    return current;
  } catch {
    return null;
  }
}

function fail(id, message) {
  log(id, message);
  mark(id, 'failed', message);
}

function readBlocker(roots) {
  const config = roots.config;
  if (!String(config['原型地址'] || '').trim()) return '已打断：配置里没有原型地址，读取原型无法开始。';
  const javaDir = config['java项目目录'];
  if (!javaDir || !fs.existsSync(javaDir)) return '已打断：配置里的 Java 项目目录不存在，读取原型无法开始。';
  if (!String(config['访问码'] || '').trim()) return '已打断：配置里没有访问码，读取原型无法开始。';
  return '';
}

function codeBlocker(roots) {
  const javaDir = roots.config['java项目目录'];
  if (!javaDir || !fs.existsSync(javaDir)) return '已打断：Java 项目目录不存在，理解代码无法开始。原代码目录保留。';
  if (!hasJavaCode(javaDir)) {
    return '已打断：Java 项目里没有 src/main 下的 Java 代码，理解代码无法开始。原代码目录保留。';
  }
  return '';
}

function spawnNode(args) {
  const child = spawn(process.execPath, args, {
    cwd: here,
    windowsHide: true,
    detached: process.platform !== 'win32'
  });
  children.add(child);
  child.on('exit', () => children.delete(child));
  return child;
}

function pipe(child, stage) {
  const onData = (chunk) => {
    for (const line of chunk.toString('utf8').split(/\r?\n/)) {
      if (line.trim()) log(stage, line);
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
}

function waitChild(child) {
  return new Promise((resolve) => {
    child.on('exit', (code) => resolve(code == null ? 1 : code));
  });
}

function killAll() {
  for (const child of children) {
    if (!child.pid) continue;
    if (process.platform === 'win32') {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
    } else {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
      }
    }
  }
}

async function runRead() {
  mark('read', 'running', '正在读取原型');
  log('read', '清空重跑：整遍重读。完成前不替换当前运行，也不删除已有正文。历史运行目录保留。');
  const child = spawnNode([path.join(here, 'read-prototype.mjs'), '--workers', '12']);
  pipe(child, 'read');
  const code = await waitChild(child);
  if (cancelRequested) {
    mark('read', 'cancelled', '已停止');
    return false;
  }
  if (code !== 0) {
    mark('read', 'failed', '退出码 ' + code);
    return false;
  }
  mark('read', 'done', '读取结束');
  return true;
}

function replaceFile(staging, target) {
  const backup = target + '.__old';
  fs.rmSync(backup, { force: true });
  if (fs.existsSync(target)) fs.renameSync(target, backup);
  try {
    fs.renameSync(staging, target);
  } catch (error) {
    if (!fs.existsSync(target) && fs.existsSync(backup)) fs.renameSync(backup, target);
    throw error;
  }
  fs.rmSync(backup, { force: true });
}

async function runCode() {
  mark('code', 'running', '正在扫描代码');
  const out = catalogPath(loadRoots());
  const staging = out + '.__new';
  fs.rmSync(staging, { force: true });
  log('code', '清空重跑：整遍扫描。成功后才替换代码目录，失败则保留原文件。');
  const child = spawnNode([path.join(here, 'scan-code.mjs'), '--out', staging]);
  pipe(child, 'code');
  const code = await waitChild(child);
  if (cancelRequested) {
    fs.rmSync(staging, { force: true });
    mark('code', 'cancelled', '已停止');
    return false;
  }
  if (code !== 0 || !fs.existsSync(staging)) {
    fs.rmSync(staging, { force: true });
    mark('code', 'failed', code !== 0 ? '退出码 ' + code : '没有写出新的代码目录');
    return false;
  }
  try {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    replaceFile(staging, out);
  } catch (error) {
    fs.rmSync(staging, { force: true });
    mark('code', 'failed', error instanceof Error ? error.message : String(error));
    return false;
  }
  mark('code', 'done', '代码目录已写出');
  return true;
}

async function runReview(selected) {
  const roots = loadRoots();
  const current = completedRead(roots);
  const catalog = catalogPath(roots);
  if (!current || !fs.existsSync(catalog)) {
    const missing = [];
    if (!current) missing.push('读取原型');
    if (!fs.existsSync(catalog)) missing.push('理解代码');
    fail('review', '已打断：上一阶段文件没就绪（' + missing.join('、') + '）。本次不清理复核结果。');
    return false;
  }
  mark('review', 'running', '正在整理正文');
  log('review', '清空重跑：确认单里的答复保留。正文在整理通过后才替换。按 ' + current.run_id + ' 和代码目录重新整理。');
  const child = spawnNode([path.join(here, 'materialize-readable.mjs')]);
  pipe(child, 'review');
  const code = await waitChild(child);
  if (cancelRequested) {
    mark('review', 'cancelled', '已停止');
    return false;
  }
  if (code !== 0) {
    mark('review', 'failed', '整理未通过，旧正文还在');
    return false;
  }
  const spec = readSpec(loadRoots());
  if (spec.error) {
    fail('review', spec.error);
    return false;
  }
  // 初次执行时确认单多半还不存在，由 Cursor 新建；有旧表才回写追问
  const sheetPath = sheetFile(roots);
  const followUp = fs.existsSync(sheetPath) ? applyFollowUp(sheetPath) : 'Y';
  log('review', '已阅读代码规范 ' + spec.path + '（' + spec.chars + ' 字）。是否还有其他追问：' + followUp
    + (fs.existsSync(sheetPath) ? '' : '（确认单尚未写出，交 Cursor 新建）'));
  const { workspace, runsRoot } = loadRoots();
  const latest = fs.existsSync(path.join(runsRoot, '当前运行.json'))
    ? readJson(path.join(runsRoot, '当前运行.json'))
    : {};
  const catalogNowFile = catalogPath({ workspace });
  const catalogNow = softJson(catalogNowFile, {});
  const execution = {
    schema_version: 1,
    status: 'completed',
    finished_at: new Date().toISOString(),
    rerun: [...selected],
    strategy: 'clear',
    read: { run_id: latest.run_id || '', status: latest.status || '' },
    code: {
      engine: catalogNow.engine || '',
      source_files: catalogNow.source_files || 0,
      controllers: new Set((catalogNow.controllers || []).map((item) => item.class)).size,
      entities: (catalogNow.entities || []).length,
      git_head: catalogNow.git_head || ''
    },
    review_sheet: DIRS.review + '/' + FILES.sheet,
    spec: { path: spec.path, chars: spec.chars, sha256: spec.sha256 },
    是否还有其他追问: followUp
  };
  fs.mkdirSync(progressDir(workspace), { recursive: true });
  fs.writeFileSync(path.join(progressDir(workspace), FILES.execution), JSON.stringify(execution, null, 2));
  mark('review', 'running', '正在创建对话');
  try {
    const dialog = await openReviewDialog(loadRoots(), followUp, (waited) => {
      mark('review', 'running', '正在创建对话 · 已等 ' + waited + ' 秒');
    });
    if (dialog.previous_ids.length) {
      log('review', '检索到上一次对话 ' + dialog.previous_ids.join('、') + '。不能把这轮提示送进去，已新开第 ' + dialog.n + ' 次。');
    } else if (dialog.reason) {
      log('review', dialog.reason);
    } else {
      log('review', '没有检索到上一次对话框。已新开第 ' + dialog.n + ' 次。');
    }
    if (dialog.cursor_id) {
      log('review', 'Cursor 已记下这次对话 ' + dialog.cursor_id + '。请在侧边栏找到它；若提示词还停在输入框，回车即可。');
    }
    publishCopyPrompt(dialog, 'review');
    mark('review', 'waiting', dialog.reason || ('请在 Cursor 回车。第 ' + dialog.n + ' 次'), {
      mode: 'clear',
      attempt: dialog.n || 0
    });
  } catch (error) {
    const reason = '无法唤起 Cursor 对话框。请联系作者 476231418 更新补丁。其他开发者处理不了，常见原因是系统不是 Windows，或 Cursor 版本不同。';
    log('review', reason + ' ' + (error instanceof Error ? error.message : String(error)));
    fail('review', reason);
    return false;
  }
  return true;
}

function prototypePages(roots) {
  const current = completedRead(roots);
  if (!current) return { error: '没有完整的原型读取。', pages: [] };
  const list = softJson(path.join(roots.runsRoot, current.run_id, '01_原型原文', '页面清单.json'), null);
  if (!list || !Array.isArray(list.pages)) return { error: '页面清单无法阅读。', pages: [] };
  const pages = list.pages
    .map((page) => String(page.role_name || '') + ' / ' + String(page.title || ''))
    .filter((item) => item !== ' / ');
  return { pages };
}

function readSpec(roots) {
  const specPath = resolveConfigPath(roots.config['代码规范文件']);
  if (!specPath || !fs.existsSync(specPath) || !fs.statSync(specPath).isFile()) {
    return { error: '已打断：代码规范文件无法阅读。' };
  }
  const text = fs.readFileSync(specPath, 'utf8');
  if (!text.trim()) return { error: '已打断：代码规范文件是空的。' };
  return {
    path: portableConfigPath(specPath),
    chars: text.length,
    sha256: crypto.createHash('sha256').update(text).digest('hex'),
    text
  };
}

function applyFollowUp(file) {
  const text = fs.readFileSync(file, 'utf8');
  const rows = sheetRows(text);
  let answer = followUpOf(text);
  if (followUpShouldStayOpen(rows, answer)) answer = 'Y';
  const line = '是否还有其他追问：' + answer;
  const next = /是否还有其他追问\s*[：:]/.test(text)
    ? text.replace(/是否还有其他追问\s*[：:]\s*[^\n]*/, line)
    : text.replace(/^# 需求确认单\s*\n*/, '# 需求确认单\n\n' + line + '\n\n');
  if (next !== text) fs.writeFileSync(file, next);
  return answer;
}

async function runReply(id) {
  if (id !== 'review') {
    fail(id, '计划由 30 的确认回复修改。40 不改最终修改执行计划。');
    return false;
  }
  const roots = loadRoots();
  const sheet = sheetFile(roots);
  if (!fs.existsSync(sheet)) {
    fail(id, '请先清空重跑 30，写出需求确认单，再使用确认回复。');
    return false;
  }
  const followUp = applyFollowUp(sheet);
  try {
    const dialog = await openReviewDialog(roots, followUp, (waited) => {
      mark(id, 'running', '正在创建对话 · 已等 ' + waited + ' 秒');
    }, { mode: 'reply', stage: id });
    log(id, dialog.reason);
    if (dialog.cursor_id) log(id, 'Cursor 已记下这次对话 ' + dialog.cursor_id + '。');
    publishCopyPrompt(dialog, 'review');
    mark(id, 'waiting', dialog.reason || ('请在 Cursor 回车。确认回复第 ' + dialog.n + ' 次'), {
      mode: 'reply',
      attempt: dialog.n || 0
    });
    return true;
  } catch (error) {
    const reason = '无法唤起 Cursor 对话框。请联系作者 476231418 更新补丁。其他开发者处理不了，常见原因是系统不是 Windows，或 Cursor 版本不同。';
    log(id, reason + ' ' + (error instanceof Error ? error.message : String(error)));
    fail(id, reason);
    return false;
  }
}

async function runPlan() {
  const roots = loadRoots();
  const sheet = sheetFile(roots);
  const plan = planFile(roots);
  if (!fs.existsSync(sheet)) {
    fail('plan', '请完善 30：还没有需求确认单。');
    return false;
  }
  const listed = prototypePages(roots);
  if (listed.error) {
    fail('plan', '请完善 10：' + listed.error);
    return false;
  }
  const sheetText = fs.readFileSync(sheet, 'utf8');
  const planText = fs.existsSync(plan) ? fs.readFileSync(plan, 'utf8') : '';
  const problems = planProblems(sheetText, planText, listed.pages);
  if (problems.length) {
    const message = '请完善 30：' + problems.join('');
    fail('plan', message.length > 500 ? message.slice(0, 500) + '…' : message);
    return false;
  }
  mark('plan', 'done', '两份产物已通过校验');
  log('plan', '确认单和最终修改执行计划已通过校验。按计划可以改代码。本次不修改 Java 业务代码。');
  // 校验通过后尝试交 Cursor；唤不起草稿则面板弹复制话术
  try {
    const followUp = followUpOf(sheetText);
    mark('plan', 'running', '正在创建对话');
    const dialog = await openReviewDialog(roots, followUp, (waited) => {
      mark('plan', 'running', '正在创建对话 · 已等 ' + waited + ' 秒');
    }, { mode: 'clear', stage: 'plan' });
    if (dialog.reason) log('plan', dialog.reason);
    publishCopyPrompt(dialog, 'plan');
    mark('plan', 'done', dialog.need_manual_copy
      ? '计划已校验；请复制话术到 Cursor'
      : '两份产物已通过校验，对话已交出');
  } catch (error) {
    log('plan', '交 Cursor 未成功，校验结果仍有效：' + (error instanceof Error ? error.message : String(error)));
    mark('plan', 'done', '两份产物已通过校验');
  }
  return true;
}

function hasDownstreamProducts(roots) {
  return hasSheet(roots) || hasPlanFile(roots) || stageOf('plan').status === 'done';
}

function resetStage(id) {
  const stage = stageOf(id);
  if (!stage) return;
  stage.status = 'idle';
  stage.detail = '';
  stage.display = '待初次执行';
  stage.note = '';
  stage.mode = '';
  stage.attempt = 0;
  stage.started_at = '';
  stage.finished_at = '';
}

/** 清 30/40 成果与校验态；不清 10/20。给上游清空/清空重跑用。 */
function clearDownstreamProducts() {
  const roots = loadRoots();
  if (roots.workspace && fs.existsSync(roots.workspace)) {
    fs.rmSync(path.join(roots.workspace, DIRS.review), { recursive: true, force: true });
    fs.rmSync(path.join(roots.workspace, '40_需求执行计划_AI'), { recursive: true, force: true });
    for (const name of [FILES.execution, FILES.dialogIndex, '03对话稿.md', '30确认回复稿.md', '40对话稿.md']) {
      fs.rmSync(path.join(progressDir(roots.workspace), name), { force: true });
    }
  }
  resetStage('review');
  resetStage('plan');
  log('yinmo', '已清空 30/40 成果（上游清空或重跑，旧确认单与计划不能再当契约用）');
  saveProgress();
  publish();
}

/**
 * 单步清空：只删该步成果/状态，不重跑。
 * 10/20 若已有 30/40，需 clearDownstream 确认后再清下游。
 * 30 会连带清 40；40 只清校验态，不动确认单与计划文件。
 */
function clearStep(id, options = {}) {
  if (running) return { ok: false, error: '正在执行，不能清空。' };
  if (!stepOrder.includes(id)) return { ok: false, error: '步骤只能是 10、20、30、40。' };
  const roots = loadRoots();
  const clearDownstream = !!options.clearDownstream;
  if ((id === 'read' || id === 'code') && hasDownstreamProducts(roots) && !clearDownstream) {
    return {
      ok: false,
      needDownstreamConfirm: true,
      message: '清空 10/20 会使 30 的确认单、最终修改执行计划和 40 的校验结果失效。确认后会先清空 30/40，再清本步成果。旧文件不能再当编码契约用。'
    };
  }

  if ((id === 'read' || id === 'code') && (clearDownstream || hasDownstreamProducts(roots))) {
    clearDownstreamProducts();
  }

  if (id === 'read') {
    if (roots.workspace && fs.existsSync(roots.workspace)) {
      fs.rmSync(path.join(roots.workspace, DIRS.read), { recursive: true, force: true });
      fs.rmSync(path.join(roots.workspace, DIRS.read) + '.__new', { recursive: true, force: true });
      fs.rmSync(path.join(progressDir(roots.workspace), '读取完整度.md'), { force: true });
    }
    const pointers = [path.join(roots.runsRoot, '当前运行.json')];
    const javaDir = roots.config['java项目目录'];
    if (javaDir) pointers.push(path.join(javaDir, 'doc', 'ai', '原型读取', '当前运行.json'));
    for (const file of pointers) fs.rmSync(file, { force: true });
    resetStage('read');
    clearStageLogs(new Set(['read']));
    log('yinmo', '已清空 10：去掉当前运行指针与工作空间原型正文；历史 RD-* 保留。');
  } else if (id === 'code') {
    if (roots.workspace && fs.existsSync(roots.workspace)) {
      fs.rmSync(path.join(roots.workspace, DIRS.code), { recursive: true, force: true });
      fs.rmSync(path.join(roots.workspace, '20_代码现状索引_jQAssistant解析代码'), { recursive: true, force: true });
    }
    resetStage('code');
    clearStageLogs(new Set(['code']));
    log('yinmo', '已清空 20：已删除代码目录索引。');
  } else if (id === 'review') {
    clearDownstreamProducts();
    clearStageLogs(new Set(['review', 'plan']));
  } else if (id === 'plan') {
    if (roots.workspace && fs.existsSync(roots.workspace)) {
      fs.rmSync(path.join(progressDir(roots.workspace), '40对话稿.md'), { force: true });
    }
    resetStage('plan');
    clearStageLogs(new Set(['plan']));
    log('yinmo', '已清空 40：仅清校验态，不改确认单与计划文件。');
  }

  saveProgress();
  publish();
  return { ok: true, step: id };
}

function needsDownstreamClear(steps, strategies) {
  const upstream = steps.some((id) => (id === 'read' || id === 'code') && strategies[id] !== 'reply');
  if (!upstream) return false;
  return hasDownstreamProducts(loadRoots());
}

async function execute(steps, strategies, options) {
  if (running) return;
  running = true;
  cancelRequested = false;
    try {
    const selected = new Set(steps);
    const roots = loadRoots();
    if (options && options.clearDownstream) clearDownstreamProducts();
    clearStageLogs(selected);
    if (steps.length === 1 && strategies[steps[0]] === 'reply') {
      log('yinmo', '确认回复 ' + stepNo[steps[0]]);
      beginMode(steps[0], 'reply');
      mark(steps[0], 'running', '正在创建对话', { mode: 'reply' });
      await runReply(steps[0]);
      log('yinmo', cancelRequested ? '已停止' : '本次执行结束');
      return;
    }
    log('yinmo', '执行 ' + steps.map((id) => stepNo[id]).join('、'));
    for (const id of stepOrder) {
      if (!selected.has(id)) continue;
      beginMode(id, strategies[id] || 'clear');
      const waiting = (id === 'review' && (selected.has('read') || selected.has('code')))
        || (id === 'plan' && (selected.has('read') || selected.has('code') || selected.has('review')));
      mark(id, 'running', waiting ? '等待上一步' : '正在启动', { mode: stageOf(id).mode });
    }
    let readOk = !selected.has('read');
    let codeOk = !selected.has('code');
    const jobs = [];
    if (selected.has('read')) {
      const problem = readBlocker(roots);
      if (problem) {
        fail('read', problem);
        readOk = false;
      } else jobs.push(runRead().then((ok) => { readOk = ok; }));
    } else readOk = !!completedRead(roots);
    if (selected.has('code')) {
      const problem = codeBlocker(roots);
      if (problem) {
        fail('code', problem);
        codeOk = false;
      } else jobs.push(runCode().then((ok) => { codeOk = ok; }));
    } else codeOk = fs.existsSync(catalogPath(roots));
    await Promise.all(jobs);
    if (cancelRequested) {
      if (selected.has('review') && stageOf('review').status === 'idle') mark('review', 'cancelled', '已停止');
      if (selected.has('plan') && stageOf('plan').status === 'idle') mark('plan', 'cancelled', '已停止');
      log('yinmo', '已停止');
      return;
    }
    let reviewOk = !selected.has('review');
    if (!selected.has('review')) reviewOk = fs.existsSync(sheetFile(loadRoots()));
    else {
      const reasons = [];
      if (selected.has('read') && !readOk) reasons.push('读取原型这次没有完成');
      if (!selected.has('read') && !completedRead(loadRoots())) reasons.push('上一阶段「读取原型」还没就绪，没有完整的当前运行');
      if (selected.has('code') && !codeOk) reasons.push('理解代码这次没有完成');
      if (!selected.has('code') && !fs.existsSync(catalogPath(loadRoots()))) reasons.push('上一阶段「理解代码」还没就绪，没有代码目录.json');
      if (reasons.length) {
        fail('review', '已打断：' + reasons.join('；') + '。本次不清理复核结果。');
        reviewOk = false;
      } else reviewOk = await runReview(selected);
    }
    if (cancelRequested) {
      if (selected.has('plan') && stageOf('plan').status === 'idle') mark('plan', 'cancelled', '已停止');
      log('yinmo', '已停止');
      return;
    }
    if (selected.has('plan')) {
      mark('plan', 'running', '正在核对确认单');
      log('plan', '40 校验确认单和最终修改执行计划。通过之前不改代码。');
      if (selected.has('review') && !reviewOk) {
        const reason = stageOf('review').detail || '';
        fail('plan', reason.includes('476231418') ? reason : '请完善 30：这次复核没有完成，不能执行 40。');
      } else await runPlan();
    }
    log('yinmo', cancelRequested ? '已停止' : '本次执行结束');
  } catch (error) {
    log('yinmo', error instanceof Error ? error.message : String(error));
  } finally {
    running = false;
    publish();
  }
}

function slash(file) {
  return path.resolve(file).split(path.sep).join('/');
}

function samePath(left, right) {
  if (!String(left || '').trim() || !String(right || '').trim()) return false;
  return path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
}

function sameUrl(left, right) {
  return String(left || '').trim().replace(/\/$/, '') === String(right || '').trim().replace(/\/$/, '');
}

function hasJavaCode(dir) {
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name === 'target' || entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.name.endsWith('.java') && full.split(path.sep).join('/').includes('/src/main/')) return true;
    }
  }
  return false;
}

async function prototypeOpens(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'user-agent': 'Mozilla/5.0' }
    });
    await response.body?.cancel();
    return { ok: true, status: response.status };
  } catch (error) {
    const message = error && error.name === 'AbortError' ? '打开超时' : (error instanceof Error ? error.message : String(error));
    return { ok: false, message };
  } finally {
    clearTimeout(timer);
  }
}

async function prepare(body) {
  const steps = Array.isArray(body.steps) ? body.steps : [];
  const needRead = steps.includes('read');
  const needCode = steps.includes('code');
  const needReview = steps.includes('review');
  const javaInput = String(body.config && body.config.java项目目录 || '').trim();
  const protoInput = String(body.config && body.config.原型地址 || '').trim();
  const specInput = String(body.config && body.config.代码规范文件 || '').trim();
  const accessInput = String(body.config && body.config.访问码 || '').trim();
  const file = path.join(toolRoot, '配置.json');
  const saved = softJson(file, {});
  const errors = [];
  let javaDir = '';
  if (!javaInput) errors.push('Java 项目目录是空的');
  else {
    javaDir = path.resolve(javaInput);
    if (!fs.existsSync(javaDir)) errors.push('Java 项目目录不存在：' + javaInput);
    else if (!fs.statSync(javaDir).isDirectory()) errors.push('Java 项目目录不是文件夹：' + javaInput);
    else if (needCode && !hasJavaCode(javaDir)) {
      errors.push('Java 项目里没有模块 src/main 下的 Java 代码：' + javaInput);
    }
  }
  let prototype = protoInput.replace(/\/$/, '');
  if (needRead) {
    if (!protoInput) errors.push('原型地址是空的');
    else {
      let parsed;
      try {
        parsed = new URL(protoInput);
      } catch {
        parsed = null;
      }
      if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
        errors.push('原型地址需要以 http:// 或 https:// 开头');
      } else {
        const opened = await prototypeOpens(protoInput);
        if (!opened.ok) errors.push('原型打不开：' + opened.message);
        else prototype = parsed.href.replace(/\/$/, '');
      }
    }
  } else if (protoInput) {
    try {
      const parsed = new URL(protoInput);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        prototype = parsed.href.replace(/\/$/, '');
      }
    } catch {
      // 非 10 步骤：格式不对则沿用已保存地址
      prototype = String(saved['原型地址'] || '').replace(/\/$/, '');
    }
  } else {
    prototype = String(saved['原型地址'] || '').replace(/\/$/, '');
  }
  let specFile = '';
  if (needReview) {
    if (!specInput) errors.push('代码规范文件是空的');
    else {
      specFile = resolveConfigPath(specInput);
      if (!fs.existsSync(specFile)) errors.push('代码规范文件不存在：' + specInput);
      else if (!fs.statSync(specFile).isFile()) errors.push('代码规范文件不是文件：' + specInput);
    }
  } else if (specInput) {
    specFile = resolveConfigPath(specInput);
    if (!fs.existsSync(specFile) || !fs.statSync(specFile).isFile()) {
      specFile = String(saved['代码规范文件'] || '');
    }
  } else {
    specFile = String(saved['代码规范文件'] || '');
  }
  if (errors.length) {
    for (const item of errors) log('yinmo', item);
    return { ok: false, errors };
  }
  const access = accessInput || String(saved['访问码'] || '').trim();
  if (needRead && !access) {
    errors.push('访问密码是空的');
    for (const item of errors) log('yinmo', item);
    return { ok: false, errors };
  }
  if (!needRead && !prototype) prototype = String(saved['原型地址'] || '').replace(/\/$/, '');
  if (!needReview && !specFile) specFile = String(saved['代码规范文件'] || '');
  const changes = [];
  if (!samePath(saved['java项目目录'], javaDir)) {
    changes.push({ field: 'Java 项目', from: saved['java项目目录'] || '', to: slash(javaDir) });
  }
  if (prototype && !sameUrl(saved['原型地址'], prototype)) {
    changes.push({ field: '原型', from: saved['原型地址'] || '', to: prototype });
  }
  const specStored = specFile ? portableConfigPath(resolveConfigPath(specFile)) : '';
  if (specStored && !samePath(resolveConfigPath(saved['代码规范文件'] || ''), resolveConfigPath(specStored))) {
    changes.push({ field: '代码规范文件', from: saved['代码规范文件'] || '', to: specStored });
  }
  const previousAccess = String(saved['访问码'] || '').trim();
  if (accessInput && accessInput !== previousAccess) {
    changes.push({ field: '访问密码', from: previousAccess ? '已设置' : '空', to: '将更换' });
  }
  if (changes.length && !body.confirm) return { ok: false, needConfirm: true, changes };
  saved['java项目目录'] = slash(javaDir);
  if (prototype) saved['原型地址'] = prototype;
  if (specStored) saved['代码规范文件'] = specStored;
  if (access) saved['访问码'] = access;
  secret = String(saved['访问码'] || '');
  fs.writeFileSync(file, JSON.stringify(saved, null, 2) + '\n');
  try {
    ensureWorkspace(javaDir);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log('yinmo', message);
    return { ok: false, errors: [message] };
  }
  log('yinmo', '已写回配置.json');
  return { ok: true };
}

function publicConfig() {
  const { config, pointer } = loadRoots();
  return {
    java项目目录: config['java项目目录'] || '',
    原型地址: config['原型地址'] || '',
    代码规范文件: config['代码规范文件'] || '',
    访问码已设置: Boolean(String(config['访问码'] || '').trim()),
    工作空间: pointer.workspace_root || '',
    运行环境: runningInDocker() ? 'docker' : (process.platform === 'win32' ? 'windows' : process.platform),
    可选目录浏览: process.platform === 'win32' && !runningInDocker()
  };
}

/** 工作空间名：来自 Java 项目文件夹，去掉非法字符，最长 32 */
function safeWorkspaceName(javaDir) {
  const raw = path.basename(String(javaDir || '').replace(/[\\/]+$/, '')) || 'workspace';
  let safe = raw.replace(/[<>:"/\\|?*]/g, '').replace(/[\s._-]+/g, '_').replace(/^_+|_+$/g, '');
  if (!safe) safe = 'workspace';
  if (safe.length > 32) safe = safe.slice(0, 32).replace(/_+$/g, '');
  return safe || 'workspace';
}

function localStamp(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return {
    day: '' + y + m + d,
    iso: y + '-' + m + '-' + d + 'T' + hh + ':' + mm + ':' + ss + '+08:00'
  };
}

function nextWorkspaceId(name) {
  const parent = path.join(toolRoot, '项目工作空间');
  fs.mkdirSync(parent, { recursive: true });
  const { day } = localStamp();
  const prefix = 'WS-' + name + '_' + day;
  const re = new RegExp('^' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '_(\\d{3})$');
  let max = 0;
  for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const matched = entry.name.match(re);
    if (matched) max = Math.max(max, Number(matched[1]));
  }
  const pointerFile = path.join(toolRoot, '当前工作空间.json');
  if (fs.existsSync(pointerFile)) {
    try {
      const current = readJson(pointerFile);
      const matched = String(current.workspace_id || '').match(re);
      if (matched) max = Math.max(max, Number(matched[1]));
    } catch {
      // ignore broken pointer
    }
  }
  const seq = max + 1;
  if (seq > 999) throw new Error('当日工作空间序号已用尽：' + prefix);
  return prefix + '_' + String(seq).padStart(3, '0');
}

/**
 * 指针缺失或目录不存在时，自动新建 WS 并写回当前工作空间.json。
 * 初次执行 10/20 不需要人类手工建目录。
 */
function ensureWorkspace(javaDir) {
  const pointerFile = path.join(toolRoot, '当前工作空间.json');
  let pointer = softJson(pointerFile, {});
  const relative = String(pointer.workspace_root || '').trim();
  const absolute = relative ? path.join(toolRoot, relative) : '';
  if (relative && fs.existsSync(absolute) && fs.statSync(absolute).isDirectory()) {
    if (pointer.workspace_status !== 'active') {
      pointer.workspace_status = 'active';
      pointer.updated_at = localStamp().iso;
      fs.writeFileSync(pointerFile, JSON.stringify(pointer, null, 2) + '\n');
    }
    return pointer;
  }
  const name = safeWorkspaceName(javaDir);
  const workspaceId = nextWorkspaceId(name);
  const workspaceRoot = path.join('项目工作空间', workspaceId);
  const abs = path.join(toolRoot, workspaceRoot);
  fs.mkdirSync(progressDir(abs), { recursive: true });
  const tip = [
    '# ' + workspaceId,
    '',
    'Yinmo 工作空间。双击根目录「打开Yinmo.bat」打开面板。',
    '阶段成果在本目录的 10 / 20 / 30 下；进度在 00_工作进度_人类只读。',
    ''
  ].join('\n');
  fs.writeFileSync(path.join(abs, '先看这里.md'), tip);
  const now = localStamp().iso;
  pointer = {
    schema_version: 1,
    ai_engineering_root: '',
    engine_core_root: 'app',
    workspace_id: workspaceId,
    workspace_name: name,
    workspace_root: workspaceRoot.split(path.sep).join('/'),
    workspace_status: 'active',
    current_coding_pointer: (workspaceRoot + '/' + DIRS.progress + '/当前编码指针.json').split(path.sep).join('/'),
    updated_at: now
  };
  fs.writeFileSync(pointerFile, JSON.stringify(pointer, null, 2) + '\n');
  log('yinmo', '已自动创建工作空间 ' + workspaceId);
  return pointer;
}

function clearProducts() {
  if (running) return { ok: false, error: '正在执行，不能清空。' };
  const roots = loadRoots();
  if (!roots.workspace || !fs.existsSync(roots.workspace)) {
    return { ok: false, error: '还没有工作空间，无需清空。先点任一「初次执行」即可自动创建。' };
  }
  for (const name of PRODUCT_DIRS) {
    fs.rmSync(path.join(roots.workspace, name), { recursive: true, force: true });
  }
  // 兼容旧 demo：曾误用的 jQAssistant 目录名与已废弃的 40 计划目录
  for (const legacy of ['20_代码现状索引_jQAssistant解析代码', '40_需求执行计划_AI']) {
    fs.rmSync(path.join(roots.workspace, legacy), { recursive: true, force: true });
  }
  for (const name of ['读取完整度.md', FILES.execution, FILES.dialogIndex, '03对话稿.md', '30确认回复稿.md', '40对话稿.md']) {
    fs.rmSync(path.join(progressDir(roots.workspace), name), { force: true });
  }
  const pointers = [path.join(roots.runsRoot, '当前运行.json')];
  const javaDir = roots.config['java项目目录'];
  if (javaDir) pointers.push(path.join(javaDir, 'doc', 'ai', '原型读取', '当前运行.json'));
  for (const file of pointers) fs.rmSync(file, { force: true });
  for (const stage of stages) resetStage(stage.id);
  logs.length = 0;
  saveProgress();
  publish();
  return { ok: true };
}

function saveTarget(target, text) {
  if (!insideRoot(target) || typeof text !== 'string') return { ok: false, error: '不能保存这个文件。' };
  const resolved = path.resolve(target);
  const hit = outputs().find((item) => item.single && item.id !== 'code' && path.resolve(item.path).toLowerCase() === resolved.toLowerCase());
  if (!hit) return { ok: false, error: '只能保存确认单或执行计划。' };
  if (hit.role === 'sheet' && !/是否还有其他追问\s*[：:]\s*[YN]/i.test(text)) {
    return { ok: false, error: '确认单缺少「是否还有其他追问」，没有写入。' };
  }
  if (hit.role === 'sheet') {
    const bare = sheetRows(text).filter((row) => statusNeedsReply(row.status) && !row.reply);
    if (bare.length) return { ok: false, error: '暂不确认跳过或重新描述疑问必须填写最终答复：' + bare.map((row) => row.id).join('、') };
  }
  if (hit.role === 'plan' && (!text.includes('动作') || !text.includes('代码位置'))) {
    return { ok: false, error: '最终修改执行计划缺少动作或代码位置列，没有写入。' };
  }
  if (!text.includes('| 需求编号 |')) return { ok: false, error: '表格结构不完整，没有写入。' };
  fs.writeFileSync(resolved, text.endsWith('\n') ? text : text + '\n');
  return { ok: true, label: hit.label };
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve({});
      }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(pageFile));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/preview') {
    const view = previewTarget(url.searchParams.get('path'));
    res.writeHead(view ? 200 : 400, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(view || { ok: false, error: '只能预览单个成果文件。' }));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/save') {
    const body = await readBody(req);
    const saved = saveTarget(body.path, body.text);
    if (saved.ok) {
      log('yinmo', '已保存 ' + saved.label);
      publish();
      saveProgress();
    }
    res.writeHead(saved.ok ? 200 : 400, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(saved));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/state') {
    refreshDisplays();
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      running,
      stages,
      freshness: freshness(),
      outputs: outputs(),
      progress: currentStep(false),
      config: publicConfig(),
      logs: logs.slice(-400),
      needsReply: sheetNeedsReply()
    }));
    return;
  }
  if (req.method === 'GET' && url.pathname === '/api/events') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive'
    });
    clients.add(res);
    refreshDisplays();
    res.write(`data: ${JSON.stringify({ type: 'state', running, stages, freshness: freshness(), progress: currentStep(false), needsReply: sheetNeedsReply(), outputs: outputs() })}\n\n`);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/run') {
    const body = await readBody(req);
    if (running) {
      res.writeHead(409, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, errors: ['已有执行在进行'] }));
      return;
    }
    const selected = parseRun(body);
    if (!selected.ok) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, errors: [selected.error] }));
      return;
    }
    if (needsDownstreamClear(selected.steps, selected.strategies) && !body.clearDownstream) {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({
        ok: false,
        needDownstreamConfirm: true,
        message: '清空重跑 10/20 会使 30 的确认单、最终修改执行计划和 40 的校验结果失效。确认后会先清空 30/40，再执行本步。旧文件不能再当编码契约用。'
      }));
      return;
    }
    const prepared = await prepare(body);
    if (!prepared.ok) {
      res.writeHead(prepared.needConfirm ? 200 : 400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(prepared));
      return;
    }
    execute(selected.steps, selected.strategies, { clearDownstream: !!body.clearDownstream });
    res.writeHead(202, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, steps: selected.steps, strategies: selected.strategies }));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/clear') {
    const body = await readBody(req);
    const step = String(body.step || '').trim();
    if (step) {
      const cleared = clearStep(step, { clearDownstream: !!body.clearDownstream });
      const code = cleared.ok ? 200 : (cleared.needDownstreamConfirm ? 200 : 409);
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(cleared));
      return;
    }
    const cleared = clearProducts();
    res.writeHead(cleared.ok ? 200 : 409, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(cleared));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/open') {
    const body = await readBody(req);
    const opened = openResult(body.path);
    res.writeHead(opened.ok ? 200 : 400, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(opened));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/pick-path') {
    const body = await readBody(req);
    const picked = await pickPath(body.kind || 'directory', body.start || '');
    res.writeHead(picked.ok || picked.cancelled ? 200 : 400, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(picked));
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/shutdown') {
    cancelRequested = true;
    killAll();
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true }));
    setTimeout(() => {
      server.close();
      process.exit(0);
    }, 200);
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/stop') {
    cancelRequested = true;
    killAll();
    log('yinmo', '收到停止');
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  res.writeHead(404);
  res.end();
});

restoreProgress();
saveProgress();

server.listen(port, host, () => {
  console.log('Yinmo http://' + (host === '0.0.0.0' ? '127.0.0.1' : host) + ':' + port + ' (bind ' + host + ')');
});
