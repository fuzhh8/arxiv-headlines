// Builds the plain HTML pages that search engines can read: one per
// announcement day, one per topic, two indexes and a sitemap. The labels come
// from the same code as the app, read out of index.html.
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const SITE_URL = 'https://fuzhh8.github.io/arxiv-headlines/';
const WEEK_DAYS = 7;
const MONTH_DAYS = 30;
const MIN_TOPIC_PAPERS = 5;     // fewer in a month is not worth a page
const MAX_TOPIC_PAPERS = 150;   // this week is always complete

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function readAppCode(indexHtml) {
  const html = indexHtml.replaceAll('\r\n', '\n');
  const cut = (start, end) => {
    const from = html.indexOf(start);
    const to = html.indexOf(end, from);
    if (from < 0 || to < 0) throw new Error(`index.html no longer contains ${start}`);
    return html.slice(from, to);
  };
  return new Function([
    cut('  const CATEGORIES = [', '  const SECTION_LABELS'),
    cut('const FACILITIES = [', 'let searchHighlights'),
    cut('  function plainLatexText(value) {', '  function revivePaper('),
    'return { CATEGORIES, FACILITIES, paperFacts, plainLatexText };'
  ].join('\n'))();
}

export const escapeHtml = value => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export const slugify = text => text.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function longDate(ymd, weekday = false) {
  const [year, month, day] = ymd.split('-').map(Number);
  const name = weekday ? `${WEEKDAYS[new Date(`${ymd}T00:00:00Z`).getUTCDay()]}, ` : '';
  return `${name}${day} ${MONTHS[month - 1]} ${year}`;
}

function daysBefore(ymd, days) {
  const date = new Date(`${ymd}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

// The opening of an abstract, never cut inside a formula.
export function excerpt(text, limit = 260) {
  if (text.length <= limit) return text;
  let end = text.lastIndexOf(' ', limit);
  while (end > 0 && (text.slice(0, end).match(/\$/g) || []).length % 2) end = text.lastIndexOf(' ', end - 1);
  return end > 0 ? `${text.slice(0, end).replace(/[\s,;:.]+$/, '')}…` : '';
}

export function loadDays(dataDir, { CATEGORIES, paperFacts, plainLatexText }) {
  const subjects = new Map(CATEGORIES.slice(1).map(category => [category.code, category]));
  return readdirSync(dataDir)
    .map(name => name.match(/^(\d{4}-\d{2}-\d{2})\.json$/)?.[1]).filter(Boolean).sort().reverse()
    .map(date => {
      const { papersBySection = {} } = JSON.parse(readFileSync(join(dataDir, `${date}.json`), 'utf8'));
      const papers = new Map();
      // Replacements are not new papers.
      for (const paper of [...(papersBySection.new || []), ...(papersBySection.cross || [])]) {
        if (!paper?.absId || !paper.title || papers.has(paper.absId)) continue;
        papers.set(paper.absId, {
          id: paper.absId,
          date,
          title: plainLatexText(paper.title),
          summary: plainLatexText(paper.summary),
          authors: paper.authors || [],
          categories: paper.categories || [],
          // The first category is the one the authors chose.
          subject: subjects.get(paper.categories?.[0]) || null,
          image: /^https:\/\/arxiv\.org\//.test(paper.thumbnailUrl || '') ? paper.thumbnailUrl : '',
          facts: paperFacts(paper)
        });
      }
      return { date, papers: [...papers.values()] };
    })
    .filter(day => day.papers.length);
}

export function buildTopics(days, { CATEGORIES, FACILITIES }) {
  if (!days.length) return [];
  const latest = days[0].date;
  const seen = new Set();
  const recent = days.filter(day => day.date > daysBefore(latest, MONTH_DAYS)).flatMap(day => day.papers)
    .filter(paper => !seen.has(paper.id) && seen.add(paper.id));
  const weekStart = daysBefore(latest, WEEK_DAYS);
  const definitions = [
    ...FACILITIES.map(([name]) => ({ group: 'Telescopes and surveys', name, title: `New ${name} papers this week`, about: `mention or use ${name}`, test: paper => paper.facts.facilities.includes(name) })),
    ...CATEGORIES.slice(1).map(({ code, label, short }) => ({ group: 'Subjects', name: short, title: `New ${label} papers this week (${code})`, about: `are listed under ${label} (${code})`, test: paper => paper.categories.includes(code) })),
    { group: 'Kinds of paper', name: 'Public code', title: 'New astrophysics papers with public code', about: 'say that their code is public', test: paper => paper.facts.open.includes('Public code') },
    { group: 'Kinds of paper', name: 'Public data', title: 'New astrophysics papers with public data', about: 'say that their data are public', test: paper => paper.facts.open.includes('Public data') },
    { group: 'Kinds of paper', name: 'Reviews', title: 'New astrophysics review papers', about: 'look like reviews', test: paper => paper.facts.kind === 'Review' }
  ];
  return definitions.map(({ test, ...topic }) => {
    const papers = recent.filter(test);
    const week = papers.filter(paper => paper.date > weekStart);
    return { ...topic, slug: slugify(topic.name), latest, total: papers.length, week, earlier: papers.slice(week.length, Math.max(week.length, MAX_TOPIC_PAPERS)), recentWeekTotal: recent.filter(paper => paper.date > weekStart).length };
  }).filter(topic => topic.total >= MIN_TOPIC_PAPERS);
}

function renderPaper(paper, root, slugs) {
  const names = paper.authors.slice(0, 3).map(escapeHtml).join(', ') + (paper.authors.length > 3 ? ` and ${paper.authors.length - 3} more` : '');
  const labels = [...paper.facts.facilities, ...paper.facts.open].map(name => slugs.has(slugify(name))
    ? `<a href="${root}topics/${slugify(name)}/">${escapeHtml(name)}</a>` : escapeHtml(name));
  if (paper.facts.kind) labels.unshift(escapeHtml(paper.facts.kind));
  const link = `https://arxiv.org/abs/${escapeHtml(paper.id)}`;
  return `<li class="paper${paper.image ? '' : ' plain'}">
${paper.image ? `<a class="figure" href="${link}" tabindex="-1" aria-hidden="true"><img src="${escapeHtml(paper.image)}" alt="" loading="lazy" decoding="async"></a>
` : ''}<div><h3><a href="${link}">${escapeHtml(paper.title)}</a></h3>
<p class="by">${names}${paper.subject ? ` · ${escapeHtml(paper.subject.short)}` : ''}</p>
<p>${escapeHtml(excerpt(paper.summary))}</p>
${labels.length ? `<p class="labels">${labels.join(' · ')}</p>\n` : ''}</div></li>`;
}

const renderList = (papers, root, slugs) => `<ul class="papers">\n${papers.map(paper => renderPaper(paper, root, slugs)).join('\n')}\n</ul>`;

function renderPage({ path, title, description, heading, body }) {
  const root = '../'.repeat(path.split('/').length - 1);
  const url = SITE_URL + path;
  const math = body.includes('$') || body.includes('\\(');
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} | arXiv Headlines</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="arXiv Headlines">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE_URL}social-card.png">
<meta name="twitter:card" content="summary_large_image">
<link rel="stylesheet" href="${root}pages.css">
<script>try{const{appearance:a}=JSON.parse(localStorage.getItem('arxivSettings')||'{}');if(a==='light'||a==='dark')document.documentElement.dataset.theme=a}catch(_){}</script>
${math ? `<script>MathJax={tex:{inlineMath:[['$','$'],['\\\\(','\\\\)']]},svg:{fontCache:'global'}}</script>
<script src="https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-svg.js" async></script>
` : ''}</head>
<body>
<header><a class="brand" href="${root}">arXiv Headlines</a><nav><a href="${root}days/">By day</a><a href="${root}topics/">By topic</a></nav></header>
<main>
<h1>${escapeHtml(heading)}</h1>
${body}
</main>
<footer>Labels are read automatically from titles and abstracts, so some are missing or wrong. Independent project, not affiliated with arXiv. Thank you to arXiv for use of its open access interoperability. <a href="https://github.com/fuzhh8/arxiv-headlines">GitHub</a></footer>
</body>
</html>
`;
}

const sentenceList = items => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

function countBy(papers, values) {
  const counts = new Map();
  papers.forEach(paper => values(paper).forEach(value => value && counts.set(value, (counts.get(value) || 0) + 1)));
  return [...counts].sort((a, b) => b[1] - a[1]);
}

function dayPage(day, newer, older, subjects, slugs) {
  const path = `days/${day.date}/`;
  const groups = [...subjects.map(subject => [subject.label, day.papers.filter(paper => paper.subject === subject)]),
    ['Cross-listed from other fields', day.papers.filter(paper => !paper.subject)]].filter(([, papers]) => papers.length);
  const used = countBy(day.papers, paper => paper.facts.facilities).slice(0, 4);
  const summary = `${plural(day.papers.length, 'new astrophysics paper')} announced on arXiv on ${longDate(day.date, true)}` +
    `${used.length ? `, including work with ${sentenceList(used.map(([name, count]) => `${name} (${count})`))}` : ''}.`;
  const step = [older && `<a href="../${older.date}/">← ${longDate(older.date)}</a>`, newer && `<a href="../${newer.date}/">${longDate(newer.date)} →</a>`].filter(Boolean).join(' ');
  return { path, lastmod: day.date, html: renderPage({
    path,
    title: `New astrophysics papers on arXiv, ${longDate(day.date)}`,
    heading: `New astrophysics papers, ${longDate(day.date)}`,
    description: summary,
    body: `<p class="lead">${escapeHtml(summary)}</p>
<p class="actions"><a class="button" href="../../?day=${day.date}">Open this day as a figure wall</a></p>
<nav class="step" aria-label="Other days">${step}</nav>
<nav class="jump" aria-label="Subjects on this page">${groups.map(([label, papers]) => `<a href="#${slugify(label)}">${escapeHtml(label)} <small>${papers.length}</small></a>`).join('')}</nav>
${groups.map(([label, papers]) => `<h2 id="${slugify(label)}">${escapeHtml(label)} <small>${papers.length}</small></h2>\n${renderList(papers, '../../', slugs)}`).join('\n')}`
  }) };
}

function topicPage(topic, slugs) {
  const path = `topics/${topic.slug}/`;
  const { week, earlier, total, latest } = topic;
  const verb = week.length === 1 ? topic.about.replace(/^mention or use/, 'mentions or uses').replace(/^are /, 'is ').replace(/^say /, 'says ').replace(/^look /, 'looks ') : topic.about;
  const summary = week.length
    ? `${plural(week.length, 'new astrophysics paper')} from the week to ${longDate(latest)} ${verb}; ${total} in the past ${MONTH_DAYS} days.`
    : `No new papers in the week to ${longDate(latest)}; ${total} in the past ${MONTH_DAYS} days ${topic.about}.`;
  const all = [...week, ...earlier];
  const kinds = countBy(all, paper => [paper.facts.kind]).filter(([name]) => name !== 'Review' || topic.name !== 'Reviews').slice(0, 3);
  const related = countBy(all, paper => paper.facts.facilities).filter(([name]) => name !== topic.name && slugs.has(slugify(name))).slice(0, 6);
  return { path, lastmod: latest, html: renderPage({
    path,
    title: topic.title,
    heading: topic.title,
    description: summary,
    body: `<p class="lead">${escapeHtml(summary)}</p>
${kinds.length > 1 ? `<p>Among the papers below: ${kinds.map(([name, count]) => `${escapeHtml(name.toLowerCase())} (${count})`).join(', ')}.</p>\n` : ''}${related.length ? `<p>Often with: ${related.map(([name]) => `<a href="../${slugify(name)}/">${escapeHtml(name)}</a>`).join(', ')}.</p>\n` : ''}
${week.length ? `<h2>This week <small>${week.length}</small></h2>\n${renderList(week, '../../', slugs)}` : ''}
${earlier.length ? `<h2>Earlier this month <small>${earlier.length < total - week.length ? `latest ${earlier.length} of ${total - week.length}` : earlier.length}</small></h2>\n${renderList(earlier, '../../', slugs)}` : ''}`
  }) };
}

function indexPages(days, topics) {
  const months = [...new Set(days.map(day => day.date.slice(0, 7)))];
  const groups = [...new Set(topics.map(topic => topic.group))];
  const lastmod = days[0].date;
  return [
    { path: 'days/', lastmod, html: renderPage({
      path: 'days/', title: 'New astrophysics papers by day', heading: 'New astrophysics papers by day',
      description: `Every astrophysics announcement on arXiv since ${longDate(days.at(-1).date)}, with figures, authors and topics.`,
      body: months.map(month => `<h2>${MONTHS[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}</h2>\n<ul class="index">${days.filter(day => day.date.startsWith(month)).map(day =>
        `<li><a href="${day.date}/">${longDate(day.date, true).replace(/ \d{4}$/, '')}</a> <small>${day.papers.length}</small></li>`).join('')}</ul>`).join('\n')
    }) },
    { path: 'topics/', lastmod, html: renderPage({
      path: 'topics/', title: 'New astrophysics papers by telescope and topic', heading: 'New astrophysics papers by topic',
      description: `This week's astrophysics papers sorted by telescope, survey and subject: ${topics.slice(0, 5).map(topic => topic.name).join(', ')} and more.`,
      body: `<p class="lead">Updated every weekday. The number is for the past week.</p>\n` + groups.map(group => `<h2>${group}</h2>\n<ul class="index">${topics.filter(topic => topic.group === group)
        .sort((a, b) => b.week.length - a.week.length).map(topic => `<li><a href="${topic.slug}/">${escapeHtml(topic.name)}</a> <small>${topic.week.length}</small></li>`).join('')}</ul>`).join('\n')
    }) }
  ];
}

const PAGE_CSS = `*,*::before,*::after{box-sizing:border-box;min-width:0;margin:0;padding:0}
:root{color-scheme:light dark;--table:light-dark(#d5d6d2,#101213);--paper:light-dark(#fff,#1f2224);--ink:light-dark(#16181a,#eceeed);--muted:light-dark(#53595e,#a3aaae);--line:light-dark(#dcdcd8,#363b3e)}
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
body{background:var(--table);color:var(--ink);font:16px/1.5 "Segoe UI",system-ui,-apple-system,Roboto,sans-serif;overflow-wrap:break-word}
header,main,footer{max-width:920px;margin:0 auto;padding:0 18px}
a{color:inherit;text-underline-offset:3px}a:focus-visible{outline:3px solid light-dark(#1f5fd0,#8db4ff);outline-offset:2px}
header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:0 20px;padding-block:10px}
header a{display:inline-block;padding:10px 0;font-weight:600;text-decoration:none}header nav{display:flex;gap:20px}header a:hover{text-decoration:underline}
h1{margin:18px 0 12px;font:750 clamp(28px,5vw,44px)/1.08 "Arial Narrow","Segoe UI",system-ui,sans-serif;text-wrap:balance}
h2{margin:36px 0 12px;font-size:23px;line-height:1.25;scroll-margin-top:12px}small{color:var(--muted);font-weight:400;font-size:.8em}
main p{margin-bottom:10px}.lead{font-size:18px;max-width:68ch}
.actions{margin:18px 0}.button{display:inline-block;padding:12px 22px;border-radius:24px;background:var(--ink);color:var(--paper);font-weight:600;text-decoration:none}
.step{display:flex;flex-wrap:wrap;justify-content:space-between;gap:0 20px}.step a{padding:10px 0}
.jump{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}.jump a{padding:9px 14px;border-radius:22px;background:var(--paper);font-size:15px;text-decoration:none}
.papers{display:grid;gap:10px;list-style:none}.paper{display:grid;grid-template-columns:170px 1fr;gap:18px;padding:16px;background:var(--paper)}.paper.plain{grid-template-columns:1fr}
.figure{display:block;height:130px;padding:5px;background:#fff}.figure img{display:block;width:100%;height:100%;object-fit:contain}
.paper h3{margin-bottom:4px;font-size:18px;line-height:1.3}.paper h3 a{text-decoration:none}.paper h3 a:hover{text-decoration:underline}
.paper p{margin-bottom:6px;font-size:15px}.paper .by,.paper .labels{color:var(--muted);font-size:14px}.paper p:last-child{margin-bottom:0}
.index{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:0 20px;list-style:none}.index a{display:inline-block;padding:9px 0;font-weight:600}
footer{margin-top:44px;padding-block:20px 40px;border-top:1px solid var(--line);color:var(--muted);font-size:14px}
mjx-container svg{max-width:100%}
@media(max-width:560px){.jump{flex-wrap:nowrap;overflow-x:auto;margin-inline:-18px;padding-inline:18px;scrollbar-width:none}.jump a{flex:none;padding-block:11px}.paper{grid-template-columns:1fr;gap:12px;padding:14px}.figure{height:190px}}
`;

export function renderSitemap(pages) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map(({ path, lastmod }) =>
    `<url><loc>${SITE_URL}${path}</loc><lastmod>${lastmod}</lastmod></url>`).join('\n')}\n</urlset>\n`;
}

export function buildPages({ indexHtml, dataDir }) {
  const app = readAppCode(indexHtml);
  const days = loadDays(dataDir, app);
  if (!days.length) return [];
  const topics = buildTopics(days, app);
  const slugs = new Set(topics.map(topic => topic.slug));
  return [
    ...indexPages(days, topics),
    ...topics.map(topic => topicPage(topic, slugs)),
    ...days.map((day, at) => dayPage(day, days[at - 1], days[at + 1], app.CATEGORIES.slice(1), slugs))
  ];
}

export function writePages(output, options) {
  const pages = buildPages(options);
  for (const { path, html } of pages) {
    mkdirSync(join(output, path), { recursive: true });
    writeFileSync(join(output, path, 'index.html'), html, 'utf8');
  }
  writeFileSync(join(output, 'pages.css'), PAGE_CSS, 'utf8');
  const lastmod = pages[0]?.lastmod || new Date().toISOString().slice(0, 10);
  writeFileSync(join(output, 'sitemap.xml'), renderSitemap([{ path: '', lastmod }, ...pages]), 'utf8');
  return pages;
}
