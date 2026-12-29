#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolveConfig, type HumanizerConfigInput } from './config.js';
import { loadConfigFile } from './config-node.js';
import { humanizeText } from './streamer.js';
import { suggestPuns } from './pun/index.js';

interface CliArgs {
  text?: string;
  file?: string;
  configPath?: string;
  seed?: number;
  rate?: number;
  json: boolean;
  puns: boolean;
  maxPuns?: number;
  view?: 'surface' | 'original' | 'both';
  showConfig: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = { json: false, puns: false, showConfig: false, help: false };
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`missing value for ${arg}`);
      return v;
    };
    switch (arg) {
      case '--text':
        out.text = next();
        break;
      case '--file':
        out.file = next();
        break;
      case '--config':
        out.configPath = next();
        break;
      case '--seed':
        out.seed = Number(next());
        break;
      case '--rate':
        out.rate = Number(next());
        break;
      case '--max-puns':
        out.maxPuns = Number(next());
        break;
      case '--view':
        out.view = next() as CliArgs['view'];
        break;
      case '--mode':
        next(); // only lookahead_text is provided by this output-side plugin; accepted for compatibility
        break;
      case '--json':
        out.json = true;
        break;
      case '--puns':
        out.puns = true;
        break;
      case '--show-config':
        out.showConfig = true;
        break;
      case '-h':
      case '--help':
        out.help = true;
        break;
      default:
        if (arg.startsWith('--')) throw new Error(`unknown option: ${arg}`);
        positional.push(arg);
    }
  }
  if (out.text === undefined && positional.length > 0) out.text = positional.join(' ');
  return out;
}

const HELP = `dsh-plugin-humanizer CLI

Usage:
  typo-humanizer --text "因为中心真正重要。" [options]
  typo-humanizer --file reply.txt [options]
  cat reply.txt | typo-humanizer [options]
  typo-humanizer --text "因为中心真正重要。" --puns [--max-puns 6]

Options:
  --text <text>         Text to humanize (or positional argument)
  --file <path>         Read text from a UTF-8 file
  --config <path>       JSON config file merged over defaults
  --seed <n>            Override config.seed
  --rate <n>            Override error_rate_per_100_chars
  --view <mode>         surface (default) | original | both
  --json                Print machine-readable {original,surface,errors} JSON
  --puns                Print homophone-pun suggestions instead of humanizing
  --max-puns <n>        Maximum pun suggestions (default 6)
  --show-config         Print the resolved config JSON and exit
  -h, --help            Show this help
`;

function readStdin(): string {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(HELP);
    return;
  }

  let input: HumanizerConfigInput = args.configPath ? loadConfigFile(args.configPath) : {};
  if (args.seed !== undefined) input = { ...input, seed: args.seed };
  if (args.rate !== undefined) input = { ...input, error_rate_per_100_chars: args.rate };
  const cfg = resolveConfig(input);

  if (args.showConfig) {
    process.stdout.write(`${JSON.stringify(cfg, null, 2)}\n`);
    return;
  }

  let text = args.text;
  if (text === undefined && args.file) text = readFileSync(args.file, 'utf8');
  if (text === undefined && !process.stdin.isTTY) text = readStdin();
  if (text === undefined) {
    process.stderr.write('error: no input text (use --text, --file, or stdin)\n');
    process.exitCode = 2;
    return;
  }

  if (args.puns) {
    const puns = suggestPuns(text, { maxPuns: args.maxPuns ?? 6 });
    if (args.json) {
      process.stdout.write(`${JSON.stringify({ puns }, null, 2)}\n`);
    } else if (puns.length === 0) {
      process.stdout.write('没有找到合适的谐音梗候选。\n');
    } else {
      for (const p of puns) process.stdout.write(`- [${p.kind}] ${p.explanation}\n`);
    }
    return;
  }

  const { surface, errors } = humanizeText(text, cfg);
  const view = args.view ?? cfg.default_view;
  if (view !== 'surface' && view !== 'original' && view !== 'both') {
    throw new Error(`--view must be surface, original or both (got ${view})`);
  }
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ original: text, surface, view, errors }, null, 2)}\n`);
    return;
  }
  const lines: string[] = [];
  if (view === 'original') {
    lines.push(`original: ${text}`);
  } else if (view === 'both') {
    lines.push(`original: ${text}`);
    lines.push(`surface: ${surface}`);
  } else {
    lines.push(`surface: ${surface}`);
  }
  lines.push(`errors (${errors.length}):`);
  errors.forEach((e, i) => {
    lines.push(
      `${i + 1}. ${e.target} -> ${e.surface} [${e.types.join('+')}] ${e.pinyin} ` +
        `rank ${e.theoretical_rank} -> ${e.click_rank} conf ${e.confidence} | ${e.reason}`,
    );
  });
  process.stdout.write(`${lines.join('\n')}\n`);
}

try {
  main();
} catch (err) {
  process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}
