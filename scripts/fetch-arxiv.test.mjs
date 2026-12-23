import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CATEGORIES,
  categoryToDir,
  fetchAndStoreCategory,
  fetchTargets,
  findMissingTargets,
  needsFetch,
  isProvisionalEmpty,
  refreshCachedFigures,
  parseCatchupHtml,
  parseCatchupPapers,
  extractFigures,
  extractFirstFigure,
  enrichWithThumbnails
} from './fetch-arxiv.mjs';

const catchupHtml = `
  <h3>New submissions for Monday, 14 September 2026</h3>
  <dl>
    <dt><a href = '/abs/2609.01234v2'>arXiv:2609.01234</a>
        <a href = "https://arxiv.org/html/2609.01234v2">html</a></dt>
    <dd>
      <div class='list-title mathjax'>Title: A Cosmic Test</div>
      <div class="list-authors">Authors: <a>Ada Lovelace</a>, <a>Subrahmanyan Chandrasekhar</a></div>
      <div class="list-subjects">Subjects: Astrophysics of Galaxies (astro-ph.GA); Cosmology (astro-ph.CO)</div>
      <p class='mathjax'>We test &amp; measure the cosmos.</p>
    </dd>
  </dl>
  <h3>Cross submissions</h3>
  <dl><dt><a href="/abs/2609.09999">arXiv:2609.09999</a></dt><dd>Other</dd></dl>
  <h3>Replacement submissions</h3>
  <dl><dt><a href='/abs/2609.07777v3'>arXiv:2609.07777</a></dt><dd>Other</dd></dl>
  Total of 3 entries
`;

test('catchup headings tolerate whitespace, quotes, and version suffixes', () => {
  assert.deepEqual(parseCatchupHtml(catchupHtml), {
    new: ['2609.01234'],
    cross: ['2609.09999'],
    repl: ['2609.07777']
  });
});

test('catchup metadata parser extracts core paper fields', () => {
  const paper = parseCatchupPapers(catchupHtml, '2026-09-14').get('2609.01234');
  assert.equal(paper.title, 'A Cosmic Test');
  assert.deepEqual(paper.authors, ['Ada Lovelace', 'Subrahmanyan Chandrasekhar']);
  assert.deepEqual(paper.categories, ['astro-ph.GA', 'astro-ph.CO']);
  assert.equal(paper.summary, 'We test & measure the cosmos.');
  assert.equal(paper.htmlUrl, 'https://arxiv.org/html/2609.01234v2');
});

test('figure parser extracts several unique arXiv figures and captions', () => {
  const html = `
    <figure><img class="ltx_graphics" src="x1.png"><figcaption>Figure 1: First result</figcaption></figure>
    <figure><img class='plot ltx_graphics' src='/html/2609.01234/x2.png'><figcaption>Figure 2. Second result</figcaption></figure>
    <figure><img class="ltx_graphics" src="x3.png"><figcaption>Figure 3: Radius <math alttext="R_\\star"><mi>R</mi></math>.</figcaption></figure>
    <figure><img class="ltx_graphics" src="https://example.com/no.png"></figure>
  `;
  const figures = extractFigures(html, 'https://arxiv.org/html/2609.01234/');
  assert.deepEqual(figures, [
    { url: 'https://arxiv.org/html/2609.01234/x1.png', caption: 'First result' },
    { url: 'https://arxiv.org/html/2609.01234/x2.png', caption: 'Second result' },
    {
      url: 'https://arxiv.org/html/2609.01234/x3.png',
      caption: 'Radius R .',
      captionLatex: 'Radius $R_\\star$ .'
    }
  ]);
  assert.equal(extractFirstFigure(html, 'https://arxiv.org/html/2609.01234/').thumbnailUrl, figures[0].url);
});

test('one failing category does not stop the others', async () => {
  const seen = [];
  const failures = await fetchTargets(
    ['a', 'b', 'c'].map(catCode => ({ catCode, ymd: '2026-12-03' })),
    { pauseMs: 0, fetcher: async catCode => { seen.push(catCode); if (catCode === 'b') throw new Error('HTTP 503'); } }
  );
  assert.deepEqual(seen, ['a', 'b', 'c']);
  assert.deepEqual(failures.map(failure => failure.catCode), ['b']);
});

test('scheduled runs find weekday gaps, newest first, and ignore invalid caches', () => {
  const root = mkdtempSync(join(tmpdir(), 'arxiv-gaps-'));
  try {
    for (const category of CATEGORIES) {
      mkdirSync(join(root, categoryToDir(category)), { recursive: true });
      for (const date of ['2026-12-01', '2026-12-02', '2026-12-04']) {
        const legacy = category === 'astro-ph.GA' && date === '2026-12-02';
        writeFileSync(join(root, categoryToDir(category), `${date}.json`),
          JSON.stringify({ category, date, ...(legacy ? {} : { schemaVersion: 1, status: 'ok', generatedAt: '2026-12-06T00:00:00Z' }) }));
      }
    }
    const targets = findMissingTargets(root, Date.parse('2026-12-07T08:00:00Z'), 6);
    assert.deepEqual([...new Set(targets.map(target => target.ymd))], ['2026-12-07', '2026-12-03', '2026-12-02']);
    assert.equal(targets.length, CATEGORIES.length * 2 + 1);
    assert.equal(targets.at(-1).catCode, 'astro-ph.GA');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an empty answer is provisional only until its day has passed', () => {
  const counts = { new: 0, cross: 0, repl: 0 };
  assert.equal(isProvisionalEmpty({ date: '2026-12-23', counts }, '2026-12-23'), true);
  assert.equal(isProvisionalEmpty({ date: '2026-12-22', counts }, '2026-12-23'), false);
  assert.equal(isProvisionalEmpty({ date: '2026-12-23', counts: { ...counts, new: 1 } }, '2026-12-23'), false);
});

test('permanent HTTP errors are not retried', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls++; return new Response('', { status: 400 }); });
  await assert.rejects(fetchAndStoreCategory('astro-ph', '2026-08-12', { dataRoot: mkdtempSync(join(tmpdir(), 'arxiv-400-')) }));
  assert.equal(calls, 1);
});

test('vector figures embedded as SVG objects are extracted alongside images', () => {
  const figures = extractFigures(`
    <figure class="ltx_figure"><object type="image/svg+xml" data="2612.29562v1/fig01.svg" class="ltx_graphics"></object>
      <figcaption>Figure 1: Vector plot</figcaption></figure>
    <figure class="ltx_figure"><img src="2612.29562v1/fig02.png" class="ltx_graphics"/>
      <figcaption>Figure 2: Raster plot</figcaption></figure>
    <figure class="ltx_figure"><object type="application/pdf" data="2612.29562v1/fig03.pdf" class="ltx_graphics"></object></figure>
  `, 'https://arxiv.org/html/2612.29562v1');
  assert.deepEqual(figures.map(figure => [figure.url, figure.caption]), [
    ['https://arxiv.org/html/2612.29562v1/fig01.svg', 'Vector plot'],
    ['https://arxiv.org/html/2612.29562v1/fig02.png', 'Raster plot']
  ]);
});

test('figure refresh reads each paper once, keeps old figures on a miss, and resumes', async () => {
  const root = mkdtempSync(join(tmpdir(), 'arxiv-refresh-'));
  const old = { figures: [{ url: 'old' }], thumbnailUrl: 'old' };
  const path = category => join(root, category, '2026-12-01.json');
  try {
    for (const category of ['astro-ph', 'astro-ph-GA']) {
      mkdirSync(join(root, category), { recursive: true });
      const body = JSON.stringify({ schemaVersion: 1, date: '2026-12-01', figureCounts: { found: 1 },
        papersBySection: { new: [{ absId: '1', title: 'A' }, { absId: '2', title: 'B', ...old }], cross: [], repl: [] } });
      writeFileSync(path(category), body);
      writeFileSync(join(root, category, 'latest.json'), body);
    }
    let reads = 0;
    const enrich = async papers => {
      reads += papers.size;
      Object.assign(papers.get('1'), { figures: [{ url: 'new' }], thumbnailUrl: 'new', thumbnailAlt: 'n' });
    };
    assert.deepEqual(await refreshCachedFigures([], { dataRoot: root, enrich }), []);
    assert.equal(reads, 2);
    for (const file of [path('astro-ph'), path('astro-ph-GA'), join(root, 'astro-ph', 'latest.json')]) {
      const payload = JSON.parse(readFileSync(file, 'utf8'));
      assert.deepEqual(payload.papersBySection.new.map(paper => [paper.title, paper.thumbnailUrl]), [['A', 'new'], ['B', 'old']]);
      assert.equal(payload.figureCounts.found, 2);
    }
    await refreshCachedFigures([], { dataRoot: root, enrich });
    assert.equal(reads, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a day is re-read until it has been read once after it ended', () => {
  const day = '2026-12-22';
  const read = generatedAt => ({ generatedAt });
  const at = time => Date.parse(time);
  assert.equal(needsFetch(null, day, at('2026-12-22T07:00:00Z')), true);
  assert.equal(needsFetch(read('2026-12-22T07:00:00Z'), day, at('2026-12-22T08:00:00Z')), false);
  assert.equal(needsFetch(read('2026-12-22T07:00:00Z'), day, at('2026-12-22T12:00:00Z')), true);
  assert.equal(needsFetch(read('2026-12-22T12:00:00Z'), day, at('2026-12-23T01:30:00Z')), true);
  assert.equal(needsFetch(read('2026-12-23T01:30:00Z'), day, at('2026-12-24T01:30:00Z')), false);
});

test('a re-read reuses known figures, rejects truncated pages and refuses to shrink', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arxiv-reread-'));
  const entry = n => `<dt><a href="/abs/2612.0000${n}">x</a> <a href="https://arxiv.org/html/2612.0000${n}v1">html</a></dt>
    <dd><div class="list-title">Title: Paper ${n}</div><p class="mathjax">Abstract</p></dd>`;
  const page = (ids, total = ids.length) => `<h3>New submissions</h3><dl>${ids.map(entry).join('')}</dl> Total of ${total} entries`;
  let listing = page([1, 2]);
  let paperReads = 0;
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/catchup/')) return new Response(listing);
    paperReads++;
    return new Response('<figure><img class="ltx_graphics" src="a.png"/></figure>');
  });
  const run = () => fetchAndStoreCategory('astro-ph', '2026-12-01', { dataRoot: root, prune: false });
  try {
    await run();
    assert.equal(paperReads, 2);
    listing = page([1, 2, 3, 4, 5]);
    const grown = await run();
    assert.equal(grown.counts.new, 5);
    assert.equal(grown.figureCounts.found, 5);
    assert.equal(paperReads, 5);
    listing = page([1, 2], 5);
    await assert.rejects(run(), /Incomplete catchup page/);
    listing = page([1, 2]);
    await assert.rejects(run(), /shrank from 5 to 2/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a version without an HTML page falls back to the nearest earlier one', async t => {
  const asked = [];
  t.mock.method(globalThis, 'fetch', async url => {
    asked.push(String(url).replace('https://arxiv.org/', ''));
    if (url.endsWith('/abs/2601.00001')) return new Response('[v1] Mon <b>[v2]</b> Tue <b>[v3]</b> Wed');
    if (url.endsWith('/abs/2601.00002')) return new Response('<b>[v1]</b> Mon');
    if (url.endsWith('/abs/2601.00003')) return new Response('[v1] Mon <b>[v2]</b> Tue');
    if (/00001v1$|00003v1$/.test(url)) return new Response('<figure><img class="ltx_graphics" src="a.png"/></figure>');
    return new Response('', { status: 404 });
  });
  const papers = new Map([
    ['2601.00001', { absId: '2601.00001', htmlUrl: null }],
    ['2601.00002', { absId: '2601.00002', htmlUrl: null }],
    ['2601.00003', { absId: '2601.00003', htmlUrl: 'https://arxiv.org/html/2601.00003v2' }]
  ]);
  const counts = await enrichWithThumbnails(papers);
  assert.equal(counts.found, 2);
  assert.equal(papers.get('2601.00001').thumbnailUrl, 'https://arxiv.org/html/a.png');
  assert.equal(papers.get('2601.00001').htmlUrl, null);
  assert.equal(papers.get('2601.00002').figures, undefined);
  assert.ok(papers.get('2601.00003').figures.length);
  assert.deepEqual(asked.filter(path => path.includes('00001')), ['abs/2601.00001', 'html/2601.00001v2', 'html/2601.00001v1']);
  assert.deepEqual(asked.filter(path => path.includes('00002')), ['abs/2601.00002']);
});

test('a re-read keeps stored figures when the new version has none', async t => {
  const root = mkdtempSync(join(tmpdir(), 'arxiv-keep-'));
  let link = '<a href="https://arxiv.org/html/2602.00001v1">html</a>';
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url).includes('/catchup/')) {
      return new Response(`<h3>New submissions</h3><dl><dt><a href="/abs/2602.00001">x</a> ${link}</dt>
        <dd><div class="list-title">Title: Paper</div><p class="mathjax">Abstract</p></dd></dl> Total of 1 entries`);
    }
    if (url.endsWith('v1')) return new Response('<figure><img class="ltx_graphics" src="a.png"/></figure>');
    return new Response('', { status: 404 });
  });
  const run = () => fetchAndStoreCategory('astro-ph', '2026-12-01', { dataRoot: root, prune: false });
  try {
    const first = (await run()).papersBySection.new[0];
    assert.equal(first.figures.length, 1);
    for (const next of ['', '<a href="https://arxiv.org/html/2602.00001v2">html</a>']) {
      link = next;
      const again = await run();
      assert.deepEqual(again.papersBySection.new[0].figures, first.figures);
      assert.equal(again.figureCounts.found, 1);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
