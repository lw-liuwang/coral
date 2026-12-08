import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const cargo = process.env.CORAL_CARGO || 'cargo';
const args = process.argv.slice(2);
const building = args[0] === 'build';
if (!args.length) throw new Error('A Cargo command is required');
if (building) args.push('--release', '--locked');
else if (['test', 'check', 'clippy'].includes(args[0])) args.push('--locked');
const result = spawnSync(cargo, args, { stdio: 'inherit', env: process.env, windowsHide: true });
if (result.error) console.error(`Cannot run Cargo. Install Rust 1.89+ or set CORAL_CARGO. ${result.error.message}`);
if (result.status !== 0) process.exit(result.status ?? 1);
if (building) {
  const metadata = spawnSync(cargo, ['metadata', '--no-deps', '--locked', '--format-version', '1'], { encoding: 'utf8', env: process.env, windowsHide: true });
  if (metadata.error) throw metadata.error;
  if (metadata.status !== 0) throw new Error(metadata.stderr);
  const directory = JSON.parse(metadata.stdout).target_directory;
  const target = process.env.CARGO_BUILD_TARGET;
  const filename = (target ? target.includes('-windows-') : process.platform === 'win32') ? 'coral.exe' : 'coral';
  mkdirSync('dist', { recursive: true });
  const temporary = join('dist', `.${filename}-${process.pid}.tmp`);
  try {
    copyFileSync(join(directory, ...(target ? [target] : []), 'release', filename), temporary);
    renameSync(temporary, join('dist', filename));
  } finally {
    rmSync(temporary, { force: true });
  }
}
