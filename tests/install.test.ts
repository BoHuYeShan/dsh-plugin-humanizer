import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const installScript = join(root, 'scripts', 'install.mjs');
const repoConfig = readFileSync(join(root, 'config.json'), 'utf8');

const PATCH_HEADER = [
  '# Your patch layer for this dsh profile, applied after every bundle layer:',
  '# a top-level YAML array of loader patch entries.',
].join('\n');

/** Create an isolated DSH_HOME with one fresh `web` profile and a temp config copy. */
function makeSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'humanizer-install-'));
  const dshHome = join(dir, 'dsh');
  const profileDir = join(dshHome, 'profiles', 'web');
  mkdirSync(profileDir, { recursive: true });
  const patchFile = join(profileDir, 'cordis.patch.yml');
  writeFileSync(patchFile, `${PATCH_HEADER}\n[]\n`, 'utf8');
  const configPath = join(dir, 'config.json');
  writeFileSync(configPath, repoConfig, 'utf8');
  return { dir, dshHome, patchFile, configPath };
}

function baseArgs(sandbox, extra: string[] = []) {
  return [
    installScript,
    '--profile',
    'web',
    '--dsh-home',
    sandbox.dshHome,
    '--config',
    sandbox.configPath,
    '--no-build',
    '--no-verify',
    '--json',
    ...extra,
  ];
}

function runInstaller(sandbox, extra: string[] = [], input?: string) {
  return spawnSync(process.execPath, baseArgs(sandbox, extra), {
    cwd: root,
    encoding: 'utf8',
    input,
    env: { ...process.env },
  });
}

function installJson(sandbox, extra: string[] = [], input?: string) {
  const res = runInstaller(sandbox, extra, input);
  assert.equal(res.status, 0, `installer failed: ${res.stderr}\n${res.stdout}`);
  return JSON.parse(res.stdout.trim());
}

function withSandbox(fn: (sandbox: ReturnType<typeof makeSandbox>) => void) {
  const sandbox = makeSandbox();
  try {
    fn(sandbox);
  } finally {
    rmSync(sandbox.dir, { recursive: true, force: true });
  }
}

test('installer updates config, writes managed patch block, and keeps the file a YAML sequence', () => {
  withSandbox((sandbox) => {
    const summary = installJson(sandbox, ['--rate', '3', '--puns', 'off', '--view', 'original']);
    assert.equal(summary.ok, true);
    assert.equal(summary.config.error_rate_per_100_chars, 3);
    assert.equal(summary.config.puns_enabled, false);
    assert.equal(summary.config.homophone_prob, 0);
    assert.equal(summary.config.default_view, 'original');
    assert.equal(summary.configChanged, true);
    assert.equal(summary.patchChanged, true);

    const cfg = JSON.parse(readFileSync(sandbox.configPath, 'utf8'));
    assert.equal(cfg.error_rate_per_100_chars, 3);
    assert.equal(cfg.puns_enabled, false);
    assert.equal(cfg.homophone_prob, 0);
    assert.equal(cfg.default_view, 'original');
    // Unmanaged keys survive the rewrite.
    assert.equal(cfg.seed, 42);
    assert.equal(cfg.idiom_typo_prob, 0.35);

    const patch = readFileSync(sandbox.patchFile, 'utf8');
    assert.match(patch, /id: humanizer/);
    assert.match(patch, /name: 'file:\/\/\/.*lib\/index\.js'/);
    assert.match(patch, /error_rate_per_100_chars: 3/);
    assert.match(patch, /puns_enabled: false/);
    assert.match(patch, /homophone_prob: 0/);
    assert.match(patch, /default_view: 'original'/);
    assert.match(patch, /# >>> dsh-plugin-humanizer/);
    assert.match(patch, /# <<< dsh-plugin-humanizer/);
    // The fresh-profile `[]` placeholder must be replaced, otherwise YAML breaks.
    assert.equal(
      patch.split(/\r?\n/).some((line) => line.trim() === '[]'),
      false,
      'bare [] placeholder should be removed once a block item is appended',
    );
    assert.equal(patch.match(/id: humanizer/g)?.length, 1);
  });
});

test('installer is idempotent and replaces (not duplicates) the managed block', () => {
  withSandbox((sandbox) => {
    installJson(sandbox, ['--rate', '5', '--puns', 'on', '--homophone-prob', '0.3']);

    const second = installJson(sandbox, ['--rate', '5', '--puns', 'on', '--homophone-prob', '0.3']);
    assert.equal(second.configChanged, false);
    assert.equal(second.patchChanged, false);
    assert.equal(readFileSync(sandbox.patchFile, 'utf8').match(/id: humanizer/g)?.length, 1);

    const third = installJson(sandbox, ['--rate', '1.2']);
    assert.equal(third.patchChanged, true);
    assert.equal(third.config.error_rate_per_100_chars, 1.2);
    // homophone_prob persists when only --rate changes.
    assert.equal(third.config.homophone_prob, 0.3);
    const patch = readFileSync(sandbox.patchFile, 'utf8');
    assert.equal(patch.match(/id: humanizer/g)?.length, 1);
    assert.match(patch, /error_rate_per_100_chars: 1\.2/);
    assert.doesNotMatch(patch, /error_rate_per_100_chars: 5/);
  });
});

test('installer preserves other entries in cordis.patch.yml', () => {
  withSandbox((sandbox) => {
    writeFileSync(
      sandbox.patchFile,
      `${PATCH_HEADER}\n- id: keep-me\n  name: some-other-plugin\n  config:\n    enabled: true\n`,
      'utf8',
    );
    installJson(sandbox, ['--rate', '2.5', '--puns', 'on']);
    let patch = readFileSync(sandbox.patchFile, 'utf8');
    assert.match(patch, /- id: keep-me/);
    assert.match(patch, /some-other-plugin/);
    assert.equal(patch.match(/id: humanizer/g)?.length, 1);

    // Updating the humanizer block must keep the foreign entry too.
    installJson(sandbox, ['--rate', '4']);
    patch = readFileSync(sandbox.patchFile, 'utf8');
    assert.match(patch, /- id: keep-me/);
    assert.equal(patch.match(/id: humanizer/g)?.length, 1);

    // Uninstall removes only the managed block.
    const removed = installJson(sandbox, ['--uninstall']);
    assert.equal(removed.uninstalled, true);
    patch = readFileSync(sandbox.patchFile, 'utf8');
    assert.doesNotMatch(patch, /humanizer/);
    assert.match(patch, /- id: keep-me/);
  });
});

test('uninstall restores an empty profile patch to a bare [] sequence', () => {
  withSandbox((sandbox) => {
    installJson(sandbox, ['--rate', '2.5', '--puns', 'on']);
    const removed = installJson(sandbox, ['--uninstall']);
    assert.equal(removed.ok, true);
    assert.equal(removed.patchChanged, true);
    const patch = readFileSync(sandbox.patchFile, 'utf8');
    assert.doesNotMatch(patch, /humanizer/);
    assert.equal(
      patch.split(/\r?\n/).some((line) => line.trim() === '[]'),
      true,
      'empty patch layer should be valid YAML ([]) after uninstall',
    );
  });
});

test('dry-run reports changes without writing config or patch', () => {
  withSandbox((sandbox) => {
    const patchBefore = readFileSync(sandbox.patchFile, 'utf8');
    const summary = installJson(sandbox, ['--rate', '4', '--puns', 'off', '--dry-run']);
    assert.equal(summary.dryRun, true);
    assert.equal(summary.configChanged, true);
    assert.equal(summary.patchChanged, true);
    assert.equal(readFileSync(sandbox.patchFile, 'utf8'), patchBefore);
    const cfg = JSON.parse(readFileSync(sandbox.configPath, 'utf8'));
    assert.equal(cfg.error_rate_per_100_chars, 2.5);
    assert.equal(cfg.puns_enabled, true);
  });
});

test('interactive mode asks for error probability and homophone judgement', () => {
  withSandbox((sandbox) => {
    const res = runInstaller(sandbox, ['--interactive'], '4.5\ny\n0.25\nnative\n');
    assert.equal(res.status, 0, res.stderr);
    const summary = JSON.parse(res.stdout.trim());
    assert.equal(summary.config.error_rate_per_100_chars, 4.5);
    assert.equal(summary.config.puns_enabled, true);
    assert.equal(summary.config.homophone_prob, 0.25);
    assert.equal(summary.config.mode, 'native');
    const cfg = JSON.parse(readFileSync(sandbox.configPath, 'utf8'));
    assert.equal(cfg.error_rate_per_100_chars, 4.5);
    assert.equal(cfg.puns_enabled, true);
    assert.equal(cfg.homophone_prob, 0.25);
    assert.equal(cfg.mode, 'native');
    // Progress / prompts must not pollute stdout in --json mode.
    assert.match(res.stderr, /错字概率/);
    assert.match(res.stderr, /谐音判断/);
  });
});

test('installer --mode native writes mode into config and the managed patch block', () => {
  withSandbox((sandbox) => {
    const summary = installJson(sandbox, ['--rate', '2.5', '--puns', 'on', '--mode', 'native']);
    assert.equal(summary.config.mode, 'native');
    assert.equal(JSON.parse(readFileSync(sandbox.configPath, 'utf8')).mode, 'native');
    const patch = readFileSync(sandbox.patchFile, 'utf8');
    assert.match(patch, /mode: 'native'/);

    const bad = runInstaller(sandbox, ['--mode', 'bogus']);
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /--mode must be display or native/);
  });
});

test('interactive mode with empty answers keeps defaults and disabling puns zeroes homophone_prob', () => {
  withSandbox((sandbox) => {
    const res = runInstaller(sandbox, ['--interactive'], '\nn\n\n');
    assert.equal(res.status, 0, res.stderr);
    const summary = JSON.parse(res.stdout.trim());
    assert.equal(summary.config.error_rate_per_100_chars, 2.5);
    assert.equal(summary.config.puns_enabled, false);
    assert.equal(summary.config.homophone_prob, 0);
  });
});

test('missing profile fails with a helpful error and machine-readable summary', () => {
  withSandbox((sandbox) => {
    const res = spawnSync(
      process.execPath,
      [
        installScript,
        '--profile',
        'nope',
        '--dsh-home',
        sandbox.dshHome,
        '--config',
        sandbox.configPath,
        '--no-build',
        '--no-verify',
        '--json',
      ],
      { cwd: root, encoding: 'utf8' },
    );
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /profile "nope" not found/);
    assert.match(res.stderr, /available: web/);
    const summary = JSON.parse(res.stdout.trim());
    assert.equal(summary.ok, false);
    assert.match(summary.error, /profile "nope" not found/);
  });
});

test('AGENTS.md and README expose the agent deployment flow and install commands', () => {
  const agentsPath = join(root, 'AGENTS.md');
  assert.equal(existsSync(agentsPath), true, 'AGENTS.md should exist at repo root');
  const agents = readFileSync(agentsPath, 'utf8');
  for (const needle of [
    'scripts/install.mjs',
    'error_rate_per_100_chars',
    'homophone_pun',
    'homophone_prob',
    '--puns',
    '--rate',
    '--uninstall',
    '向用户提问',
    'dsh --profile',
    'llm/stream',
  ]) {
    assert.ok(agents.includes(needle), `AGENTS.md should mention ${needle}`);
  }

  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  for (const needle of [
    'AGENTS.md',
    'CHANGELOG.md',
    './LICENSE',
    'scripts/install.mjs --profile web --rate 2.5 --puns on',
    'scripts/install.mjs --profile web --interactive',
    '复制给 Agent',
    'scripts/install.mjs --profile <name> --uninstall',
  ]) {
    assert.ok(readme.includes(needle), `README.md should contain ${needle}`);
  }

  // Licensing / changelog completeness.
  const license = readFileSync(join(root, 'LICENSE'), 'utf8');
  assert.match(license, /^MIT License/);
  assert.match(license, /Copyright \(c\) 2026/);
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.license, 'MIT');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('LICENSE'));
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('AGENTS.md'));
  const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  assert.match(changelog, /0\.3\.0/);
});
