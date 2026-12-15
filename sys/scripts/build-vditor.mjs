import { build } from 'esbuild';
import less from 'less';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const vendor = resolve(root, 'vendor/vditor');
const require = createRequire(import.meta.url);

export function patchVditorLute(source) {
  const expected = '53b61b051a3dfd9ee5a5010c873233679e139d8e62c49da08b4c2f2c195587cb';
  const actual = createHash('sha256').update(source).digest('hex');
  if (actual !== expected) throw new Error(`Unexpected Vditor Lute source: ${actual}`);
  const traversal = 'c=a.FirstChild;while(true){if(!(!(BI.nil===c))){break;}b.removeWbr(c);c=c.NextSibling;}';
  const offset = source.indexOf(traversal);
  if (offset < 0 || source.indexOf(traversal, offset + traversal.length) !== -1) {
    throw new Error('Expected exactly one Lute removeWbr traversal');
  }
  return source.replace(traversal, 'b.removeWbr(a.FirstChild);');
}

export async function buildVditor(outputDirectory) {
  const output = resolve(outputDirectory, 'vditor');
  await rm(output, { recursive: true, force: true });
  await mkdir(output, { recursive: true });
  await build({
    absWorkingDir: root,
    entryPoints: [resolve(vendor, 'src/index.ts')],
    outfile: resolve(output, 'index.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    tsconfigRaw: { compilerOptions: { useDefineForClassFields: false } },
    minify: true,
    legalComments: 'none',
    define: { VDITOR_VERSION: JSON.stringify('4.0.1-coral') },
    plugins: [{
      name: 'vditor-less',
      setup(context) {
        context.onLoad({ filter: /\.less$/ }, async ({ path }) => {
          const source = await readFile(path, 'utf8');
          const { css } = await less.render(source, { filename: path });
          return { contents: css, loader: 'css', resolveDir: dirname(path) };
        });
      },
    }],
  });
  await cp(resolve(vendor, 'resources'), resolve(output, 'dist'), { recursive: true });
  const lutePath = resolve(output, 'dist/js/lute/lute.min.js');
  await writeFile(lutePath, patchVditorLute(await readFile(lutePath, 'utf8')));
  const notices = await Promise.all([
    readFile(resolve(vendor, 'LICENSE'), 'utf8'),
    readFile(resolve(vendor, 'LUTE_THIRD_PARTY_NOTICES.txt'), 'utf8'),
    readFile(resolve(vendor, 'resources/js/highlight.js/LICENSE'), 'utf8'),
    readFile(resolve(dirname(require.resolve('diff-match-patch/package.json')), 'LICENSE'), 'utf8'),
  ]);
  await writeFile(resolve(output, 'THIRD_PARTY_NOTICES.txt'), notices.join('\n\n'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await buildVditor(process.argv[2] ?? resolve(root, 'internal/assets/web'));
}
