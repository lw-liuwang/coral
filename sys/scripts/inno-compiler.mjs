import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

export function inspectInnoCompiler(compiler, systemRoot) {
  const result = spawnSync(compiler, ['/O-', join(systemRoot, 'packaging/windows/toolchain.iss')], {
    cwd: systemRoot, env: process.env, encoding: 'utf8', windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${compiler} failed: ${result.stderr || result.stdout || result.status}`);
  const version = /Compiler engine version: Inno Setup ([\d.]+)/.exec((result.stdout || '').trim())?.[1];
  if (!version) throw new Error('Cannot identify the Inno Setup compiler version');
  return version;
}
