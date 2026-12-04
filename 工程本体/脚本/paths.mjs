/**
 * Yinmo 工作空间路径常量。
 * 阶段目录名只在这里改；业务脚本与面板服务都从这里取路径。
 * 不读访问码，不改 Java。
 */
import path from 'node:path';

/** 工作空间下的阶段目录名 */
export const DIRS = {
  progress: '00_工作进度_人类只读',
  read: '10_原型原文_Playwright读取',
  /** 并行扫源码写出代码目录；历史上曾误叫 jQAssistant */
  code: '20_代码现状索引',
  review: '30_需求复核_AI',
  planFolder: '最终修改执行计划'
};

export const FILES = {
  catalog: '代码目录.json',
  sheet: '需求确认单.md',
  plan: '最终修改执行计划.md',
  progressJson: '进度.json',
  progressMd: '进度.md',
  dialogIndex: '对话索引.json',
  execution: '本次执行.json'
};

/** 清空成果时删除的阶段目录（不含已废弃的 40_需求执行计划_AI） */
export const PRODUCT_DIRS = [DIRS.read, DIRS.code, DIRS.review];

export function catalogFile(workspace) {
  return path.join(workspace, DIRS.code, FILES.catalog);
}

export function sheetFile(workspace) {
  return path.join(workspace, DIRS.review, FILES.sheet);
}

export function planDir(workspace) {
  return path.join(workspace, DIRS.review, DIRS.planFolder);
}

export function planFile(workspace) {
  return path.join(planDir(workspace), FILES.plan);
}

export function progressDir(workspace) {
  return path.join(workspace, DIRS.progress);
}

export function readableDir(workspace) {
  return path.join(workspace, DIRS.read);
}
