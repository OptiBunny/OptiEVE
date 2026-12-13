import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { build } from 'vite';
import tailwind from '@tailwindcss/postcss';
import { callbackUrl } from './loopback.mjs';
import { website } from './runtime.mjs';

const root = realpathSync(join(import.meta.dirname, '..'));
const output = process.argv[2];
if (!output || !isAbsolute(output) || resolve(output) !== output || !basename(output)) {
  throw new Error('Supply the absolute path of a new output directory.');
}
const app = join(realpathSync(dirname(output)), basename(output));
const fromRoot = relative(root, app);
if (!(isAbsolute(fromRoot) || fromRoot.startsWith('..' + sep))) throw new Error('Build outside the source directory.');
mkdirSync(app);
const ui = join(app, 'ui');
const shared = { configFile: false, envDir: false, publicDir: false, mode: 'production' };
const settings = {
  sourcemap: false, emptyOutDir: false, license: { fileName: 'licenses.md' },
  reportCompressedSize: false, modulePreload: false,
};
await build({
  ...shared, root: import.meta.dirname,
  oxc: { jsx: { runtime: 'automatic' } },
  resolve: { alias: {
    'next/dynamic': join(import.meta.dirname, 'dynamic.jsx'),
    'next/link': join(import.meta.dirname, 'link.jsx'),
  } },
  // Keep the scanner out of unrelated working directories and test fixtures.
  css: { postcss: { plugins: [tailwind({base: join(root, 'app')})] } },
  build: {
    ...settings, outDir: ui, target: 'chrome140', cssCodeSplit: false,
    rolldownOptions: { output: {
      codeSplitting: false, entryFileNames: 'renderer.js', assetFileNames: '[name][extname]',
    } },
  },
});
// Bind the renderer to this build. A partial extraction or a mixture of
// two builds should fail before opening the user's profile.
const uiDigests = Object.fromEntries(['index.html', 'renderer.js', 'style.css'].map(name => [
  name, createHash('sha256').update(readFileSync(join(ui, name))).digest('hex'),
]));
await build({
  ...shared, root, ssr: {noExternal: true},
  define: {
    __OPTIEVE_DESKTOP__: JSON.stringify({callbackUrl, website}),
    'import.meta.uiDigests': JSON.stringify(uiDigests),
  },
  resolve: { alias: { 'cloudflare:workers': join(import.meta.dirname, 'runtime.mjs') } },
  build: {
    ...settings, outDir: app, target: 'node24', ssr: join(import.meta.dirname, 'main.mjs'),
    emitAssets: true, minify: false,
    rolldownOptions: {
      external: ['electron', /^node:/],
      output: { codeSplitting: false, entryFileNames: 'main.mjs' },
    },
  },
});
const notices = [ui, app].map(dir => {
  const path = join(dir, 'licenses.md');
  const content = readFileSync(path, 'utf8');
  unlinkSync(path);
  return content;
});
notices.push(readFileSync(join(root, 'node_modules/tailwindcss/LICENSE'), 'utf8'));
writeFileSync(join(app, 'notices.txt'), notices.join('\n\n'));
writeFileSync(join(app, 'package.json'), JSON.stringify({
  name: 'optieve-desktop', productName: 'OptiEVE Desktop',
  version: '0.1.0', type: 'module', main: 'main.mjs',
}, null, 2) + '\n');
if (readdirSync(app).sort().join() !== 'main.mjs,notices.txt,package.json,ui' ||
    readdirSync(ui).sort().join() !== 'index.html,renderer.js,style.css') {
  throw new Error('Unexpected desktop build output.');
}
