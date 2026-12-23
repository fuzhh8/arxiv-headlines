import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePages } from './site-pages.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(root, 'dist');
const apiBaseUrl = String(process.env.ARXIV_API_BASE_URL || '').replace(/\/+$/, '');

rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
cpSync(join(root, 'index.html'), join(output, 'index.html'));
cpSync(join(root, 'data'), join(output, 'data'), { recursive: true });
writeFileSync(
  join(output, 'config.js'),
  `window.ARXIV_HEADLINES_CONFIG = ${JSON.stringify({ apiBaseUrl }, null, 2)};\n`,
  'utf8'
);

// Google Search Console proves ownership with a file named google….html.
for (const name of readdirSync(root).filter(name => name === 'social-card.png' || /^google\w+\.html$/.test(name))) {
  cpSync(join(root, name), join(output, name));
}

const dataDir = join(root, 'data', 'astro-ph');
const pages = existsSync(dataDir) ? writePages(output, { indexHtml: readFileSync(join(root, 'index.html'), 'utf8'), dataDir }) : [];

console.log(`Static site built in ${output}`);
console.log(`Readable pages: ${pages.length}`);
console.log(`Fetch API: ${apiBaseUrl || '(same origin / disabled on a static-only host)'}`);
