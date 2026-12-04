/**
 * Yinmo 确认单 / 最终修改执行计划 的表格解析与门禁。
 * 确认状态只有：确认、暂不确认跳过、否、根据最终答复重新描述疑问。
 * 40 只校验，不改计划文件，也不改 Java。
 */

export function normalizeStatus(value) {
  const text = String(value || '').trim();
  if (text === '确认' || text.toUpperCase() === 'Y') return '确认';
  if (text === '暂不确认跳过' || text === '跳过') return '暂不确认跳过';
  if (text === '根据最终答复重新描述疑问' || text === '重新描述疑问') return '根据最终答复重新描述疑问';
  return '否';
}

export function statusNeedsReply(status) {
  return status === '暂不确认跳过' || status === '根据最终答复重新描述疑问';
}

export function parseTable(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  let columns = null;
  const rows = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) continue;
    const cells = trimmed.split('|').slice(1, -1).map((cell) => cell.trim());
    if (!columns) {
      columns = cells;
      continue;
    }
    if (cells.every((cell) => /^:?-+:?$/.test(cell))) continue;
    rows.push(cells);
  }
  return { columns: columns || [], rows };
}

export function sheetRows(text) {
  const table = parseTable(text);
  const id = table.columns.findIndex((column) => column.includes('需求编号'));
  const summary = table.columns.findIndex((column) => column.includes('需求简介'));
  const question = table.columns.findIndex((column) => column.includes('待确认问题'));
  const reply = table.columns.findIndex((column) => column.includes('最终答复'));
  const status = table.columns.findIndex((column) => column.includes('确认状态') || column.includes('是否确认'));
  if (id < 0 || status < 0) return [];
  return table.rows.filter((cells) => cells[id] && cells[id] !== '需求编号').map((cells) => ({
    id: cells[id] || '',
    summary: summary >= 0 ? cells[summary] || '' : '',
    question: question >= 0 ? cells[question] || '' : '',
    reply: reply >= 0 ? cells[reply] || '' : '',
    status: normalizeStatus(cells[status])
  }));
}

export function followUpOf(text) {
  const matched = String(text || '').match(/是否还有其他追问\s*[：:]\s*([YN])/i);
  return matched ? matched[1].toUpperCase() : '';
}

export function followUpShouldStayOpen(rows, followUp) {
  if (followUp !== 'Y' && followUp !== 'N') return true;
  return rows.some((row) => row.status === '否'
    || row.status === '根据最终答复重新描述疑问'
    || (statusNeedsReply(row.status) && !row.reply));
}

export function sheetProblems(text) {
  const followUp = followUpOf(text);
  const rows = sheetRows(text);
  const problems = [];
  if (!rows.length) problems.push('还没有确认表。');
  if (followUp !== 'N') problems.push('是否还有其他追问为 ' + (followUp || '空') + '。写成 N 之后才能执行 40。');
  const blocked = rows.filter((row) => row.status === '否' || row.status === '根据最终答复重新描述疑问');
  if (blocked.length) problems.push('还有未通过的确认状态：' + blocked.map((row) => row.id + '（' + row.status + '）').join('、') + '。');
  const bare = rows.filter((row) => statusNeedsReply(row.status) && !row.reply);
  if (bare.length) problems.push('暂不确认跳过或重新描述疑问的行必须填写最终答复：' + bare.map((row) => row.id).join('、') + '。');
  return { followUp, rows, problems };
}

function findColumn(columns, name) {
  if (name === '改什么') return columns.findIndex((column) => column.includes('改什么') && !column.includes('不改什么'));
  return columns.findIndex((column) => column.includes(name));
}

function pageTokens(table) {
  const index = findColumn(table.columns, '页面');
  if (index < 0) return null;
  const tokens = new Set();
  for (const cells of table.rows) {
    for (const part of String(cells[index] || '').split(/[、，,\n]/)) {
      const token = part.trim();
      if (token && token !== '无') tokens.add(token);
    }
  }
  return tokens;
}

function missingPages(pages, tokens) {
  return (pages || []).filter((page) => page && page !== '无' && !tokens.has(page));
}

function pageGap(label, missing) {
  if (!missing.length) return '';
  const sample = missing.slice(0, 8).join('、');
  return '还有 ' + missing.length + ' 个原型页面没有写进' + label + '：' + sample + (missing.length > 8 ? ' 等。' : '。');
}

export function planProblems(sheetText, planText, pages) {
  const sheet = sheetProblems(sheetText);
  const problems = sheet.problems.slice();
  const sheetTable = parseTable(sheetText);
  const sheetPages = pageTokens(sheetTable);
  if (sheet.rows.length && sheetPages === null) problems.push('确认单还没有页面列。请清空重跑 30。');
  if (sheetPages) {
    const gap = pageGap('确认单', missingPages(pages, sheetPages));
    if (gap) problems.push(gap);
  }
  const plan = parseTable(planText || '');
  const need = ['需求编号', '页面', '确认状态', '动作', '代码位置', '改什么', '不改什么', '验收'];
  const index = Object.fromEntries(need.map((name) => [name, findColumn(plan.columns, name)]));
  if (!String(planText || '').trim() || need.some((name) => index[name] < 0)) {
    problems.push('还没有最终修改执行计划，或计划缺少需求编号、页面、确认状态、动作、代码位置、改什么、不改什么、验收。');
    return problems;
  }
  const planRows = plan.rows.filter((cells) => cells[index['需求编号']] && cells[index['需求编号']] !== '需求编号').map((cells) => ({
    id: cells[index['需求编号']],
    pages: cells[index['页面']] || '',
    action: cells[index['动作']] || '',
    code: cells[index['代码位置']] || '',
    keep: cells[index['不改什么']] || ''
  }));
  const byId = new Map();
  for (const row of planRows) {
    const prev = byId.get(row.id);
    if (!prev) {
      byId.set(row.id, { ...row });
      continue;
    }
    if (!prev.code && row.code) prev.code = row.code;
    if (!prev.keep && row.keep) prev.keep = row.keep;
    if (!prev.action && row.action) prev.action = row.action;
    if (row.pages) prev.pages = prev.pages ? prev.pages + '\n' + row.pages : row.pages;
  }
  for (const row of sheet.rows) {
    const item = byId.get(row.id);
    if (!item) {
      problems.push(row.id + ' 没有出现在最终修改执行计划里。');
      continue;
    }
    if (row.status === '确认') {
      if (!['新增', '修改', '不改'].includes(item.action)) problems.push(row.id + ' 已确认，动作要是新增、修改或不改。');
      if ((item.action === '新增' || item.action === '修改') && !item.code) problems.push(row.id + ' 已确认要改，但没有代码位置。');
    } else if (row.status === '暂不确认跳过') {
      if (item.action !== 'TODO') problems.push(row.id + ' 已跳过，动作要是 TODO。');
      if (!item.keep) problems.push(row.id + ' 已跳过，但没有写不改什么。');
    } else if (item.action !== '待确认') problems.push(row.id + ' 还未确认，动作要是待确认。');
  }
  const gap = pageGap('最终修改执行计划', missingPages(pages, pageTokens(plan)));
  if (gap) problems.push(gap);
  return problems;
}

export function isPlanReady(sheetText, planText, pages) {
  const problems = planProblems(sheetText, planText, pages);
  return { ready: problems.length === 0, problems };
}
