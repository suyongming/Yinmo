/**
 * Yinmo 10：用 Playwright 读取 HTML 原型里「只看二期页面」勾选后仍显示的页面。
 * 打开页面、切换演示账号、点评审情景，保存画面正文。访问码只读自配置.json，不写进运行记录或 Java 仓库。
 *
 * node read-prototype.mjs
 * 部分运行（不更新当前运行指针）：
 *   --role distributor --page m-home --max-pages 1 --max-actors 1 --max-scenarios 1
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const toolRoot = path.resolve(here, '../..');
const args = process.argv.slice(2);

function readConfig() {
  const configPath = path.join(toolRoot, '配置.json');
  if (!fs.existsSync(configPath)) {
    throw new Error('缺少配置文件：' + configPath);
  }
  let config;
  try {
    config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    throw new Error('配置.json 无法解析：' + error.message);
  }
  const javaProject = config['java项目目录'];
  if (!javaProject || !fs.existsSync(javaProject)) {
    throw new Error('配置.json 的 java项目目录不存在：' + (javaProject || ''));
  }
  const resolved = path.resolve(javaProject);
  return {
    javaProject: resolved,
    prototype: String(config['原型地址'] || '').replace(/\/$/, ''),
    accessCode: String(config['访问码'] || '').trim(),
    projectName: path.basename(resolved)
  };
}

const ROLE_NAME = {
  distributor: '分销商',
  dealer: '一级经销商',
  sales: '销售',
  admin: '管理后台'
};

function arg(name, fallback = '') {
  const index = args.indexOf(name);
  if (index >= 0 && args[index + 1] && !args[index + 1].startsWith('--')) return args[index + 1];
  return fallback;
}

function numberArg(name) {
  const value = arg(name);
  if (!value) return 0;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(name + ' 需要正整数');
  }
  return parsed;
}

let projectConfig;
try {
  projectConfig = readConfig();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const base = arg('--base', projectConfig.prototype).replace(/\/$/, '');
const code = arg('--code', process.env.PROTO_ACCESS_CODE || projectConfig.accessCode);
const roleFilter = arg('--role');
const pageFilter = arg('--page');
const maxPages = numberArg('--max-pages');
const maxActors = numberArg('--max-actors');
const maxScenarios = numberArg('--max-scenarios');
const workers = numberArg('--workers') || 10;
const scope = roleFilter || pageFilter || maxPages || maxActors || maxScenarios ? 'partial' : 'full';

function nowText() {
  const date = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const hours = pad(Math.floor(Math.abs(offset) / 60));
  const minutes = pad(Math.abs(offset) % 60);
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
    + sign + hours + ':' + minutes;
}

function todayKey() {
  const date = new Date();
  const pad = (value) => String(value).padStart(2, '0');
  return date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate());
}

function safeName(value) {
  const name = String(value ?? '').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '');
  return name || '未命名';
}

function slash(file) {
  return path.resolve(file).split(path.sep).join('/');
}

function runRelative(file) {
  return path.relative(runDir, file).split(path.sep).join('/');
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function safeMessage(error) {
  return String(error && error.stack ? error.message : error).replaceAll(code, '****');
}

function nextRunId(runsRoot) {
  const day = todayKey();
  const prefix = 'RD-' + day + '_';
  let max = 0;
  if (fs.existsSync(runsRoot)) {
    for (const name of fs.readdirSync(runsRoot)) {
      if (!name.startsWith(prefix)) continue;
      const seq = Number(name.slice(prefix.length));
      if (Number.isInteger(seq) && seq > max) max = seq;
    }
  }
  return prefix + String(max + 1).padStart(3, '0');
}

function cssAttr(kind, id) {
  return '#nav button[' + kind + '="' + String(id).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"]';
}

async function login(context) {
  const response = await context.request.post(base + '/_publisher/access', {
    form: { code, returnTo: '/' },
    maxRedirects: 0
  });
  const headers = response.headersArray().filter((item) => item.name.toLowerCase() === 'set-cookie');
  if (response.status() >= 400 || headers.length === 0) {
    throw new Error('原型登录失败，HTTP ' + response.status());
  }
  const cookies = headers.map((item) => {
    const pair = item.value.split(';')[0];
    const splitAt = pair.indexOf('=');
    return {
      name: pair.slice(0, splitAt).trim(),
      value: pair.slice(splitAt + 1).trim(),
      url: base + '/'
    };
  });
  await context.addCookies(cookies);
  return cookies;
}

async function phoneVisible(page) {
  return page.frameLocator('#page').locator('body').innerText().catch(() => '');
}

async function summaryText(page) {
  return page.locator('#summary').innerText().then((text) => (text || '').trim()).catch(() => '');
}

async function settle(page, previous) {
  const start = Date.now();
  let phone = previous.phone;
  let summary = previous.summary;
  while (Date.now() - start < 5000) {
    phone = (await phoneVisible(page)).trim();
    summary = await summaryText(page);
    if ((phone && phone !== previous.phone) || (summary && summary !== previous.summary)) break;
    await page.waitForTimeout(200);
  }
  await page.waitForTimeout(120);
  phone = (await phoneVisible(page)).trim();
  summary = await summaryText(page);
  return { phone, summary };
}

async function phoneAria() {
  return '';
}

async function openDetails(page) {
  await page.evaluate(() => {
    document.querySelectorAll('#nav details').forEach((node) => {
      node.open = true;
    });
  });
}

async function collectPages(page) {
  await openDetails(page);
  const found = await page.locator('#nav button[data-route], #nav button[data-first], #nav button[data-ai]').evaluateAll((nodes) =>
    nodes.map((node) => {
      const kind = node.dataset.route ? 'data-route' : node.dataset.first ? 'data-first' : 'data-ai';
      const id = node.dataset.route || node.dataset.first || node.dataset.ai;
      const title = node.querySelector('span')?.textContent?.trim() || node.textContent.trim();
      return { kind, id, title };
    })
  );
  const seen = new Set();
  return found.filter((item) => {
    if (!item.id || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

async function listActors(page) {
  const select = page.locator('#actor');
  if (await select.count() === 0) return [];
  return select.locator('option').evaluateAll((nodes) =>
    nodes
      .filter((node) => !node.hidden && !node.disabled)
      .map((node) => ({ id: node.value, name: (node.textContent || '').trim() }))
      .filter((item) => item.id)
  );
}

async function listScenarios(page) {
  return page.locator('#side-settings button[data-review]').evaluateAll((nodes) =>
    nodes
      .map((node) => ({ id: node.dataset.review, name: (node.textContent || '').trim() }))
      .filter((item) => item.id && item.id !== 'reset')
  );
}

async function applyActor(page, actorId) {
  if (!actorId) return;
  await page.locator('#actor').evaluate((element, id) => {
    element.value = id;
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }, actorId);
}

async function resetSamples(page) {
  const reset = page.locator('#side-settings button[data-review="reset"]');
  if (await reset.count() === 0) return false;
  await reset.click();
  const confirm = page.locator('#reset-confirm');
  await confirm.waitFor({ state: 'visible', timeout: 5000 });
  await confirm.click();
  await page.locator('#coverage.show').waitFor({ state: 'hidden', timeout: 5000 }).catch(() => {});
  return true;
}

async function openSettings(page) {
  const button = page.locator('#notes-button');
  if (!(await button.isVisible().catch(() => false))) return false;
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
  return true;
}

function stateMarkdown(meta, visible, aria) {
  const lines = [
    '# ' + meta.pageTitle,
    '',
    '- 入口：' + meta.roleName,
    '- 页面编号：' + meta.pageId,
    '- 演示账号：' + (meta.actorName || '当前账号'),
    '- 情景：' + meta.actionName,
    '- 业务日期：' + (meta.businessDate || ''),
    '- 实际页面：' + (meta.actualTitle || meta.pageTitle),
    ''
  ];
  if (meta.onPage === false) {
    lines.push('原型没有把这个账号留在「' + meta.pageTitle + '」。下面是离开后的画面。', '');
  }
  if (meta.summary) lines.push('## 演示摘要', '', meta.summary, '');
  lines.push('## 画面正文', '', visible || '画面正文为空', '');
  if (aria) lines.push('## 无障碍树', '', '```yaml', aria, '```', '');
  return lines.join('\n');
}

if (!/^\d{4}$/.test(code)) {
  console.error('需要四位访问码：写在配置.json 的「访问码」');
  process.exit(1);
}

const runsRoot = path.join(toolRoot, '运行', projectConfig.projectName);
const runId = nextRunId(runsRoot);
const runDir = path.join(runsRoot, runId);
const pages = [];
const states = [];
const errors = [];
const record = {
  schema_version: 1,
  run_id: runId,
  status: 'running',
  scope,
  source: base,
  java项目目录: slash(projectConfig.javaProject),
  filter: '只看二期页面',
  tool: 'playwright',
  workers,
  started_at: nowText(),
  finished_at: '',
  page_count: 0,
  state_count: 0,
  errors
};

function saveRecord() {
  record.page_count = pages.length;
  record.state_count = states.length;
  record.errors = errors;
  writeJson(path.join(runDir, '00_运行记录.json'), record);
  writeJson(path.join(runDir, '01_原型原文', '页面清单.json'), {
    schema_version: 1,
    run_id: runId,
    filter: '只看二期页面',
    pages
  });
  writeJson(path.join(runDir, '01_原型原文', '状态索引.json'), {
    schema_version: 1,
    run_id: runId,
    states
  });
}

function addError(meta, error) {
  errors.push({
    role: meta.role || '',
    page_id: meta.pageId || '',
    actor_id: meta.actorId || '',
    action: meta.action || '',
    message: safeMessage(error)
  });
  console.error(safeMessage(error));
}

async function capture(page, meta, settled, previousPhone) {
  const aria = await phoneAria(page);
  const visible = settled.phone;
  const changed = Boolean(visible && visible !== previousPhone);
  const file = path.join(
    runDir, '01_原型原文', '页面',
    safeName(meta.roleName), safeName(meta.pageId), '情景',
    safeName(meta.actorId || '当前账号'), safeName(meta.action) + '.md'
  );
  const businessDate = await page.locator('#date').inputValue().catch(() => '');
  const markdown = stateMarkdown({
    ...meta,
    businessDate,
    summary: settled.summary
  }, visible, aria);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, markdown);
  states.push({
    role: meta.role,
    role_name: meta.roleName,
    page_id: meta.pageId,
    page_title: meta.pageTitle,
    actor_id: meta.actorId || '',
    actor_name: meta.actorName || '当前账号',
    action: meta.action,
    action_name: meta.actionName,
    actual_title: meta.actualTitle || meta.pageTitle,
    on_expected_page: meta.onPage !== false,
    business_date: businessDate,
    path: runRelative(file),
    sha256: sha256(markdown),
    body_status: visible ? 'present' : 'empty',
    changed,
    captured_at: nowText()
  });
  console.log([meta.roleName, meta.pageTitle, meta.actorName || '当前账号', meta.actionName].join(' / '));
  return { phone: visible, summary: settled.summary };
}

async function headingText(page) {
  return page.locator('#title').innerText()
    .then((text) => (text || '').replace(/\s+/g, ' ').trim())
    .catch(() => '');
}

async function showPage(page, item) {
  await openDetails(page);
  const button = page.locator(cssAttr(item.kind, item.id)).first();
  if (await button.count() === 0) return false;
  await button.evaluate((node) => node.click());
  await page.waitForFunction((title) => {
    const heading = document.querySelector('#title');
    return heading && heading.textContent.includes(title);
  }, item.title, { timeout: 10000 }).catch(() => {});
  return (await headingText(page)).includes(item.title);
}

async function stayOnPage(page, item, actorId) {
  if ((await headingText(page)).includes(item.title)) return true;
  if (!(await showPage(page, item))) return false;
  if (actorId) {
    await applyActor(page, actorId);
    await settle(page, { phone: '', summary: '' });
  }
  await openSettings(page);
  return (await headingText(page)).includes(item.title);
}

async function walkPage(page, role, item) {
  const roleName = ROLE_NAME[role] || role;
  const meta = { role, roleName, pageId: item.id, pageTitle: item.title };
  await openDetails(page);
  await page.locator(cssAttr(item.kind, item.id)).first().evaluate((node) => node.click());
  await page.waitForFunction((title) => {
    const heading = document.querySelector('#title');
    return heading && heading.textContent.includes(title);
  }, item.title, { timeout: 10000 }).catch(() => {});

  const requirement = await page.locator('#side-requirements').evaluate((element) =>
    Array.from(element.querySelectorAll('p, dt, dd, h3, h4'))
      .map((node) => (node.textContent || '').trim())
      .filter(Boolean)
      .join('\n')
  ).catch(() => '');
  const noteFile = path.join(runDir, '01_原型原文', '页面', safeName(roleName), safeName(item.id), '需求说明.md');
  const noteText = requirement || '原文缺失';
  fs.mkdirSync(path.dirname(noteFile), { recursive: true });
  fs.writeFileSync(noteFile, noteText + '\n');
  pages.push({
    role,
    role_name: roleName,
    group_kind: item.kind,
    id: item.id,
    title: item.title,
    requirement_status: requirement ? 'present' : 'missing',
    requirement_path: runRelative(noteFile),
    requirement_sha256: sha256(noteText + '\n')
  });

  const hasSettings = await openSettings(page);
  let actors = hasSettings ? await listActors(page) : [];
  if (maxActors && actors.length > maxActors) actors = actors.slice(0, maxActors);
  if (actors.length === 0) actors = [{ id: '', name: '当前账号' }];

  for (const actor of actors) {
    try {
      let cursor = {
        phone: (await phoneVisible(page)).trim(),
        summary: await summaryText(page)
      };
      if (actor.id) {
        await applyActor(page, actor.id);
        cursor = await settle(page, cursor);
      } else {
        cursor = await settle(page, { phone: '', summary: '' });
      }
      const stayed = await stayOnPage(page, item, actor.id);
      if (stayed) cursor = await settle(page, { phone: '', summary: '' });
      const actualTitle = await headingText(page);
      await capture(page, {
        ...meta,
        actorId: actor.id,
        actorName: actor.name,
        action: 'default',
        actionName: '默认',
        actualTitle,
        onPage: stayed
      }, cursor, '');
      if (!hasSettings || !stayed) continue;
      let scenarios = await listScenarios(page);
      if (maxScenarios) scenarios = scenarios.slice(0, maxScenarios);
      for (const scenario of scenarios) {
        try {
          if (!(await stayOnPage(page, item, actor.id))) break;
          const before = {
            phone: (await phoneVisible(page)).trim(),
            summary: await summaryText(page)
          };
          await page.locator('#side-settings button[data-review="' + scenario.id + '"]').click();
          cursor = await settle(page, before);
          const scenarioTitle = await headingText(page);
          await capture(page, {
            ...meta,
            actorId: actor.id,
            actorName: actor.name,
            action: scenario.id,
            actionName: scenario.name,
            actualTitle: scenarioTitle,
            onPage: scenarioTitle.includes(item.title)
          }, cursor, before.phone);
          const reset = await resetSamples(page);
          if (!reset) break;
          if (actor.id) await applyActor(page, actor.id);
          await stayOnPage(page, item, actor.id);
          cursor = await settle(page, { phone: '', summary: '' });
        } catch (error) {
          addError({ ...meta, actorId: actor.id, action: scenario.id }, error);
        }
      }
    } catch (error) {
      addError({ ...meta, actorId: actor.id, action: 'default' }, error);
    }
  }
  saveRecord();
}

const browser = await chromium.launch({ headless: true });

async function switchRole(page, role) {
  await page.locator('button[data-end="' + role + '"]').click();
  await page.waitForFunction((current) => {
    const button = document.querySelector('button[data-end="' + current + '"]');
    return button && button.getAttribute('aria-pressed') === 'true';
  }, role, { timeout: 10000 });
}

async function openPrototype(context) {
  const page = await context.newPage();
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      await page.goto(base + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.locator('#changes-only').waitFor({ timeout: 20000 });
      if (!(await page.locator('#changes-only').isChecked())) {
        await page.locator('#changes-only').setChecked(true);
      }
      return page;
    } catch (error) {
      lastError = error;
      if (attempt < 3) await page.waitForTimeout(1000).catch(() => {});
    }
  }
  throw lastError;
}

async function listJobs(page) {
  let roles = await page.locator('button[data-end]').evaluateAll((nodes) => nodes.map((node) => node.dataset.end));
  if (roleFilter) roles = roles.filter((role) => role === roleFilter);
  if (roles.length === 0) throw new Error('没有匹配的入口');
  const jobs = [];
  for (const role of roles) {
    await switchRole(page, role);
    let listed = await collectPages(page);
    if (pageFilter) listed = listed.filter((item) => item.id === pageFilter);
    for (const item of listed) jobs.push({ role, item });
  }
  return maxPages ? jobs.slice(0, maxPages) : jobs;
}

async function runWorker(cookies, jobs) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    await context.addCookies(cookies);
    const page = await openPrototype(context);
    let currentRole = '';
    while (jobs.length) {
      const job = jobs.shift();
      if (!job) break;
      try {
        if (currentRole !== job.role) {
          await switchRole(page, job.role);
          currentRole = job.role;
        }
        await walkPage(page, job.role, job.item);
      } catch (error) {
        addError({ role: job.role, page_id: job.item && job.item.id, action: 'page' }, error);
      }
    }
  } catch (error) {
    addError({ action: 'worker' }, error);
  } finally {
    await context.close().catch(() => {});
  }
}

try {
  const loginContext = await browser.newContext();
  const cookies = await login(loginContext);
  const catalogPage = await openPrototype(loginContext);
  const jobs = await listJobs(catalogPage);
  await loginContext.close();
  console.log(JSON.stringify({ jobs: jobs.length, workers }));
  const size = Math.max(1, Math.min(workers, jobs.length || 1));
  await Promise.all(Array.from({ length: size }, () => runWorker(cookies, jobs)));
  record.status = errors.length === 0 ? 'completed' : 'failed';
  record.finished_at = nowText();
  saveRecord();
  if (scope === 'full' && record.status === 'completed') {
    const pointer = {
      schema_version: 1,
      run_id: runId,
      run_root: slash(runDir),
      tool_root: slash(toolRoot),
      status: 'completed',
      java项目目录: slash(projectConfig.javaProject),
      updated_at: record.finished_at
    };
    writeJson(path.join(runsRoot, '当前运行.json'), pointer);
    writeJson(path.join(projectConfig.javaProject, 'doc', 'ai', '原型读取', '当前运行.json'), pointer);
  }
  console.log(JSON.stringify({
    run_id: runId,
    scope,
    status: record.status,
    pages: pages.length,
    states: states.length,
    errors: errors.length
  }));
} catch (error) {
  addError({}, error);
  record.status = 'failed';
  record.finished_at = nowText();
  saveRecord();
  process.exitCode = 1;
} finally {
  await browser.close();
}
