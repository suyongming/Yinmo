/**
 * Yinmo 30：把提示词写好，并让 Cursor 打开一条未发送的草稿；人在草稿里回车。
 * Cursor 不能按对话编号把提示送进旧对话框，所以确认回复只能新开一条，并在提示词里写明上一次编号。
 * 不改 Java。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { sheetRows as parseSheet } from './confirm-status.mjs';
import { catalogFile, sheetFile, planFile, readableDir, progressDir, FILES, DIRS } from './paths.mjs';

const sidebarFile = path.join(process.env.APPDATA || '', 'Cursor', 'molten', 'sidebar-state.json');
const promptDir = path.join(process.env.APPDATA || '', 'Cursor', 'molten', 'interrupted-prompts');
export const authorPatch = '请联系作者 476231418 更新补丁。其他开发者处理不了，常见原因是系统不是 Windows，或 Cursor 版本不同。';

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function rowsOf(file) {
  if (!fs.existsSync(file)) return [];
  return parseSheet(fs.readFileSync(file, 'utf8'));
}

function markerFor(stage, workspaceId, attempt, mode) {
  const label = stage === 'plan' ? '40编码' : '30复核';
  const kind = mode === 'reply' ? '确认回复' : '清空重跑';
  return '【' + label + ' ' + workspaceId + ' ' + kind + ' 第' + attempt + '次】';
}

function listDrafts() {
  const state = readJson(sidebarFile, {});
  const drafts = state.drafts && typeof state.drafts === 'object' ? state.drafts : {};
  return Object.entries(drafts).map(([id, draft]) => ({
    id,
    title: String(draft && draft.title || ''),
    workspace: String(draft && draft.workspace || ''),
    kind: 'draft'
  }));
}

function fileHasMarker(file, marker) {
  let raw = '';
  try {
    raw = fs.readFileSync(file).toString('utf8');
  } catch {
    return false;
  }
  if (raw.includes(marker)) return true;
  const compact = raw.replace(/\s/g, '');
  if (!/^[A-Za-z0-9+/=]+$/.test(compact)) return false;
  try {
    return Buffer.from(compact, 'base64').toString('utf8').includes(marker);
  } catch {
    return false;
  }
}

export function listMarkedAgents(prefix) {
  const dir = path.join(process.env.APPDATA || '', 'Cursor', 'molten', 'interrupted-prompts');
  if (!prefix || !fs.existsSync(dir)) return [];
  const found = [];
  for (const name of fs.readdirSync(dir)) {
    if (!fileHasMarker(path.join(dir, name), prefix)) continue;
    found.push({ id: name.split('+')[0], title: prefix, workspace: '', kind: 'agent' });
  }
  return found;
}

function sameWorkspace(draftPath, projectDir) {
  if (!draftPath || !projectDir) return false;
  return path.resolve(draftPath).toLowerCase() === path.resolve(projectDir).toLowerCase();
}

function pageListPath(roots) {
  const current = readJson(path.join(roots.runsRoot || '', '当前运行.json'), {});
  if (!current.run_id) return '';
  return path.join(roots.runsRoot, current.run_id, '01_原型原文', '页面清单.json');
}

/** 对话稿里给人看的路径：优先相对工作空间，避免 Docker 容器绝对路径在宿主机 Cursor 里无效 */
function briefPath(roots, absolute) {
  const abs = String(absolute || '').split(path.sep).join('/');
  const ws = String(roots.workspace || '').split(path.sep).join('/').replace(/\/$/, '');
  if (ws && abs.toLowerCase().startsWith(ws.toLowerCase() + '/')) {
    const rel = abs.slice(ws.length + 1);
    const id = roots.pointer && roots.pointer.workspace_id ? roots.pointer.workspace_id : '';
    return id ? ('项目工作空间/' + id + '/' + rel) : rel;
  }
  return abs;
}

function buildBrief(roots, rows, followUp, attempt, previous, options) {
  const mode = options.mode === 'reply' ? 'reply' : 'clear';
  const stage = options.stage === 'plan' ? 'plan' : 'review';
  const sheet = briefPath(roots, sheetFile(roots.workspace));
  const plan = briefPath(roots, planFile(roots.workspace));
  const spec = roots.config['代码规范文件'] || '';
  const catalog = briefPath(roots, catalogFile(roots.workspace));
  const readable = briefPath(roots, readableDir(roots.workspace));
  const pagesAbs = pageListPath(roots);
  const pages = (() => {
    if (!pagesAbs) return '';
    const norm = pagesAbs.split(path.sep).join('/');
    const hit = norm.split('/运行/');
    return hit.length > 1 ? ('运行/' + hit.slice(1).join('/运行/')) : briefPath(roots, pagesAbs);
  })();
  const openLines = rows.map((row) => '- ' + row.id + ' ' + row.summary + '。确认状态：' + row.status
    + '。最终答复：' + (row.reply || '空') + '。待确认问题：' + (row.question || '空'));
  const previousLines = previous.length
    ? previous.map((item) => '- ' + item.id + ' ' + String(item.title || '').split('\n')[0])
    : ['- 没有检索到这个工作空间里可续上的旧草稿。'];
  if (options.priorId) previousLines.unshift('- 索引里记下的上一次编号：' + options.priorId + '。Cursor 不能按这个编号把提示送进旧对话框。');
  const shared = [
    '确认状态只有四个值，空和旧的 N 都视为否：',
    '- 确认：接受这一行现有的代码现状和原型预期。最终答复可以空。不要改写这一行。',
    '- 暂不确认跳过：最终答复必须有字，那是将来的 TODO。不要改这一行的代码。',
    '- 否：还没有人确认。默认就是否。',
    '- 根据最终答复重新描述疑问：最终答复必须有字。只重写这一行的待确认问题，写完把确认状态改回否。',
    '- 确认和已经写了最终答复的跳过，不能把「是否还有其他追问」改回 Y。',
    '- 不要代填确认状态。不改 Java。这一轮写完就停止，不要在对话里等回复。'
  ];
  const reviewRules = mode === 'reply'
    ? [
      '- 这是确认回复，不是清空重跑。不要重读原型，不要重拆确认单。',
      '- 最终修改执行计划必须已经存在：' + plan + '。文件不存在就停止，不要新建，请人类先清空重跑 30。',
      '- 只改被确认状态点名的计划行：动作、代码位置、改什么、不改什么、验收。不能删掉没被点名的行。',
      '- 确认的行：确认单和计划都不要改写。',
      '- 重新描述疑问的行：只重写该行待确认问题，确认状态改回否，计划动作保持待确认。',
      '- 暂不确认跳过：保留最终答复。计划动作为 TODO，不改什么抄最终答复，代码位置留空。',
      '- 还有否或重新描述疑问时，是否还有其他追问保持 Y。',
      '- 没有否、没有重新描述疑问时，才把是否还有其他追问写成 N，并给确认的行补全代码位置和验收。',
      '- 写完后汇报：是否还有其他追问，以及改了哪些需求编号。然后结束。'
    ]
    : [
      '- 这是清空重跑，负责新建两份成果。按页面清单的每一页和代码目录重拆确认单，不要从旧表接着改。',
      '- 确认单加上页面列。页面用「角色 / 标题」，多页用顿号。代码里有、原型没有的，页面写无。',
      '- 已经填过的最终答复和确认状态按需求编号保留，不要清空。',
      '- 新建目录和文件：' + plan,
      '- 计划的列是：需求编号、页面、确认状态、动作、代码位置、改什么、不改什么、验收。',
      '- 动作只有：新增、修改、不改、待确认、TODO。',
      '- 否和重新描述疑问也要进入计划，动作写待确认。',
      '- 确认的行动作是新增、修改或不改。新增和修改必须有代码位置。',
      '- 暂不确认跳过的动作是 TODO，不改什么抄最终答复，代码位置留空。',
      '- 页面清单里的每一页都要出现在确认单和计划里：' + (pages || '页面清单还没有。'),
      '- 还有否或重新描述疑问时，是否还有其他追问保持 Y。',
      '- 写完后汇报：是否还有其他追问、确认单行数、还有哪些页面没覆盖。然后结束。'
    ];
  const planRules = [
    '- 40 不改最终修改执行计划，也不改确认单，不改 Java。',
    '- 计划由 30 初次执行新建，由 30 的确认回复修改。',
    '- 写完后只汇报：40 不负责改计划。然后结束。'
  ];
  return [
    stage === 'plan' ? '# 40 确认回复' : '# 30 复核对话稿',
    '',
    markerFor(stage, roots.pointer.workspace_id, attempt, mode),
    '',
    stage === 'plan'
      ? '你不修改最终修改执行计划。代码是现状，原型只是预期。'
      : '你是这一次的 30 需求复核。先通读代码规范，再读需求确认单。代码是现状，原型只是预期。',
    '',
    '代码规范：' + spec,
    '需求确认单：' + sheet,
    '最终修改执行计划：' + plan,
    '代码目录：' + catalog,
    '原型原文：' + readable,
    '',
    '当前是否还有其他追问：' + (followUp || '空'),
    '',
    '确认单各行：',
    ...(openLines.length ? openLines : ['- 确认单里没有表。']),
    '',
    '上一次对话框：',
    ...previousLines,
    '',
    ...shared,
    ...(stage === 'plan' ? planRules : reviewRules),
    ''
  ].join('\n');
}

function openDeeplink(url) {
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', [
      '-NoProfile',
      '-Command',
      'Start-Process -FilePath $env:CURSOR_DEEPLINK'
    ], {
      env: { ...process.env, CURSOR_DEEPLINK: url },
      windowsHide: true,
      stdio: 'ignore'
    });
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
  });
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function knownCursorIds() {
  const ids = new Set(listDrafts().map((item) => item.id));
  if (!fs.existsSync(promptDir)) return ids;
  for (const name of fs.readdirSync(promptDir)) ids.add(name.split('+')[0]);
  return ids;
}

export function previousDialogAccurate(attempts, stage) {
  const wanted = stage === 'plan' ? 'plan' : 'review';
  const sameStage = (attempts || []).filter((item) => item && (item.stage || 'review') === wanted);
  const last = [...sameStage].reverse().find((item) => item.cursor_id);
  if (!last) return { needed: sameStage.length > 0, accurate: false, id: '' };
  return { needed: true, accurate: knownCursorIds().has(last.cursor_id), id: last.cursor_id };
}

export async function openReviewDialog(roots, followUp, onProgress, options) {
  const mode = options && options.mode === 'reply' ? 'reply' : 'clear';
  const stage = options && options.stage === 'plan' ? 'plan' : 'review';
  const workspaceId = roots.pointer.workspace_id || 'unknown';
  const projectDir = roots.config['java项目目录'] || '';
  const sheet = sheetFile(roots.workspace);
  const rows = rowsOf(sheet);
  const indexFile = path.join(progressDir(roots.workspace), FILES.dialogIndex);
  const briefName = stage === 'plan' ? '40对话稿.md' : (mode === 'reply' ? '30确认回复稿.md' : '03对话稿.md');
  const briefFile = path.join(progressDir(roots.workspace), briefName);
  const index = readJson(indexFile, { schema_version: 1, stage: '03', attempts: [] });
  const stageAttempts = (index.attempts || []).filter((item) => ((item && item.stage) || 'review') === stage);
  const attempt = stageAttempts.length + 1;
  const marker = markerFor(stage, workspaceId, attempt, mode);
  const beforeDrafts = new Set(listDrafts().map((item) => item.id));
  const prefixes = stage === 'plan'
    ? ['【40编码 ' + workspaceId]
    : ['【30复核 ' + workspaceId, '【03复核 ' + workspaceId];
  const beforeAgents = new Set(prefixes.flatMap((prefix) => listMarkedAgents(prefix).map((item) => item.id)));
  const previous = prefixes.flatMap((prefix) => [
    ...listDrafts().filter((item) => sameWorkspace(item.workspace, projectDir) && item.title.startsWith(prefix)),
    ...listMarkedAgents(prefix)
  ]);
  const prior = previousDialogAccurate(index.attempts || [], stage);
  const recordBase = {
    n: attempt,
    at: new Date().toISOString(),
    stage,
    mode,
    marker,
    brief: DIRS.progress + '/' + briefName,
    previous_ids: previous.map((item) => item.id),
    resumed: false,
    opened: false,
    blocked: true,
    reason: '',
    cursor_id: '',
    cursor_kind: ''
  };
  fs.mkdirSync(progressDir(roots.workspace), { recursive: true });
  // 无论能否唤起 Cursor，先写出对话稿
  fs.writeFileSync(briefFile, buildBrief(roots, rows, followUp, attempt, previous, { mode, stage, priorId: prior.id }));
  const briefShown = briefPath(roots, briefFile);
  const prompt = marker + ' 请阅读并执行 ' + briefShown
    + ' 。路径相对 Yinmo 数据根下的项目工作空间（Docker 用户在宿主机 YINMO_DATA_DIR 里打开）。不要改 Java。这一轮写完就结束，不要在对话里等回复。';
  const url = 'cursor://anysphere.cursor-deeplink/prompt?text='
    + encodeURIComponent(prompt)
    + '&mode=agent&workspace='
    + encodeURIComponent(path.basename(projectDir));
  fs.writeFileSync(path.join(progressDir(roots.workspace), '待打开Cursor.url.txt'), url + '\n');

  let opened = false;
  let created = null;
  if (process.platform === 'win32') {
    opened = await openDeeplink(url);
    const waits = opened ? 12 : 0;
    for (let waited = 1; waited <= waits; waited += 1) {
      await wait(1000);
      if (typeof onProgress === 'function') onProgress(waited);
      const createdDraft = listDrafts().find((item) => !beforeDrafts.has(item.id) && item.title.includes(marker));
      const createdAgent = listMarkedAgents(marker).find((item) => !beforeAgents.has(item.id));
      created = createdAgent || createdDraft;
      if (created) break;
    }
  }

  const found = Boolean(created);
  // 没打开 → 必须复制；已打开但未检测到草稿 → 也给复制兜底（提示词可能已在输入框）
  const needManualCopy = !opened || !found;
  const handoffOk = mode === 'reply'
    ? 'Cursor 不能按编号把提示送进旧对话框，所以新开了确认回复第 ' + attempt + ' 次。'
      + (prior.id ? '上一次编号：' + prior.id + '。' : '没有记下上一次编号。')
      + '提示词已引用成果文件。请到侧边栏回车。'
    : '对话已交给 Cursor。请到侧边栏找第 ' + attempt + ' 次；若提示词还停在输入框，回车即可。';
  const handoffCopy = '无法自动打开 Cursor 对话草稿。已写出 ' + briefShown
    + '。请复制下面话术，到 Cursor 粘贴后回车；写完成果后回面板刷新即可。'
    + (process.platform !== 'win32' ? '（当前非 Windows 或在容器内，不能自动唤起。）' : '');

  const record = {
    ...recordBase,
    opened,
    blocked: false,
    need_manual_copy: needManualCopy,
    prompt,
    brief: briefShown,
    reason: needManualCopy ? handoffCopy : handoffOk,
    cursor_id: found ? created.id : '',
    cursor_kind: found ? created.kind : ''
  };
  index.attempts = [...(index.attempts || []), record];
  fs.writeFileSync(indexFile, JSON.stringify(index, null, 2));
  return record;
}
