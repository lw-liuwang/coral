import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
if (args.length > 1 || (args[0] && !/^--cases=[1-9]\d*$/.test(args[0]))) {
  throw new Error('Usage: npm run test:properties -- --cases=100');
}
process.env.CORAL_PROPERTY_CASES = args[0]?.slice('--cases='.length) ?? '100';

function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run(['scripts/rust.mjs', 'test']);
const properties = readdirSync(resolve(root, 'tests')).filter(name => name.endsWith('.property.test.ts')).sort();
if (properties.length) run(['--import', 'tsx', '--test', ...properties.map(name => 'tests/' + name)]);
