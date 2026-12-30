#!/usr/bin/env node
/**
 * dsh-plugin-humanizer installer.
 *
 * One command to configure + build + mount the plugin into a DeepSeek Harness
 * (dsh) profile:
 *
 *   1. (optional) update config.json with --rate / --puns / --homophone-prob /
 *      --idiom-prob / --view / --seed (or answer the interactive prompts);
 *   2. rebuild (gen-data + tsc + client bundle) so the browser-side config is
 *      inlined from the same config.json;
 *   3. write an idempotent managed block into
 *      $DSH_HOME/profiles/<profile>/cordis.patch.yml that inserts the plugin
 *      row (`id: humanizer`, `name: file://.../lib/index.js`);
 *   4. verify with `dsh --profile <profile> --dump-config`.
 *
 * Usage:
 *   node scripts/install.mjs --profile web --rate 2.5 --puns on
 *   node scripts/install.mjs --profile web --interactive
 *   node scripts/install.mjs --profile web --uninstall
 *   node scripts/install.mjs --profile web --dry-run --json
 *
 * Flags:
 *   --profile <name>        dsh profile to patch (default: web)
 *   --rate <n>              error_rate_per_100_chars (error sites per 100 chars)
 *   --puns on|off           enable/disable the homophone_pun helper (puns_enabled)
 *   --homophone-prob <n>    share of error sites that become homophone / near-homophone errors (0..1)
 *   --idiom-prob <n>        gate for context-triggered idiom typos (0..1)
 *   --view surface|original default browser view
 *   --mode display|native   humanization mode: display-layer replacement (default, history stays clean)
 *                           or native model prompt/tool mode (typos written by the model itself)
 *   --seed <n>              deterministic seed
 *   --config <path>         config JSON to edit (default: <repo>/config.json)
 *   --dsh-home <path>       DSH_HOME (default: $DSH_HOME or ~/.dsh)
 *   --no-build              skip gen-data/tsc/esbuild
 *   --no-verify             skip `dsh --dump-config` check
 *   --dry-run               print what would change, write nothing
 *   --uninstall             remove the managed block from the profile patch
 *   --interactive           prompt for error probability and homophone judgement
 *   --json                  print a machine-readable summary
 *   --help                  show this help
 *
 * No third-party dependencies: YAML is written by hand (a single `- insert:`
 * sequence item), the managed block is delimited by comment markers.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BLOCK_START = '# >>> dsh-plugin-humanizer (managed by scripts/install.mjs) >>>';
const BLOCK_END = '# <<< dsh-plugin-humanizer <<<';
const BLOCK_RE = new RegExp(
  `^${BLOCK_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\r?\\n[\\s\\S]*?^${BLOCK_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\r?\\n?`,
  'm',
);

function usage() {
  const text = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  const m = text.match(/\/\*\*([\s\S]*?)\*\//);
  process.stdout.write(`${m ? m[1].replace(/^ \* ?/gm, '').trim() : 'dsh-plugin-humanizer installer'}\n`);
}

function fail(message) {
  process.stderr.write(`[humanizer-install] error: ${message}\n`);
  process.exitCode = 1;
}

function parseArgs(argv) {
  const out = { _: [] };
  const takesValue = new Set([
    '--profile',
    '--rate',
    '--puns',
    '--homophone-prob',
    '--idiom-prob',
    '--view',
    '--mode',
    '--seed',
    '--config',
    '--dsh-home',
  ]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const key = eq >= 0 ? arg.slice(0, eq) : arg;
      if (takesValue.has(key)) {
        const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
        if (value === undefined) throw new Error(`missing value for ${key}`);
        out[key.slice(2)] = value;
      } else if (eq >= 0) {
        out[key.slice(2)] = arg.slice(eq + 1);
      } else {
        out[arg.slice(2)] = true;
      }
    } else {
      out._.push(arg);
    }
  }
  return out;
}

function parseBool(value) {
  const v = String(value).toLowerCase();
  if (['on', 'true', '1', 'yes', 'y', 'enable', 'enabled'].includes(v)) return true;
  if (['off', 'false', '0', 'no', 'n', 'disable', 'disabled'].includes(v)) return false;
  throw new Error(`expected on/off, got "${value}"`);
}

function parseRate(value, flag) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${flag} must be a non-negative number, got "${value}"`);
  return n;
}

function parseProb(value, flag) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1) throw new Error(`${flag} must be within [0, 1], got "${value}"`);
  return n;
}

function parseMode(value) {
  const v = String(value).toLowerCase();
  if (v === 'display' || v === 'native') return v;
  throw new Error(`--mode must be display or native, got "${value}"`);
}

function run(command, args, opts = {}) {
  return spawnSync(command, args, {
    cwd: opts.cwd ?? root,
    stdio: opts.stdio ?? 'inherit',
    shell: process.platform === 'win32',
    encoding: 'utf8',
    env: { ...process.env, ...(opts.env ?? {}) },
  });
}

function readConfigFile(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    if (err && err.code === 'ENOENT') return {};
    throw new Error(`cannot read config ${path}: ${err.message}`);
  }
}

function resolveDshHome(args) {
  return resolve(args['dsh-home'] ?? process.env.DSH_HOME ?? join(homedir(), '.dsh'));
}

function listProfiles(dshHome) {
  const dir = join(dshHome, 'profiles');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== 'node_modules')
    .map((d) => d.name);
}

async function askInteractive(current, out = process.stdout) {
  let rl = null;
  let piped = null;
  if (process.stdin.isTTY) {
    rl = createInterface({ input: process.stdin, output: out });
  } else {
    // Piped answers (tests / agent stdin): read every line up front, because
    // readline can drop buffered lines between awaits on a non-TTY stream.
    piped = readFileSync(0, 'utf8').split(/\r?\n/);
  }
  const ask = (q, def) => {
    const prompt = `${q} [${def}] `;
    if (rl) {
      return rl
        .question(prompt)
        .then((a) => a.trim())
        .catch(() => '');
    }
    const line = piped.length > 0 ? piped.shift() : '';
    out.write(`${prompt}${line}\n`);
    return Promise.resolve(line.trim());
  };
  try {
    out.write('dsh-plugin-humanizer 配置向导（回车采用默认值）\n');
    const rateRaw = await ask(
      '每 100 个字的错字概率 error_rate_per_100_chars（0 关闭；1.2 轻度 / 2.5 标准 / 5 明显）',
      String(current.error_rate_per_100_chars),
    );
    const punsRaw = await ask(
      '是否启用谐音判断 homophone_pun（同音/近音谐音梗辅助与解释）？(y/n)',
      current.puns_enabled ? 'y' : 'n',
    );
    const homophoneRaw = await ask(
      '谐音/近音类错误占错误点的比例 homophone_prob（0~1，仅启用谐音判断时生效）',
      String(current.homophone_prob),
    );
    const modeRaw = await ask(
      '运行模式 mode：display = 展示层事后替换（不写历史，默认）；native = 模型按提示词自己写（会写进会话历史）',
      current.mode === 'native' ? 'native' : 'display',
    );
    const rate = parseRate(rateRaw === '' ? current.error_rate_per_100_chars : rateRaw, 'error_rate_per_100_chars');
    const puns = punsRaw === '' ? Boolean(current.puns_enabled) : parseBool(punsRaw);
    const homophone = parseProb(
      homophoneRaw === '' ? current.homophone_prob : homophoneRaw,
      'homophone_prob',
    );
    const mode = modeRaw === '' ? (current.mode === 'native' ? 'native' : 'display') : parseMode(modeRaw);
    return {
      error_rate_per_100_chars: rate,
      puns_enabled: puns,
      homophone_prob: puns ? homophone : 0,
      mode,
    };
  } finally {
    if (rl) rl.close();
  }
}

function yamlString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

function renderBlock(entryName, cfg) {
  const lines = [
    BLOCK_START,
    '- insert:',
    '    - id: humanizer',
    `      name: ${yamlString(entryName)}`,
    '      config:',
    `        enabled: ${cfg.enabled !== false ? 'true' : 'false'}`,
    `        seed: ${Number.isFinite(cfg.seed) ? Math.trunc(cfg.seed) : 42}`,
    `        error_rate_per_100_chars: ${Number(cfg.error_rate_per_100_chars ?? 2.5)}`,
    `        default_view: ${yamlString(cfg.default_view === 'original' ? 'original' : 'surface')}`,
    `        puns_enabled: ${cfg.puns_enabled !== false ? 'true' : 'false'}`,
    `        homophone_prob: ${Number(cfg.homophone_prob ?? 0.18)}`,
    `        idiom_typo_prob: ${Number(cfg.idiom_typo_prob ?? 0.35)}`,
    `        mode: ${yamlString(cfg.mode === 'native' ? 'native' : 'display')}`,
    BLOCK_END,
  ];
  return `${lines.join('\n')}\n`;
}

function stripBlock(text) {
  return text.replace(BLOCK_RE, '').replace(/^\s*\n/, '');
}

function applyBlock(existing, block) {
  let rest = stripBlock(existing ?? '');
  // A freshly created profile contains a bare `[]` (empty flow sequence).
  // Drop that line so the file stays a block sequence when we append an item.
  rest = rest
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '[]')
    .join('\n');
  rest = rest.replace(/\s+$/, '');
  return `${rest ? `${rest}\n\n` : ''}${block}`;
}

function removeBlock(existing) {
  const stripped = stripBlock(existing ?? '').replace(/\s+$/, '');
  const hasEntries = stripped
    .split(/\r?\n/)
    .some((line) => line.trim() !== '' && !line.trim().startsWith('#') && line.trim() !== '[]');
  if (!hasEntries) {
    const comments = stripped
      .split(/\r?\n/)
      .filter((line) => line.trim().startsWith('#'))
      .join('\n');
    return `${comments ? `${comments}\n` : ''}[]\n`;
  }
  return `${stripped}\n`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }
  if (args['json']) {
    // Keep stdout machine-readable: progress messages go to stderr.
  }
  const log = (msg) => {
    if (args.json) process.stderr.write(`${msg}\n`);
    else process.stdout.write(`${msg}\n`);
  };

  const repoRoot = root;
  const hostEntry = join(repoRoot, 'lib', 'index.js');
  const clientEntry = join(repoRoot, 'lib', 'client.js');
  const entryName = pathToFileURL(hostEntry).href;
  const configPath = resolve(repoRoot, args.config ?? 'config.json');
  const dshHome = resolveDshHome(args);
  const profile = String(args.profile ?? 'web');
  const profileDir = join(dshHome, 'profiles', profile);
  const patchFile = join(profileDir, 'cordis.patch.yml');

  if (!existsSync(profileDir)) {
    // Shipped profiles (web / desktop / dsh-tui / ...) self-initialize under
    // $DSH_HOME/profiles on first use; try that before failing.
    const init = run('dsh', ['--profile', profile, '--dump-config'], {
      stdio: 'pipe',
      env: { DSH_HOME: dshHome },
    });
    if ((init.status ?? 1) === 0 && existsSync(profileDir)) {
      log(`[humanizer-install] initialized profile "${profile}" under ${join(dshHome, 'profiles')}`);
    } else {
      const avail = listProfiles(dshHome);
      throw new Error(
        `dsh profile "${profile}" not found under ${join(dshHome, 'profiles')}; available: ${
          avail.length
            ? avail.join(', ')
            : '(none — init a shipped profile with `dsh --profile web --dump-config`, or a custom one with `dsh --profile <name> --from-default-profile web --dump-config`)'
        }`,
      );
    }
  }

  const current = readConfigFile(configPath);
  const managedBefore = {
    enabled: current.enabled !== false,
    seed: current.seed ?? 42,
    error_rate_per_100_chars: current.error_rate_per_100_chars ?? 2.5,
    default_view: current.default_view === 'original' ? 'original' : 'surface',
    puns_enabled: current.puns_enabled !== false,
    homophone_prob: current.homophone_prob ?? 0.18,
    idiom_typo_prob: current.idiom_typo_prob ?? 0.35,
    mode: current.mode === 'native' ? 'native' : 'display',
  };

  let updated = { ...current };
  let changedConfig = false;
  const applyField = (key, value) => {
    if (JSON.stringify(updated[key]) !== JSON.stringify(value)) {
      updated[key] = value;
      changedConfig = true;
    }
  };

  if (!args.uninstall) {
    if (args.rate !== undefined) applyField('error_rate_per_100_chars', parseRate(args.rate, '--rate'));
    if (args.puns !== undefined) {
      const enabled = parseBool(args.puns);
      applyField('puns_enabled', enabled);
      if (!enabled) applyField('homophone_prob', 0);
    }
    if (args['homophone-prob'] !== undefined) {
      applyField('homophone_prob', parseProb(args['homophone-prob'], '--homophone-prob'));
    }
    if (args['idiom-prob'] !== undefined) {
      applyField('idiom_typo_prob', parseProb(args['idiom-prob'], '--idiom-prob'));
    }
    if (args.view !== undefined) {
      if (!['surface', 'original'].includes(args.view)) throw new Error('--view must be surface or original');
      applyField('default_view', args.view);
    }
    if (args.mode !== undefined) {
      applyField('mode', parseMode(args.mode));
    }
    if (args.seed !== undefined) {
      const seed = Number(args.seed);
      if (!Number.isFinite(seed)) throw new Error(`--seed must be a finite number, got "${args.seed}"`);
      applyField('seed', Math.trunc(seed));
    }
  }

  const summary = {
    ok: true,
    repoRoot,
    profile,
    dshHome,
    patchFile,
    configFile: configPath,
    dryRun: Boolean(args['dry-run']),
    entry: entryName,
    config: null,
    configChanged: false,
    patchChanged: false,
    built: false,
    verified: false,
    uninstalled: Boolean(args.uninstall),
  };

  async function runAll() {
    if (args['dry-run']) {
      log('[humanizer-install] dry-run: no files will be written');
    }
    if (args.uninstall) {
      const existing = existsSync(patchFile) ? readFileSync(patchFile, 'utf8') : '';
      if (!existing.includes(BLOCK_START)) {
        log(`[humanizer-install] no managed block found in ${patchFile}; nothing to remove`);
        summary.patchChanged = false;
      } else {
        const next = removeBlock(existing);
        summary.patchChanged = true;
        if (!args['dry-run']) writeFileSync(patchFile, next, 'utf8');
        log(`[humanizer-install] removed managed block from ${patchFile}`);
      }
      summary.ok = true;
      if (args.json) process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
      return;
    }

    // 1) Interactive prompts (optional) — asked before touching any file.
    if (args.interactive) {
      const answers = await askInteractive(
        {
          error_rate_per_100_chars: updated.error_rate_per_100_chars ?? 2.5,
          puns_enabled: updated.puns_enabled !== false,
          homophone_prob: updated.homophone_prob ?? 0.18,
          mode: updated.mode === 'native' ? 'native' : 'display',
        },
        args.json ? process.stderr : process.stdout,
      );
      for (const [k, v] of Object.entries(answers)) applyField(k, v);
    }

    // 2) Write config.json (build-time source of truth for the browser bundle).
    const managed = {
      enabled: updated.enabled !== false,
      seed: updated.seed ?? 42,
      error_rate_per_100_chars: updated.error_rate_per_100_chars ?? 2.5,
      default_view: updated.default_view === 'original' ? 'original' : 'surface',
      puns_enabled: updated.puns_enabled !== false,
      homophone_prob: updated.homophone_prob ?? 0.18,
      idiom_typo_prob: updated.idiom_typo_prob ?? 0.35,
      mode: updated.mode === 'native' ? 'native' : 'display',
    };
    summary.config = managed;
    summary.configChanged = changedConfig;
    if (changedConfig) {
      if (!args['dry-run']) writeFileSync(configPath, `${JSON.stringify(updated, null, 2)}\n`, 'utf8');
      log(`[humanizer-install] updated ${configPath}`);
    } else {
      log('[humanizer-install] config unchanged');
    }

    // 3) Build (host tsc + browser bundle with inlined config).
    const missingArtifacts = !existsSync(hostEntry) || !existsSync(clientEntry);
    if (args['no-build']) {
      if (missingArtifacts) throw new Error('lib/index.js or lib/client.js is missing; run without --no-build');
    } else if (args['dry-run']) {
      log('[humanizer-install] dry-run: would run build (gen-data -> tsc -> esbuild)');
    } else {
      log('[humanizer-install] building (gen-data -> tsc -> esbuild)...');
      const defaultConfig = resolve(repoRoot, 'config.json');
      // In --json mode keep stdout clean: forward build output to stderr.
      const buildRun = (cmd, argv) => {
        const r = run(cmd, argv, args.json ? { stdio: 'pipe' } : {});
        if (args.json) {
          if (r.stdout) process.stderr.write(r.stdout);
          if (r.stderr) process.stderr.write(r.stderr);
        }
        return r;
      };
      let status = 0;
      if (configPath === defaultConfig) {
        status = buildRun('npm', ['run', 'build']).status ?? 1;
      } else {
        const gen = buildRun(process.execPath, [join(repoRoot, 'scripts/gen-data.mjs'), '--config', configPath]);
        if ((gen.status ?? 1) !== 0) status = gen.status ?? 1;
        if (status === 0) {
          const tsc = buildRun('npx', ['tsc', '-p', 'tsconfig.json']);
          status = tsc.status ?? 1;
        }
        if (status === 0) {
          const client = buildRun(process.execPath, [
            join(repoRoot, 'scripts/build-client.mjs'),
            '--config',
            configPath,
          ]);
          status = client.status ?? 1;
        }
      }
      if (status !== 0) throw new Error(`build failed with exit code ${status}`);
      summary.built = true;
      log('[humanizer-install] build ok');
    }

    // 4) Write the managed patch block into the profile.
    const existing = existsSync(patchFile) ? readFileSync(patchFile, 'utf8') : '';
    const block = renderBlock(entryName, managed);
    const next = applyBlock(existing, block);
    const patchChanged = next !== existing;
    summary.patchChanged = patchChanged;
    if (!patchChanged) {
      log('[humanizer-install] profile patch already up to date');
    } else if (args['dry-run']) {
      log(`[humanizer-install] dry-run: would write managed block to ${patchFile}`);
    } else {
      writeFileSync(patchFile, next, 'utf8');
      log(`[humanizer-install] wrote managed block to ${patchFile}`);
    }

    // 5) Verify via dsh --dump-config.
    if (args['dry-run']) {
      summary.verified = false;
    } else if (args['no-verify']) {
      summary.verified = false;
    } else {
      const res = run('dsh', ['--profile', profile, '--dump-config'], {
        stdio: 'pipe',
        env: { DSH_HOME: dshHome },
      });
      const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
      if ((res.status ?? 1) !== 0) {
        throw new Error(
          `dsh --profile ${profile} --dump-config failed (exit ${res.status}).\n${combined.trim().slice(-800)}`,
        );
      }
      if (!combined.includes('humanizer')) {
        throw new Error(`dsh --dump-config did not include the humanizer entry.\n${combined.trim().slice(-800)}`);
      }
      summary.verified = true;
      log(`[humanizer-install] verified: humanizer is mounted in profile "${profile}"`);
    }

    if (args.json) {
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    } else {
      log('');
      log('完成。下一步：');
      log(`  1) 启动/重启 dsh：dsh ${profile === 'web' ? 'web' : `--profile ${profile}`}`);
      log('  2) 打开 dsh Web 界面，每条助手回复顶部会出现「转化文 | 原文」切换条。');
      if (managed.mode === 'native') {
        log('     （native 模式：模型会按系统提示词自己写错字，展示层不再二次替换；错字会写进会话历史）');
      }
      log(`  3) 回滚：node scripts/install.mjs --profile ${profile} --uninstall`);
    }
  }

  return runAll().catch((err) => {
    fail(err.message);
    if (args.json) {
      summary.ok = false;
      summary.error = err.message;
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    }
  });
}

try {
  await main();
} catch (err) {
  fail(err.message);
  if (process.argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: err.message }, null, 2)}\n`);
  }
}
