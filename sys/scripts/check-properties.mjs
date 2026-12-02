import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
if (args.some(arg => !arg.startsWith('--fuzztime=')) || args.length > 1) {
  throw new Error('Usage: npm run test:properties -- --fuzztime=100x (or 5s)');
}
const duration = args[0]?.slice('--fuzztime='.length) ?? '100x';
if (!/^[1-9]\d*(?:x|ms|s|m)$/.test(duration)) throw new Error('fuzztime must be a positive count or duration, such as 100x or 5s');

function run(args) {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run(['scripts/go.mjs', 'test', './...']);
const listing = spawnSync(process.execPath, ['scripts/go.mjs', 'test', './...', '-list', '^Fuzz', '-json'], { cwd: root, encoding: 'utf8', windowsHide: true });
if (listing.error) throw listing.error;
if (listing.status !== 0) throw new Error(listing.stderr || listing.stdout);
const targets = listing.stdout.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
  .filter(event => event.Action === 'output' && /^Fuzz\w+\n$/.test(event.Output))
  .map(event => ({ name: event.Output.trim(), package: event.Package }));
if (!targets.length) throw new Error('No native property targets were discovered');
for (const target of targets) {
  console.log(`Checking ${target.package}/${target.name} (${duration})`);
  run(['scripts/go.mjs', 'test', target.package, '-run=^$', `-fuzz=^${target.name}$`, `-fuzztime=${duration}`, '-parallel=1']);
}
const properties = readdirSync(resolve(root, 'tests')).filter(name => name.endsWith('.property.test.ts')).sort();
if (properties.length) run(['--import', 'tsx', '--test', ...properties.map(name => 'tests/' + name)]);
