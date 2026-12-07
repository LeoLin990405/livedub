#!/usr/bin/env node
/**
 * 将 LiveDub Antigravity 插件打包安装为自包含目录（默认 ~/.gemini/config/plugins/livedub/）。
 * 零依赖 Node ESM，支持：
 *   --dest <dir>   指定安装目标目录
 *   --dry-run      只打印计划拷贝的文件清单，不写入磁盘
 *   --clean        拷贝前先清理目标目录中的托管子目录（backend/lib/skills/ui/assets），保留 .data 与用户文件
 *   --check        校验源文件与/或目标目录完整性（含 ui/study.html 与 node --check）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const PLUGIN_SRC = path.join(REPO_ROOT, 'plugins', 'agy');
const DEFAULT_DEST = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'livedub');
const MAX_UI_BYTES = 10 * 1024 * 1024;
const STAGED_SUBDIRS = ['backend', 'lib', 'skills', 'ui', 'assets'];

function parseArgs(argv) {
  const opts = {
    dest: DEFAULT_DEST,
    destExplicit: false,
    dryRun: false,
    clean: false,
    check: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--clean') {
      opts.clean = true;
    } else if (arg === '--check') {
      opts.check = true;
    } else if (arg === '--dest' && argv[i + 1]) {
      opts.dest = path.resolve(argv[i + 1]);
      opts.destExplicit = true;
      i += 1;
    } else if (arg.startsWith('--dest=')) {
      opts.dest = path.resolve(arg.slice('--dest='.length));
      opts.destExplicit = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/install-agy-plugin.mjs [--dest <dir>] [--dry-run] [--clean] [--check]');
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }
  return opts;
}

function cleanStagedSubdirs(destDir) {
  const resolvedDest = path.resolve(destDir);
  for (const subdir of STAGED_SUBDIRS) {
    const target = path.resolve(resolvedDest, subdir);
    if (!target.startsWith(`${resolvedDest}${path.sep}`)) continue;
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
    }
  }
}

function collectCopyEntries() {
  const entries = [
    { src: path.join(PLUGIN_SRC, 'plugin.json'), rel: 'plugin.json', required: true },
    { src: path.join(PLUGIN_SRC, 'mcp_config.json'), rel: 'mcp_config.json', required: true },
    { src: path.join(PLUGIN_SRC, 'assets', 'logo.svg'), rel: path.join('assets', 'logo.svg'), required: true },
    { src: path.join(REPO_ROOT, 'engine', 'page', 'parse.mjs'), rel: path.join('lib', 'engine', 'page', 'parse.mjs'), required: true },
    { src: path.join(REPO_ROOT, 'engine', 'protocol.mjs'), rel: path.join('lib', 'engine', 'protocol.mjs'), required: true },
    { src: path.join(REPO_ROOT, 'studio', 'jobs-kit.mjs'), rel: path.join('lib', 'studio', 'jobs-kit.mjs'), required: true },
    { src: path.join(REPO_ROOT, 'studio', 'session-parse.mjs'), rel: path.join('lib', 'studio', 'session-parse.mjs'), required: true },
    { src: path.join(PLUGIN_SRC, 'ui', 'study.html'), rel: path.join('ui', 'study.html'), required: false, isUi: true },
  ];

  const backendDir = path.join(PLUGIN_SRC, 'backend');
  if (fs.existsSync(backendDir)) {
    for (const name of fs.readdirSync(backendDir).sort()) {
      if (name.endsWith('.mjs')) {
        entries.push({ src: path.join(backendDir, name), rel: path.join('backend', name), required: true });
      }
    }
  }

  const walkSkills = (dir, relBase) => {
    if (!fs.existsSync(dir)) return;
    for (const item of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, item.name);
      const rel = path.join(relBase, item.name);
      if (item.isDirectory()) walkSkills(full, rel);
      else if (item.isFile()) entries.push({ src: full, rel, required: true });
    }
  };
  walkSkills(path.join(PLUGIN_SRC, 'skills'), 'skills');

  return entries;
}

function checkStagedOrSource(entries, rootDir, { requireUi = false } = {}) {
  const errors = [];
  for (const entry of entries) {
    const target = path.join(rootDir, entry.rel);
    if (!fs.existsSync(target)) {
      if (entry.isUi && !requireUi) {
        console.warn(`! warning: ${entry.rel} not found yet (run frontend build before final staging)`);
      } else {
        errors.push(`missing file: ${target}`);
      }
      continue;
    }
    if (entry.isUi) {
      const bytes = fs.statSync(target).size;
      if (bytes === 0 || bytes >= MAX_UI_BYTES) {
        errors.push(`invalid UI bundle size (${bytes} bytes): ${target}`);
      }
    }
    if (target.endsWith('.json')) {
      try {
        JSON.parse(fs.readFileSync(target, 'utf8'));
      } catch (err) {
        errors.push(`invalid JSON in ${target}: ${err.message}`);
      }
    }
    if (target.endsWith('.mjs')) {
      const res = spawnSync(process.execPath, ['--check', target], { encoding: 'utf8' });
      if (res.status !== 0) {
        errors.push(`syntax check failed in ${target}: ${res.stderr}`);
      }
    }
  }
  return errors;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const entries = collectCopyEntries();

  if (opts.check) {
    if (opts.destExplicit || fs.existsSync(opts.dest)) {
      const errs = checkStagedOrSource(entries, opts.dest, { requireUi: true });
      if (errs.length > 0) {
        for (const e of errs) console.error(`✖ ${e}`);
        process.exit(1);
      }
      console.log(`✔ staged plugin check passed (${entries.length} entries): ${opts.dest}`);
      return;
    }
    const missingSrc = entries.filter((e) => !fs.existsSync(e.src));
    if (missingSrc.length > 0) {
      for (const m of missingSrc) console.error(`✖ missing source: ${m.src}`);
      process.exit(1);
    }
    console.log(`✔ source plugin check passed (${entries.length} entries)`);
    return;
  }

  const missingReq = entries.filter((e) => e.required && !fs.existsSync(e.src));
  if (missingReq.length > 0) {
    for (const m of missingReq) console.error(`✖ missing required source file: ${m.src}`);
    process.exit(1);
  }

  const hasUi = entries.some((e) => e.isUi && fs.existsSync(e.src));
  if (!hasUi) {
    console.warn('! warning: plugins/agy/ui/study.html does not exist yet; staging without ui/study.html');
  }

  const activeEntries = entries.filter((e) => fs.existsSync(e.src));
  if (opts.dryRun) {
    console.log(`[dry-run] target: ${opts.dest}`);
    if (opts.clean) {
      console.log(`[dry-run] would clean staged subdirs: ${STAGED_SUBDIRS.join(', ')}`);
    }
    for (const entry of activeEntries) {
      console.log(`  ${path.relative(REPO_ROOT, entry.src)} -> ${path.join(opts.dest, entry.rel)}`);
    }
    return;
  }

  fs.mkdirSync(opts.dest, { recursive: true });
  if (opts.clean) {
    cleanStagedSubdirs(opts.dest);
  }
  for (const entry of activeEntries) {
    const target = path.join(opts.dest, entry.rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(entry.src, target);
  }

  const errs = checkStagedOrSource(activeEntries, opts.dest, { requireUi: false });
  if (errs.length > 0) {
    for (const e of errs) console.error(`✖ ${e}`);
    process.exit(1);
  }

  console.log(`✔ installed livedub plugin (${activeEntries.length} files) to ${opts.dest}`);
}

main();
