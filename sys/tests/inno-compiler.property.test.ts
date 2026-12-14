import assert from 'node:assert/strict';
import childProcess, { type SpawnSyncReturns } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectInnoCompiler } from '../scripts/inno-compiler.mjs';

const systemRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const compiler = join(systemRoot, 'fixtures', 'ISCC.exe');

function compilerResult(stdout: string, stderr = '', status: number | null = 0): SpawnSyncReturns<string> {
  return { pid: 1, output: [null, stdout, stderr], stdout, stderr, status, signal: status === null ? 'SIGTERM' : null };
}

function withCompiler(result: SpawnSyncReturns<string>, run: () => void) {
  const original = childProcess.spawnSync;
  let calls = 0;
  childProcess.spawnSync = ((command: string, parameters: string[]) => {
    calls++;
    assert.equal(command, compiler);
    assert.deepEqual(parameters, ['/O-', join(systemRoot, 'packaging/windows/toolchain.iss')]);
    return result;
  }) as typeof childProcess.spawnSync;
  syncBuiltinESMExports();
  try {
    run();
    assert.equal(calls, 1);
  } finally {
    childProcess.spawnSync = original;
    syncBuiltinESMExports();
  }
}

test('the build probe identifies the engine rather than the file or help version', () => {
  const output = 'ISCC.exe ProductVersion: 6.7.0.0\r\nCompiler engine version: Inno Setup 6.7.1\r\n';
  withCompiler(compilerResult(output), () => assert.equal(inspectInnoCompiler(compiler, systemRoot), '6.7.1'));
  const help = 'Inno Setup 6 Command-Line Compiler\r\nUsage: iscc [options] scriptfile\r\n';
  withCompiler(compilerResult(help), () => assert.throws(() => inspectInnoCompiler(compiler, systemRoot), /Cannot identify/));
});

test('generated successful probes return the engine token across line endings and unrelated versions', () => {
  for (let seed = 0; seed < 64; seed++) {
    const version = `${seed % 13}.${(seed * 7) % 19}.${(seed * 11) % 101}`;
    for (const newline of ['\n', '\r\n', '\r']) {
      const output = ['ISCC.exe ProductVersion: 99.98.97.96', 'Copyright 1997-2026',
        'Compiler engine version: Inno Setup ' + version, 'Preprocessing', 'Compile completed.'].join(newline);
      withCompiler(compilerResult(output), () => assert.equal(inspectInnoCompiler(compiler, systemRoot), version, `seed=${seed}`));
    }
  }
});

test('every failed probe rejects even when its output contains a valid engine version', () => {
  for (let seed = 1; seed <= 16; seed++) {
    const banner = `Compiler engine version: Inno Setup 6.7.${seed}\n`;
    const diagnostic = `Cannot compile probe: error ${seed}`;
    for (const status of [1, 2, 3, 255, null]) {
      for (const stderr of ['', diagnostic]) {
        withCompiler(compilerResult(banner + diagnostic, stderr, status), () => {
          assert.throws(() => inspectInnoCompiler(compiler, systemRoot), error => {
            assert(error instanceof Error);
            assert(error.message.startsWith(compiler + ' failed: '));
            assert(error.message.includes(diagnostic));
            return true;
          });
        });
      }
    }
  }
});

test('launch failures preserve their error and successful output needs an engine banner', () => {
  const missing = Object.assign(new Error('spawn ISCC ENOENT'), { code: 'ENOENT' });
  for (const status of [0, 1, null]) {
    const result = { ...compilerResult('Compiler engine version: Inno Setup 6.7.1\n', '', status), error: missing };
    withCompiler(result, () => assert.throws(() => inspectInnoCompiler(compiler, systemRoot), error => error === missing));
  }
  for (const output of ['', '6.7.1', 'Inno Setup 6.7.1', 'ProductVersion: 6.7.1.0', 'Compile completed.']) {
    withCompiler(compilerResult(output), () => assert.throws(() => inspectInnoCompiler(compiler, systemRoot), /Cannot identify/));
  }
});
