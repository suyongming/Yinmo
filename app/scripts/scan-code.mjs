/**
 * Yinmo 20：并行扫 Java 源码，写出代码目录。
 * 不改业务代码；引擎是 worker 扫源，不是 jQAssistant。
 * node scan-code.mjs --out <代码目录.json>
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { catalogFile } from './paths.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const toolRoot = path.resolve(here, '../..');

function arg(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : '';
}

function scanText(file, text) {
  file = file.replaceAll('\\', '/');
  const item = {
    file,
    mappings: [],
    table: '',
    entity: '',
    functions: []
  };
  const className = (text.match(/\b(?:class|enum|interface)\s+([A-Za-z0-9_]+)/) || [])[1] || '';
  if (file.includes('/entity/') && className) item.entity = className;
  const table = text.match(/@Table\(\s*name\s*=\s*"([^"]+)"/);
  if (table) item.table = table[1];
  if (/Controller/.test(className) || /@RestController|@Controller/.test(text)) {
    const base = (text.match(/@RequestMapping\(\s*(?:value\s*=\s*)?"([^"]*)"/) || [])[1] || '';
    const methodRe = /@(Get|Post|Put|Delete|Patch|Request)Mapping\s*\(([^)]*)\)/g;
    let match;
    while ((match = methodRe.exec(text))) {
      const raw = match[2] || '';
      const pathMatch = raw.match(/"(.*?)"/);
      item.mappings.push({
        class: className,
        base,
        http: match[1].toUpperCase(),
        path: pathMatch ? pathMatch[1] : ''
      });
    }
    if (item.mappings.length === 0 && className) {
      item.mappings.push({ class: className, base, http: '', path: '' });
    }
  }
  if (/Enum/.test(className)) {
    const funcRe = /([A-Z0-9_]+)\(\s*"([^"]+)"\s*,\s*"([^"]+)"\s*\)/g;
    let match;
    while ((match = funcRe.exec(text))) {
      if (!/ZSN_|DMS_|LOGIN|GetData/i.test(match[2]) && !/DMS|SAP|EHR|接口/.test(match[3])) continue;
      item.functions.push({ enum: className, code: match[2], name: match[3] });
    }
  }
  if (!item.mappings.length && !item.entity && !item.table && !item.functions.length) return null;
  return item;
}

if (!isMainThread) {
  const found = [];
  for (const file of workerData.files) {
    let text = '';
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const item = scanText(file, text);
    if (item) found.push(item);
  }
  parentPort.postMessage(found);
} else {
  const config = JSON.parse(fs.readFileSync(path.join(toolRoot, '配置.json'), 'utf8'));
  const pointer = JSON.parse(fs.readFileSync(path.join(toolRoot, '当前工作空间.json'), 'utf8'));
  const project = config['java项目目录'];
  const relative = String(pointer.workspace_root || '').replace(/\\/g, '/').trim();
  const outArg = arg('--out');
  if (!outArg && (!relative.startsWith('项目工作空间/') || relative.includes('..'))) {
    console.error('当前工作空间无效，请先在 Yinmo 面板执行任意步骤以自动创建工作空间');
    process.exit(1);
  }
  const out = outArg || catalogFile(path.join(toolRoot, pointer.workspace_root));
  if (!project || !fs.existsSync(project)) {
    console.error('java项目目录不存在');
    process.exit(1);
  }

  const files = [];
  function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      if (name === 'target' || name === 'node_modules' || name === '.git') continue;
      const full = path.join(dir, name);
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) walk(full);
      else if (name.endsWith('.java') && full.includes(`${path.sep}src${path.sep}main${path.sep}`) && !full.includes(`${path.sep}com${path.sep}xxl${path.sep}`)) {
        files.push(full);
      }
    }
  }
  walk(project);

  const workers = Math.min(8, Math.max(1, files.length));
  const chunks = Array.from({ length: workers }, () => []);
  files.forEach((file, index) => chunks[index % workers].push(file));
  const started = Date.now();
  const parts = await Promise.all(chunks.filter((chunk) => chunk.length).map((chunk) => new Promise((resolve, reject) => {
    const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { files: chunk } });
    worker.on('message', resolve);
    worker.on('error', reject);
  })));

  const mappings = [];
  const entities = [];
  const functions = [];
  for (const part of parts) {
    for (const item of part) {
      mappings.push(...item.mappings.map((mapping) => ({ ...mapping, file: item.file })));
      if (item.entity) entities.push({ class: item.entity, table: item.table, file: item.file });
      functions.push(...item.functions.map((fn) => ({ ...fn, file: item.file })));
    }
  }
  const git = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: project, encoding: 'utf8' });
  const catalog = {
    schema_version: 1,
    engine: 'parallel-source-scan',
    workers,
    java项目目录: project.replaceAll('\\', '/'),
    git_head: (git.stdout || '').trim(),
    scanned_at: new Date().toISOString(),
    source_files: files.length,
    elapsed_ms: Date.now() - started,
    controllers: mappings,
    entities,
    external_functions: functions
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(catalog, null, 2));
  console.log(JSON.stringify({
    out: out.replaceAll('\\', '/'),
    workers,
    source_files: files.length,
    controllers: new Set(mappings.map((item) => item.class)).size,
    mappings: mappings.length,
    entities: entities.length,
    external_functions: functions.length,
    elapsed_ms: catalog.elapsed_ms
  }));
}
