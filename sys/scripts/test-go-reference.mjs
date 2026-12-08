import { spawnSync } from 'node:child_process';
import { cpSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const reference = resolve(root, 'tests/go-reference');
cpSync(resolve(root, 'internal/assets/web'), resolve(reference, 'internal/assets/web'), { recursive: true });
const result = spawnSync(process.env.CORAL_GO || 'go', ['test', './...'], { cwd: reference, env: { ...process.env, CGO_ENABLED: '0' }, stdio: 'inherit', windowsHide: true });
if (result.error) console.error(`The optional Go reference checks need Go 1.26+. ${result.error.message}`);
process.exit(result.status ?? 1);
