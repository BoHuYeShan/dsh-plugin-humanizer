import { readFileSync } from 'node:fs';
import { resolveConfig, type HumanizerConfig, type HumanizerConfigInput } from './config.js';

/** Load a JSON config file and resolve it over defaults (Node-only helper). */
export function loadConfigFile(path: string): HumanizerConfig {
  const raw = readFileSync(path, 'utf8');
  return resolveConfig(JSON.parse(raw) as HumanizerConfigInput);
}
