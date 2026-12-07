#!/usr/bin/env node
/**
 * 统一构建与打包 LiveDub Antigravity 插件（Frontend + MCP Backend + Multi-Skill）。
 * 零依赖 Node ESM 编排脚本。
 */
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');

function printHelp() {
  console.log([
    'Usage: node scripts/build-agy-plugin.mjs [options]',
    '',
    'Unified frontend + MCP backend + skills build & stage pipeline.',
    '',
    'Options:',
    '  --dest <dir>      Target plugin installation directory (passed to install-agy-plugin.mjs)',
    '  --skip-frontend   Skip `npm --prefix plugins/agy/frontend run build`',
    '  --skip-tests      Skip `node --test tests/agy-backend.test.mjs tests/agy-frontend.test.mjs tests/agy-skills.test.mjs`',
    '  --clean           Clean staged plugin subdirs before copying',
    '  --check           Verify staged destination integrity after staging',
    '  -h, --help        Show this help message',
  ].join('\n'));
}

function parseArgs(argv) {
  const opts = {
    dest: null,
    skipFrontend: false,
    skipTests: false,
    clean: false,
    check: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printHelp();
      process.exit(0);
    } else if (arg === '--skip-frontend') {
      opts.skipFrontend = true;
    } else if (arg === '--skip-tests') {
      opts.skipTests = true;
    } else if (arg === '--clean') {
      opts.clean = true;
    } else if (arg === '--check') {
      opts.check = true;
    } else if (arg === '--dest' && argv[i + 1]) {
      opts.dest = path.resolve(argv[i + 1]);
      i += 1;
    } else if (arg.startsWith('--dest=')) {
      opts.dest = path.resolve(arg.slice('--dest='.length));
    } else {
      console.error(`Unknown argument: ${arg}`);
      process.exit(1);
    }
  }
  return opts;
}

function runStep(label, command, args) {
  console.log(`==> ${label}`);
  const res = spawnSync(command, args, {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  });
  if (res.error) {
    console.error(`✖ ${label} failed: ${res.error.message}`);
    process.exit(1);
  }
  if (res.status !== 0) {
    console.error(`✖ ${label} exited with code ${res.status}`);
    process.exit(res.status ?? 1);
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (!opts.skipFrontend) {
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    runStep('Build MCP App frontend bundle', npmCmd, ['--prefix', 'plugins/agy/frontend', 'run', 'build']);
  }

  runStep('Run zero-dependency syntax lint', process.execPath, ['scripts/lint.mjs']);

  if (!opts.skipTests) {
    runStep('Run AGY plugin test suites', process.execPath, [
      '--test',
      'tests/agy-backend.test.mjs',
      'tests/agy-frontend.test.mjs',
      'tests/agy-skills.test.mjs',
    ]);
  }

  const installArgs = ['scripts/install-agy-plugin.mjs'];
  if (opts.dest) installArgs.push('--dest', opts.dest);
  if (opts.clean) installArgs.push('--clean');
  runStep('Stage self-contained plugin directory', process.execPath, installArgs);

  if (opts.check) {
    const checkArgs = ['scripts/install-agy-plugin.mjs'];
    if (opts.dest) checkArgs.push('--dest', opts.dest);
    checkArgs.push('--check');
    runStep('Verify staged plugin integrity', process.execPath, checkArgs);
  }

  console.log('✔ build-agy-plugin pipeline complete');
}

main();
