import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_DIR = path.join(REPO_ROOT, 'plugins', 'agy');
const SKILLS_DIR = path.join(PLUGIN_DIR, 'skills');
const INSTALL_SCRIPT = path.join(REPO_ROOT, 'scripts', 'install-agy-plugin.mjs');
const BUILD_SCRIPT = path.join(REPO_ROOT, 'scripts', 'build-agy-plugin.mjs');

const EXPECTED_SKILLS = [
  'livedub-study',
  'livedub-code-along',
  'livedub-recall-review',
  'livedub-live-companion',
];

const FORBIDDEN_APP_TOOLS = [
  'app_get_bootstrap',
  'app_list_cues',
  'app_save_note',
  'app_delete_note',
  'app_save_settings',
  'app_manage_flashcards',
  'app_poll_live',
  'app_manage_course',
  'app_manage_causal',
];

const MODEL_VISIBLE_TOOLS = [
  'open_study_pane',
  'import_course',
  'get_lecture_context',
  'manage_study_notes',
  'manage_glossary',
  'manage_flashcards',
  'get_live_status',
  'search_study_library',
  'manage_causal_graph',
];

function parseFrontmatter(markdown) {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!match) return null;
  const raw = match[1];
  const lines = raw.split(/\r?\n/);
  const fields = {};
  let currentKey = null;
  let blockMode = null;
  let blockLines = [];

  const flushBlock = () => {
    if (currentKey && blockMode) {
      fields[currentKey] = blockLines.join(' ').replace(/\s+/g, ' ').trim();
      blockMode = null;
      blockLines = [];
    }
  };

  for (const line of lines) {
    if (blockMode) {
      if (/^[ \t]+/.test(line) || line.trim() === '') {
        if (line.trim() !== '') blockLines.push(line.trim());
        continue;
      }
      flushBlock();
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    const [, key, rest] = kv;
    currentKey = key;
    if (rest === '>-' || rest === '>' || rest === '|-' || rest === '|') {
      blockMode = rest;
      blockLines = [];
    } else {
      fields[key] = rest.replace(/^['"]|['"]$/g, '').trim();
    }
  }
  flushBlock();
  return fields;
}

test('SK-01: all 4 skills exist with valid YAML frontmatter', () => {
  for (const skillName of EXPECTED_SKILLS) {
    const skillPath = path.join(SKILLS_DIR, skillName, 'SKILL.md');
    assert.equal(fs.existsSync(skillPath), true, `missing skill: ${skillPath}`);
    const content = fs.readFileSync(skillPath, 'utf8');
    const fm = parseFrontmatter(content);
    assert.ok(fm, `${skillName}/SKILL.md must start with YAML frontmatter`);
    assert.equal(fm.name, skillName, `frontmatter name must match directory ${skillName}`);
    assert.ok(typeof fm.description === 'string' && fm.description.length >= 20, `${skillName} description must be non-empty`);
  }
});

test('SK-02: skills never instruct hidden app_* tools and only reference model-visible tools & livedub:// resources', () => {
  const combined = [];
  for (const skillName of EXPECTED_SKILLS) {
    const skillPath = path.join(SKILLS_DIR, skillName, 'SKILL.md');
    assert.equal(fs.existsSync(skillPath), true, `missing skill: ${skillPath}`);
    const content = fs.readFileSync(skillPath, 'utf8');
    combined.push(content);

    for (const hiddenTool of FORBIDDEN_APP_TOOLS) {
      assert.equal(
        new RegExp(`\\b${hiddenTool}\\b`).test(content),
        false,
        `${skillName}/SKILL.md must not reference hidden tool ${hiddenTool}`,
      );
    }
    assert.equal(
      /\bapp_[a-z0-9_]+\b/.test(content),
      false,
      `${skillName}/SKILL.md must not reference any app_* tool`,
    );
  }

  const allText = combined.join('\n');
  for (const tool of MODEL_VISIBLE_TOOLS) {
    assert.equal(
      new RegExp(`\\b${tool}\\b`).test(allText),
      true,
      `skills suite must document model-visible tool ${tool}`,
    );
  }
  assert.equal(MODEL_VISIBLE_TOOLS.length, 9);
  assert.equal(FORBIDDEN_APP_TOOLS.length, 9);
  assert.match(allText, /livedub:\/\/course\/\{courseId\}\/summary/);
  assert.match(allText, /livedub:\/\/course\/\{courseId\}\/notes/);
  assert.match(allText, /livedub:\/\/course\/\{courseId\}\/flashcards/);
  assert.match(allText, /livedub:\/\/course\/\{courseId\}\/causal/);

  const studySkill = fs.readFileSync(path.join(SKILLS_DIR, 'livedub-study', 'SKILL.md'), 'utf8');
  assert.match(studySkill, /\bmanage_flashcards\b/);
  assert.match(studySkill, /\bsearch_study_library\b/);
  assert.match(studySkill, /\bmanage_causal_graph\b/);
  assert.match(studySkill, /livedub:\/\/course\/\{courseId\}\/summary/);
  assert.match(studySkill, /livedub:\/\/course\/\{courseId\}\/notes/);
  assert.match(studySkill, /livedub:\/\/course\/\{courseId\}\/flashcards/);
  assert.match(studySkill, /livedub:\/\/course\/\{courseId\}\/causal/);
  assert.match(studySkill, /livedub-code-along/);
  assert.match(studySkill, /livedub-recall-review/);
  assert.match(studySkill, /livedub-live-companion/);

  const codeAlongSkill = fs.readFileSync(path.join(SKILLS_DIR, 'livedub-code-along', 'SKILL.md'), 'utf8');
  assert.match(codeAlongSkill, /\bget_lecture_context\b/);
  assert.match(codeAlongSkill, /\bmanage_study_notes\b/);
  assert.match(codeAlongSkill, /\bmanage_flashcards\b/);

  const recallSkill = fs.readFileSync(path.join(SKILLS_DIR, 'livedub-recall-review', 'SKILL.md'), 'utf8');
  assert.match(recallSkill, /\bmanage_flashcards\b/);
  assert.match(recallSkill, /action:\s*["']?due["']?/);
  assert.match(recallSkill, /action:\s*["']?review["']?/);
  assert.match(recallSkill, /\bmanage_study_notes\b/);
  assert.match(recallSkill, /kind:\s*["']?quiz["']?/);
  assert.match(recallSkill, /livedub:\/\/course\/\{courseId\}\/flashcards/);

  const liveSkill = fs.readFileSync(path.join(SKILLS_DIR, 'livedub-live-companion', 'SKILL.md'), 'utf8');
  assert.match(liveSkill, /\bget_live_status\b/);
  assert.match(liveSkill, /\bmanage_glossary\b/);
  assert.match(liveSkill, /\bmanage_study_notes\b/);
  assert.match(liveSkill, /\bimport_course\b/);
  assert.match(liveSkill, /format:\s*["']?live["']?/);
  assert.match(liveSkill, /source:\s*["']?live["']?/);
});

test('SK-03: plugin.json exposes skills, mcpServers, and >= 4 suggestedPrompts covering all workflows', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_DIR, 'plugin.json'), 'utf8'));
  assert.deepEqual(manifest.skills, ['./skills']);
  assert.equal(manifest.mcpServers, './mcp_config.json');
  assert.ok(Array.isArray(manifest.suggestedPrompts));
  assert.ok(manifest.suggestedPrompts.length >= 4, 'expected at least 4 suggestedPrompts');

  const joined = manifest.suggestedPrompts.join('\n');
  assert.match(joined, /学习|面板|导入|study/i);
  assert.match(joined, /代码练习|code-along|练习/i);
  assert.match(joined, /闪卡|复习|recall|review/i);
  assert.match(joined, /直播|同传|live/i);
});

test('SK-04: install-agy-plugin.mjs --dry-run includes all 4 skills and backend/*.mjs', () => {
  const res = spawnSync(process.execPath, [INSTALL_SCRIPT, '--dry-run'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);

  for (const skillName of EXPECTED_SKILLS) {
    assert.match(
      res.stdout,
      new RegExp(`skills/${skillName}/SKILL\\.md`),
      `dry-run must include skills/${skillName}/SKILL.md`,
    );
  }

  const backendFiles = fs.readdirSync(path.join(PLUGIN_DIR, 'backend')).filter((f) => f.endsWith('.mjs'));
  assert.ok(backendFiles.length >= 8);
  for (const file of backendFiles) {
    assert.match(
      res.stdout,
      new RegExp(`backend/${file.replace(/\./g, '\\.')}`),
      `dry-run must include backend/${file}`,
    );
  }
});

test('SK-05: install-agy-plugin.mjs --clean removes stale staged files while preserving .data and user files', (t) => {
  const tmpDest = fs.mkdtempSync(path.join(os.tmpdir(), 'livedub-clean-'));
  t.after(() => fs.rmSync(tmpDest, { recursive: true, force: true }));

  const staleTargets = [
    path.join(tmpDest, 'skills', 'obsolete-skill', 'SKILL.md'),
    path.join(tmpDest, 'backend', 'stale-server.mjs'),
    path.join(tmpDest, 'lib', 'stale-lib.mjs'),
    path.join(tmpDest, 'ui', 'stale.html'),
    path.join(tmpDest, 'assets', 'stale.png'),
  ];
  for (const p of staleTargets) {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, 'stale', 'utf8');
  }

  const preservedData = path.join(tmpDest, '.data', 'courses', 'keep.json');
  const preservedUserFile = path.join(tmpDest, 'user-notes.txt');
  fs.mkdirSync(path.dirname(preservedData), { recursive: true });
  fs.writeFileSync(preservedData, '{"keep":true}', 'utf8');
  fs.writeFileSync(preservedUserFile, 'keep me', 'utf8');

  const res = spawnSync(process.execPath, [INSTALL_SCRIPT, '--dest', tmpDest, '--clean'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);

  for (const p of staleTargets) {
    assert.equal(fs.existsSync(p), false, `stale file should be cleaned: ${p}`);
  }
  for (const skillName of EXPECTED_SKILLS) {
    assert.equal(fs.existsSync(path.join(tmpDest, 'skills', skillName, 'SKILL.md')), true);
  }
  assert.equal(fs.existsSync(preservedData), true, '.data must be preserved across --clean');
  assert.equal(fs.readFileSync(preservedData, 'utf8'), '{"keep":true}');
  assert.equal(fs.existsSync(preservedUserFile), true, 'arbitrary user files in dest must be preserved');
  assert.equal(fs.readFileSync(preservedUserFile, 'utf8'), 'keep me');
});

test('SK-06: build-agy-plugin.mjs --help documents flags and orchestrates skipped stage+check cleanly', (t) => {
  assert.equal(fs.existsSync(BUILD_SCRIPT), true, `missing build script: ${BUILD_SCRIPT}`);
  const helpRes = spawnSync(process.execPath, [BUILD_SCRIPT, '--help'], { encoding: 'utf8' });
  assert.equal(helpRes.status, 0, helpRes.stderr);
  for (const flag of ['--dest', '--skip-frontend', '--skip-tests', '--check', '--clean']) {
    assert.ok(helpRes.stdout.includes(flag), `--help output must document ${flag}`);
  }

  const tmpDest = fs.mkdtempSync(path.join(os.tmpdir(), 'livedub-build-stage-'));
  t.after(() => fs.rmSync(tmpDest, { recursive: true, force: true }));

  const stageRes = spawnSync(
    process.execPath,
    [BUILD_SCRIPT, '--skip-frontend', '--skip-tests', '--dest', tmpDest, '--clean', '--check'],
    { encoding: 'utf8' },
  );
  assert.equal(stageRes.status, 0, `${stageRes.stdout}\n${stageRes.stderr}`);
  for (const skillName of EXPECTED_SKILLS) {
    assert.equal(fs.existsSync(path.join(tmpDest, 'skills', skillName, 'SKILL.md')), true);
  }
});
