// Pre-renders every ```mermaid block in src/content/blog to an SVG under
// src/generated/mermaid/<hash>.svg, using the same base theme the site
// used when diagrams rendered client-side (scripts/mermaid.config.json —
// light/dark colour overrides still come from global.css at display time).
//
// Run whenever a post's diagram changes:  npm run mermaid
// The build fails loudly (src/lib/rehype-mermaid-prerendered.mjs) if a
// diagram has no pre-rendered SVG, so a forgotten run can't ship raw source.
//
// mermaid-cli is fetched ad hoc via npx and is deliberately NOT a package
// dependency: it pulls a headless Chromium, which the blog-publisher deploy
// container must never need.
//
// Cache caveat: Astro caches rendered markdown keyed on the .md content, so a
// re-rendered SVG only reaches pages whose .md also changed. In the normal
// flow that's always true (a diagram changes because its source block in the
// .md changed). After changing scripts/mermaid.config.json alone, clear the
// .astro/ cache before building.

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const contentDir = join(root, 'src/content/blog');
const outDir = join(root, 'src/generated/mermaid');
const configPath = join(root, 'scripts/mermaid.config.json');
const configText = readFileSync(configPath, 'utf8');

export function hashDiagram(source) {
  return createHash('sha256').update(configText).update(source.trim()).digest('hex').slice(0, 12);
}

const blocks = new Map(); // hash -> source
const byPost = {}; // "<locale>/<slug>" or "<slug>" -> [hash, ...], in document order
// Recursive: translated posts live in locale subdirectories (es/, ca/, tl/)
// and their diagrams hash differently (translated labels), so a flat scan
// left them without SVGs and every locale post with a diagram failed to build.
for (const file of readdirSync(contentDir, { recursive: true }).filter((f) => String(f).endsWith('.md'))) {
  const text = readFileSync(join(contentDir, String(file)), 'utf8');
  const key = String(file).replace(/\.md$/, '');
  for (const m of text.matchAll(/^```mermaid[ \t]*\r?\n([\s\S]*?)^```/gm)) {
    const source = m[1].replace(/\r\n/g, '\n');
    const hash = hashDiagram(source);
    blocks.set(hash, source);
    (byPost[key] ??= []).push(hash);
  }
}

if (process.argv.includes('--check')) {
  process.exit(0);
}

mkdirSync(outDir, { recursive: true });
const existing = new Set(readdirSync(outDir).filter((f) => f.endsWith('.svg')));

// Labels are measured in the renderer's headless Chromium, which has no Inter of its own, and a
// box sized for a fallback face clips once the page paints the label in Inter. The CLI cannot
// load a font into its page, so this drives mermaid-cli's own renderMermaid() (from the same npx
// copy, still not a dependency) with the site's Inter files as customFontCSS: mermaid-cli waits
// for every page font before it measures. fontEmbed stays off; the page already serves Inter.
let rendered = 0;
const pending = [...blocks].filter(([hash]) => !existing.has(`${hash}.svg`));
if (pending.length) {
  const mmdc = realpathSync(execFileSync('npx', ['-y', '-p', '@mermaid-js/mermaid-cli', '-c', 'command -v mmdc'], { encoding: 'utf8' }).trim());
  const cliDir = join(dirname(mmdc), '..');
  const { renderMermaid } = await import(pathToFileURL(join(cliDir, 'src/index.js')).href);
  const puppeteerModule = await import(pathToFileURL(createRequire(join(cliDir, 'package.json')).resolve('puppeteer')).href);
  const puppeteer = puppeteerModule.default ?? puppeteerModule;

  const fontCss = join(outDir, '.inter.css');
  writeFileSync(fontCss, [400, 500, 600].map((w) => {
    const data = readFileSync(join(root, `public/fonts/inter-latin-${w}-normal.woff2`)).toString('base64');
    return `@font-face { font-family: 'Inter'; font-style: normal; font-weight: ${w}; src: url(data:font/woff2;base64,${data}) format('woff2'); }`;
  }).join('\n'));

  const browser = await puppeteer.launch({ headless: true });
  try {
    for (const [hash, source] of pending) {
      const { data } = await renderMermaid(browser, source, 'svg', {
        mermaidConfig: JSON.parse(configText),
        backgroundColor: 'transparent',
        customFontCSS: [{ cssUrl: pathToFileURL(fontCss), allowParentDirectoryLevel: 0 }],
        fontEmbed: false,
      });
      writeFileSync(join(outDir, `${hash}.svg`), data);
      rendered += 1;
    }
  } finally {
    await browser.close();
    rmSync(fontCss, { force: true });
  }
}

// prune SVGs whose diagram no longer exists in any post
let pruned = 0;
for (const f of readdirSync(outDir).filter((f) => f.endsWith('.svg'))) {
  if (!blocks.has(f.replace(/\.svg$/, ''))) {
    rmSync(join(outDir, f));
    pruned += 1;
  }
}

// The filename is a content hash, so editing a post renames its SVG and the old
// one is pruned. Anything outside a post that wants a real rendered diagram —
// the /design specimen page — looks it up here by post instead, so an ordinary
// edit moves the pointer rather than breaking the build.
writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(byPost, null, 2)}\n`);

console.log(`mermaid: ${blocks.size} diagram(s), ${rendered} rendered, ${pruned} pruned.`);
if (blocks.size > 0 && !existsSync(outDir)) process.exit(1);
