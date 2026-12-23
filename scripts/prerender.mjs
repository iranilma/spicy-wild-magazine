// Static prerender for SEO.
// Reads the editable source template in src/site.html (the single source of
// truth), renders each route with route-specific <title>, meta description,
// canonical, Open Graph/Twitter tags and JSON-LD in the raw HTML (visible
// before any JavaScript runs), and updates vercel.json rewrites.
//
// Run: node scripts/prerender.mjs
// Outputs: index.html (home) + _prerender/{archive,cat/*,post/*}.html
// Edit src/site.html, NOT index.html (index.html is generated). The GitHub
// Actions deploy workflow runs this script automatically before every deploy.

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://www.spicyandwild.com';
const DEFAULT_IMAGE = '/img/cover-1.jpg';
const HOME_TITLE = 'Spicy & Wild — The Magazine';
const HOME_DESC = 'Spicy & Wild is a private adults-only magazine edited by Vera Noir: stories and guides on power, pleasure and desire. Adults 18+ only.';
const APP_PLACEHOLDER = '<div class="wrap" id="app"></div>';

const TEMPLATE = path.join(ROOT, 'src', 'site.html');
const source = fs.readFileSync(TEMPLATE, 'utf8');

if (!source.includes(APP_PLACEHOLDER)) {
  throw new Error(`Placeholder not found in src/site.html: ${APP_PLACEHOLDER}`);
}
const placeholderCount = source.split(APP_PLACEHOLDER).length - 1;
if (placeholderCount !== 1) {
  throw new Error(`Expected exactly one app placeholder, found ${placeholderCount}`);
}

// --- Evaluate the template functions from the main client script (up to DOM wiring) ---
const scripts = [...source.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const mainScript = scripts.find(s => s.includes('const D='));
if (!mainScript) throw new Error('Main site script not found in src/site.html');

const cutAt = mainScript.indexOf("document.addEventListener('click'");
if (cutAt < 0) throw new Error('Could not find the DOM wiring marker in the main script');

const exportCode = `
setMeta = function(){};
globalThis.__site = {D, catNames, catBySlug, slugify, isoDate, stripTags, faqLd, home, category, archive, post};
`;
const context = vm.createContext({ console });
vm.runInContext(mainScript.slice(0, cutAt) + '\n' + exportCode, context, { filename: 'src/site.html:<main-script>' });
const site = context.__site;
if (!site || !site.D) throw new Error('Failed to load site data/functions from src/site.html');
const D = site.D;

// --- Helpers ---
const escapeHtml = (value) => String(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

const stripTags = (value) => String(value).replace(/<[^>]+>/g, '');

const jsonLdScript = (data) => {
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return `<script type="application/ld+json" id="ldjson">${json}</script>`;
};

// Build the <head> additions for a route. Mirrors setMeta() in index.html.
function headTags(meta) {
  const url = ORIGIN + meta.path;
  const isArticle = meta.path.startsWith('/post/');
  const image = ORIGIN + (meta.image || DEFAULT_IMAGE);
  const tags = [
    `<link rel="canonical" href="${escapeHtml(url)}">`,
    `<meta property="og:type" content="${isArticle ? 'article' : 'website'}">`,
    `<meta property="og:site_name" content="Spicy &amp; Wild">`,
    `<meta property="og:title" content="${escapeHtml(meta.title)}">`,
    `<meta property="og:description" content="${escapeHtml(meta.desc)}">`,
    `<meta property="og:url" content="${escapeHtml(url)}">`,
    `<meta property="og:image" content="${escapeHtml(image)}">`,
  ];
  if (isArticle && meta.publishedTime) {
    tags.push(`<meta property="article:published_time" content="${escapeHtml(meta.publishedTime)}">`);
  }
  if (isArticle && meta.section) {
    tags.push(`<meta property="article:section" content="${escapeHtml(meta.section)}">`);
  }
  tags.push(
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${escapeHtml(meta.title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(meta.desc)}">`,
    `<meta name="twitter:image" content="${escapeHtml(image)}">`,
    jsonLdScript(meta.ld),
  );
  return tags.join('\n');
}

function buildPage(meta, routeHtml) {
  let html = source;

  // Replace base head metadata.
  html = html.replace(/<title>[\s\S]*?<\/title>/, () => `<title>${escapeHtml(meta.title)}</title>`);
  html = html.replace(/<meta name="description" content="[^"]*">/, () => `<meta name="description" content="${escapeHtml(meta.desc)}">`);

  // Remove any static route-level tags inherited from the template, then add this route's.
  html = html
    .replace(/<link rel="canonical"[^>]*>/g, '')
    .replace(/<meta property="og:[^"]*"[^>]*>/g, '')
    .replace(/<meta property="article:[^"]*"[^>]*>/g, '')
    .replace(/<meta name="twitter:[^"]*"[^>]*>/g, '')
    .replace(/<script type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/g, '');

  html = html.replace('</head>', () => `${headTags(meta)}\n</head>`);
  html = html.replace(APP_PLACEHOLDER, () => `<div class="wrap" id="app">${routeHtml}</div>`);
  return html;
}

// --- Route metadata (same logic as the client functions) ---
function articleLd(p) {
  const ld = [{
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: p.title,
    description: p.desc || p.title,
    articleSection: p.cats[0],
    author: { '@type': 'Person', name: 'Goddess Muscles' },
    editor: { '@type': 'Person', name: 'Vera Noir' },
    datePublished: site.isoDate(p.date),
    image: ORIGIN + p.img,
    isFamilyFriendly: false,
  }];
  const faq = site.faqLd(p.body);
  if (faq) ld.push(faq);
  return ld.length > 1 ? ld : ld[0];
}

const routes = [];

// Home
routes.push({
  path: '/',
  file: 'home.html',
  meta: {
    title: HOME_TITLE,
    desc: HOME_DESC,
    path: '/',
    image: DEFAULT_IMAGE,
    ld: { '@context': 'https://schema.org', '@type': 'WebSite', name: 'Spicy & Wild', isFamilyFriendly: false },
  },
  render: () => site.home(),
});

// Archive
routes.push({
  path: '/archive',
  file: 'archive.html',
  meta: {
    title: 'All Posts · Spicy & Wild',
    desc: 'Every story and guide from Spicy & Wild. Adults 18+ only.',
    path: '/archive',
    image: DEFAULT_IMAGE,
    ld: { '@context': 'https://schema.org', '@type': 'CollectionPage', name: 'All Posts', isFamilyFriendly: false },
  },
  render: () => site.archive(),
});

// Categories
for (const c of site.catNames) {
  const slug = site.slugify(c);
  routes.push({
    path: '/cat/' + slug,
    file: `cat/${slug}.html`,
    meta: {
      title: c + ' · Spicy & Wild',
      desc: 'Explore ' + c + ' on Spicy & Wild: stories, guides and fantasies for adults 18+ only.',
      path: '/cat/' + slug,
      image: DEFAULT_IMAGE,
      ld: { '@context': 'https://schema.org', '@type': 'CollectionPage', name: c, isFamilyFriendly: false },
    },
    render: () => site.category(c),
  });
}

// Posts
for (const p of D.posts) {
  routes.push({
    path: '/post/' + p.slug,
    file: `post/${p.slug}.html`,
    meta: {
      title: (p.seoTitle || p.title) + ' · Spicy & Wild',
      desc: p.desc || (p.title + ' - Spicy & Wild magazine, edited by Vera Noir. Adults 18+ only.'),
      path: '/post/' + p.slug,
      image: p.img || DEFAULT_IMAGE,
      publishedTime: site.isoDate(p.date),
      section: p.cats[0],
      ld: articleLd(p),
    },
    render: () => site.post(p.slug),
  });
}

// --- Write _prerender/ ---
const outDir = path.join(ROOT, '_prerender');
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

for (const r of routes) {
  const rendered = r.render();
  if (!rendered || !rendered.includes('<h1')) {
    throw new Error(`Prerender failed for ${r.path}`);
  }
  const html = buildPage(r.meta, rendered);
  // Home is written to the site root as index.html (Vercel serves / from it
  // before rewrites); every other route goes to _prerender/ and is mapped by
  // an explicit rewrite in vercel.json.
  const outPath = r.path === '/' ? path.join(ROOT, 'index.html') : path.join(outDir, r.file);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, html, 'utf8');
}

// --- Update vercel.json rewrites from the route table ---
const vercelPath = path.join(ROOT, 'vercel.json');
const vercelConfig = JSON.parse(fs.readFileSync(vercelPath, 'utf8'));
vercelConfig.rewrites = routes.filter(r => r.path !== '/').map(r => ({
  source: r.path,
  destination: '/_prerender/' + r.file,
}));
fs.writeFileSync(vercelPath, JSON.stringify(vercelConfig, null, 2) + '\n', 'utf8');

const counts = {
  home: 1,
  archive: 1,
  categories: routes.filter(r => r.path.startsWith('/cat/')).length,
  posts: routes.filter(r => r.path.startsWith('/post/')).length,
};
console.log(`Prerendered ${routes.length} pages (home -> index.html; archive ${counts.archive}, categories ${counts.categories}, posts ${counts.posts} -> _prerender/) and updated vercel.json rewrites.`);
