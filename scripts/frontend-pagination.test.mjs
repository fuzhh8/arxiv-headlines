import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeUserStates } from '../user-store.mjs';
import { buildPages, excerpt, readAppCode, renderSitemap } from './site-pages.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const start = html.indexOf('function paginationItems');
const end = html.indexOf('/* Saved-paper views */', start);
const dateStart = html.indexOf('function offsetDate');
const dateEnd = html.indexOf('function categoryToDataDir', dateStart);
const searchStart = html.indexOf('const GREEK = ');
const searchEnd = html.indexOf('function highlightText', searchStart);
const captionStart = html.indexOf('function escapeLatexText');
const captionEnd = html.indexOf('/* Favorites */', captionStart);

assert.ok(start >= 0 && end > start, 'pagination source block should exist');
assert.ok(dateStart >= 0 && dateEnd > dateStart, 'date range source block should exist');
assert.ok(searchStart >= 0 && searchEnd > searchStart, 'search helper source block should exist');
assert.ok(captionStart >= 0 && captionEnd > captionStart, 'caption helper source block should exist');
const paginationSource = html.slice(start, end);
const dateSource = html.slice(dateStart, dateEnd);
const searchSource = html.slice(searchStart, searchEnd);
const captionSource = html.slice(captionStart, captionEnd);

test('inline browser scripts parse as JavaScript', () => {
  const inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(inlineScripts.length >= 2);
  for (const [tag, source] of inlineScripts) tag.includes('ld+json') ? JSON.parse(source) : new Function(source);
});

test('appearance follows the system unless light or dark is chosen', () => {
  assert.match(html, /let appearance = 'auto';/);
  for (const value of ['auto', 'light', 'dark']) assert.ok(html.includes(`setAppearance('${value}')`));
  assert.match(html, /color-scheme:\s*light dark/);
  assert.match(html, /settingsVersion:\s*4/);
});

test('static frontend routes cache and fetch requests through its configured API', () => {
  assert.match(html, /ARXIV_HEADLINES_CONFIG\?\.apiBaseUrl/);
  assert.match(html, /apiUrl\(`\/api\/cache\?/);
  assert.match(html, /fetch\(apiUrl\('\/api\/fetch'\)/);
});

test('startup targets today instead of a stale latest cache snapshot', () => {
  assert.match(
    html,
    /document\.getElementById\('day'\)\.value\s*=\s*defaultArxivDate\(\);/
  );
  assert.doesNotMatch(html, /latestPayload\?\.date\s*\|\|\s*defaultArxivDate\(\)/);
});

test('figure gallery fits the whole image first and offers optional touch panning at 1:1', () => {
  assert.match(html, /height:\s*100dvh/);
  assert.doesNotMatch(html, /id="figureCloseMobile"/);
  assert.match(html, /<\/div>\s*<button class="figure-mobile-close-bottom" id="figureCloseBottom"/);
  assert.match(html, /\.figure-stage\.is-fit img\s*\{[\s\S]*?width:\s*100%;[\s\S]*?height:\s*100%;[\s\S]*?object-fit:\s*contain;/);
  assert.match(html, /\.figure-stage\.is-actual\s*\{[\s\S]*?overflow:\s*auto;[\s\S]*?touch-action:\s*pan-x pan-y pinch-zoom;/);
  assert.match(html, /\.figure-stage\.is-actual img\s*\{[\s\S]*?width:\s*auto;[\s\S]*?height:\s*auto;[\s\S]*?max-width:\s*none;[\s\S]*?max-height:\s*none;/);
  assert.match(html, /id="figureStage"/);
  assert.match(html, /id="figureZoomToggle"/);
  assert.match(html, /setFigureZoomMode\('fit'\)/);
  assert.match(html, /\.figure-modal-title\s*\{\s*display:\s*none;/);
  assert.match(html, /\.figure-mobile-close-bottom\s*\{[\s\S]*?bottom:\s*max\(10px, env\(safe-area-inset-bottom\)\)/);
  assert.match(html, /safe-area-inset-top/);
  assert.match(html, /\['figureClose', 'figureCloseBottom'\]/);
});

test('search is tokenized, partial, accent-insensitive, and typo tolerant', () => {
  const { normalizeSearchText, paperMatchesSearch, searchPapers } = new Function(`
    ${searchSource}
    return { normalizeSearchText, paperMatchesSearch, searchPapers };
  `)();
  const paper = {
    absId: '2609.12345',
    title: 'Neutron-star radii in cosmological simulations',
    authors: ['José García'],
    summary: 'A precision analysis of dense matter.',
    categories: ['astro-ph.HE']
  };
  assert.equal(normalizeSearchText('José'), 'jose');
  assert.equal(paperMatchesSearch(paper, 'neutr radii'), true);
  assert.equal(paperMatchesSearch(paper, 'neutrn cosmologicla'), true);
  assert.equal(paperMatchesSearch(paper, 'jose dense'), true);
  assert.equal(paperMatchesSearch(paper, 'exoplanet'), false);

  assert.equal(paperMatchesSearch(paper, 'title:neutrn'), true);
  assert.equal(paperMatchesSearch(paper, 'author:garcia'), true);
  assert.equal(paperMatchesSearch(paper, 'abstract:"dense matter"'), true);
  assert.equal(paperMatchesSearch(paper, 'cat:astro-ph.he'), true);
  assert.equal(paperMatchesSearch(paper, 'id:2609'), true);
  assert.equal(paperMatchesSearch(paper, 'neutron -cosmological'), false);
  assert.equal(paperMatchesSearch(paper, 'exoplanet OR neutron'), true);
  assert.equal(paperMatchesSearch(paper, 'NS'), true);
  assert.equal(paperMatchesSearch({ title: 'Constraints on galaxy formation' }, 'NS'), false);

  const abstractOnly = {
    absId: '2609.54321',
    title: 'Precision constraints from new observations',
    authors: ['A. Researcher'],
    summary: 'We determine the neutron star radius.',
    categories: ['astro-ph.HE']
  };
  assert.deepEqual(
    searchPapers([abstractOnly, paper], 'neutron').results.map(item => item.absId),
    [paper.absId, abstractOnly.absId],
    'title matches should rank above abstract-only matches'
  );
});

test('search tips in Settings document supported query syntax', () => {
  assert.doesNotMatch(html, /searchHelp/);
  assert.match(html, /<summary>Search tips<\/summary>/);
  assert.match(html, /title:planet/);
  assert.match(html, /author:smith/);
  assert.match(html, /exoplanet OR biosignature/);
  assert.match(html, /function parseAdvancedQuery/);
  assert.match(html, /function searchPapers/);
});

test('card clicks open an accessible floating paper panel', () => {
  assert.match(html, /id="paperQuickView"[^>]*role="dialog"[^>]*aria-modal="true"/);
  assert.match(html, /if \(p\) openPaperQuickView\(p, card\)/);
  assert.match(html, /paper-quickview-dialog/);
});

test('figure captions preserve and typeset LaTeX', () => {
  assert.match(html, /captionWithLatex\(figure\.caption\)/);
  assert.match(html, /MathJax\?\.typesetPromise\?\.\(\[caption\]\)/);
  assert.match(html, /figure\?\.captionLatex \|\| figure\?\.caption/);

  const { captionWithLatex } = new Function('cleanText', 'escapeHtml', `
    ${captionSource}
    return { captionWithLatex };
  `)(value => String(value || '').replace(/\s+/g, ' ').trim(), value => String(value));
  const rendered = captionWithLatex('Radius R = $2.08\\,M_{\\odot}$ from data.');
  assert.match(rendered, /\\\(\\text\{Radius\}\\\)/);
  assert.match(rendered, /\\\(R\\\)/);
  assert.match(rendered, /\\\(=\\\)/);
  assert.match(rendered, /\\\(2\.08\\,M_\{\\odot\}\\\)/);
  assert.match(rendered, /\\\(\\text\{from\}\\\)/);
});

test('the highlighted sentence states a result and never splits a formula', () => {
  const from = html.indexOf('function keySentence');
  const keySentence = new Function('cleanText', `
    ${html.slice(from, html.indexOf('function renderAbstract', from))}
    return keySentence;
  `)(value => String(value || '').replace(/\s+/g, ' ').trim());
  assert.equal(keySentence('We present a survey. We find that 23 of 38 are clustered. More follows.'), 'We find that 23 of 38 are clustered.');
  assert.equal(keySentence('Dust is common. We present a survey of dust.'), 'We present a survey of dust.');
  assert.equal(keySentence('We find $x. Y$ is large.'), '');
  assert.equal(keySentence('A short essay.'), '');
});

test('closing a paper returns to the tile last read', () => {
  assert.match(html, /\(last \|\| quickViewReturnFocus\)\?\.focus/);
});

test('landscape phones reserve a compact control rail for the figure gallery', () => {
  assert.match(html, /orientation:\s*landscape[\s\S]*?max-height:\s*520px/);
  assert.match(html, /\.figure-dialog\s*\{[\s\S]*?padding:[\s\S]*?108px/);
  assert.match(html, /\.figure-modal-foot\s*\{[\s\S]*?position:\s*absolute;[\s\S]*?width:\s*82px;/);
  assert.match(html, /\.figure-mobile-close-bottom\s*\{[\s\S]*?width:\s*82px;/);
});

test('subjects stay reachable and the wall adapts its columns', () => {
  assert.match(html, /\.category-tabs\s*\{[^}]*flex-wrap:\s*nowrap;[^}]*overflow-x:\s*auto;/);
  assert.match(html, /\.nav-row\s*\{\s*position:\s*sticky;/);
  assert.match(html, /id="savedTabs"[^>]*aria-label="Reading lists"/);
  const from = html.indexOf('function wallColumnCount');
  const source = html.slice(from, html.indexOf('// Place each paper', from));
  const columns = width => new Function('document', `${source} return wallColumnCount();`)({ documentElement: { clientWidth: width } });
  assert.deepEqual([375, 900, 1440, 1900].map(columns), [2, 3, 4, 5]);
});

test('custom start date is limited to three calendar months', () => {
  const { getDateList, monthsBefore } = new Function('pad2', 'defaultArxivDate', 'EARLIEST_ARXIV_DATE', 'CUSTOM_RANGE_MONTHS', `
    ${dateSource}
    return { getDateList, monthsBefore };
  `)(value => String(value).padStart(2, '0'), () => '2026-09-14', '1991-08-14', 3);

  assert.deepEqual(getDateList('2026-09-14', 'custom', '2026-09-10'), [
    '2026-09-14', '2026-09-13', '2026-09-12', '2026-09-11', '2026-09-10'
  ]);
  assert.throws(() => getDateList('2026-09-14', 'custom', '2026-09-15'), /must not be after/);
  assert.equal(monthsBefore('2026-05-31', 3), '2026-02-28');
  assert.equal(getDateList('2026-09-14', 'custom', '2026-06-14').length, 93);
  assert.throws(() => getDateList('2026-09-14', 'custom', '2026-06-13'), /at most 3 months/);
  assert.match(html, /data-range="custom"/);
  assert.match(html, /id="rangeStart" type="date"/);
  assert.match(html, /id="customRangeHint"/);
  assert.match(html, /Up to 3 months:/);
});

function loadPagination(pageSize = 24, currentPage = 1) {
  return new Function('pageSize', 'currentPage', `
    ${paginationSource}
    return {
      paginationItems,
      renderPagination,
      sliceSectionGroups,
      getCurrentPage: () => currentPage
    };
  `)(pageSize, currentPage);
}

test('pagination keeps a compact window around the current page', () => {
  const { paginationItems } = loadPagination();
  assert.deepEqual(paginationItems(5, 10), [1, 'ellipsis', 3, 4, 5, 6, 7, 'ellipsis', 10]);
});

test('one page slices across section boundaries without exceeding page size', () => {
  const pagination = loadPagination(24, 3);
  const groups = [
    { sec: 'new', papers: Array.from({ length: 58 }, (_, i) => `n${i}`) },
    { sec: 'cross', papers: Array.from({ length: 12 }, (_, i) => `c${i}`) },
    { sec: 'repl', papers: Array.from({ length: 43 }, (_, i) => `r${i}`) }
  ];

  const result = pagination.sliceSectionGroups(groups);
  assert.equal(result.totalItems, 113);
  assert.deepEqual(result.visibleGroups.map(group => group.visiblePapers.length), [10, 12, 2]);
  assert.equal(result.visibleGroups.flatMap(group => group.visiblePapers).length, 24);
});

test('out-of-range pages clamp to the final page', () => {
  const pagination = loadPagination(24, 99);
  const result = pagination.sliceSectionGroups([
    { sec: 'new', papers: Array.from({ length: 113 }, (_, i) => i) }
  ]);

  assert.equal(pagination.getCurrentPage(), 5);
  assert.equal(result.visibleGroups[0].visiblePapers.length, 17);
});

test('browser and server merge saved lists identically', () => {
  const from = html.indexOf('function mergeSyncStates');
  const mergeSyncStates = new Function(`
    ${html.slice(from, html.indexOf('function mergeSavedLists', from))}
    return mergeSyncStates;
  `)();
  const local = { favorites: ['a', 'b'], readingStates: { x: 'queue', y: 'read' }, favoriteClock: { a: 1, b: 5 }, readingClock: { x: 9 }, follows: { dust: 5, jets: -9 } };
  const remote = { favorites: ['c'], readingStates: { y: 'queue', z: 'read' }, favoriteClock: { a: 2, b: 3 }, readingClock: { x: 4, y: 7 }, follows: { dust: -5, jets: 8, lensing: 3 } };
  const merged = mergeSyncStates(local, remote);
  assert.deepEqual(merged, mergeUserStates(local, remote));
  assert.deepEqual(merged.follows, { dust: 5, jets: -9, lensing: 3 });
  assert.deepEqual(merged.favorites, ['b', 'c']);
  assert.deepEqual(merged.readingStates, { x: 'queue', y: 'queue', z: 'read' });
});

test('papers load before the sync service is contacted', () => {
  assert.doesNotMatch(html, /await restoreSavedListSync\(\)/);
  assert.match(html, /loadPapers\(\);[^}]*restoreSavedListSync\(\);/);
});

test('dates beyond the arXiv catchup window are recognised', () => {
  const from = html.indexOf('function isBeyondCatchupWindow');
  const isBeyond = new Function('CATCHUP_WINDOW_DAYS', `
    ${html.slice(from, html.indexOf('function unavailableDaysNotice', from))}
    return isBeyondCatchupWindow;
  `)(90);
  assert.equal(isBeyond('2026-08-12', '2026-12-23'), true);
  assert.equal(isBeyond('2026-09-24', '2026-12-23'), false);
});

test('an opened paper fills the screen on computers', () => {
  assert.match(html, /@media \(min-width: 900px\)[^{]*\{\s*\.paper-quickview-dialog \{ width: 100%; display: grid;/);
  assert.match(html, /class="quickview-media"/);
  assert.match(html, /class="quickview-text"/);
});

test('follows match whole words and full author names only', () => {
  const from = html.indexOf('function buildFollowMatcher');
  const build = new Function(`
    ${searchSource}
    ${html.slice(from, html.indexOf('function followReasons', from))}
    return buildFollowMatcher;
  `)();
  const paper = { title: 'Black-hole growth in dusty dwarf galaxies', summary: 'Seen with JWST.', authors: ['Ana M. Ruiz', 'J. Wang', 'Roeland van der Berg'] };
  const hits = text => build(text).matches(paper);
  for (const text of ['black holes', 'Black Hole', 'jwst', 'dwarf galaxy', 'Ana Ruiz', 'A. Ruiz', 'J. Wang', 'Roeland van der Berg']) assert.equal(hits(text), true, text);
  for (const text of ['dust', 'hole growth rate', 'Jie Wang', 'Eva Ruiz', 'Wang', 'galax']) assert.equal(hits(text), false, text);
  assert.equal(build('BH').matches(paper), true);
  assert.deepEqual(['black hole', 'Ana Ruiz', 'JWST'].map(text => build(text).level(paper)), [2, 2, 1]);
});

test('text-mode LaTeX is shown as text while formulas are left alone', () => {
  const from = html.indexOf('function plainLatexText');
  const plain = new Function(`${html.slice(from, html.indexOf('function revivePaper', from))} return plainLatexText;`)();
  assert.equal(plain('the \\textit{Hubble Space Telescope} of Mrk\\,279, 5\\% of {\\it Gaia}'), 'the Hubble Space Telescope of Mrk 279, 5% of Gaia');
  assert.equal(plain('Fig.~3 has ~40 stars at $1\\,\\text{pc}~x$'), 'Fig. 3 has ~40 stars at $1\\,\\text{pc}~x$');
});

test('a search for one topic or name can be followed, a combined one cannot', () => {
  const from = html.indexOf('function followableSearch');
  const followable = new Function('cleanText', `
    ${searchSource}
    ${html.slice(from, html.indexOf('function renderFollowBar', from))}
    return followableSearch;
  `)(value => String(value || '').replace(/\s+/g, ' ').trim());
  assert.equal(followable('hot  Jupiter'), 'hot Jupiter');
  assert.equal(followable('"dark matter"'), 'dark matter');
  assert.equal(followable('author:"Ana Ruiz"'), 'Ana Ruiz');
  for (const query of ['', 'dust -review', 'gw OR ns', 'title:dust jets', 'cat:astro-ph.ga']) assert.equal(followable(query), '', query);
});

test('search understands other spellings, typos and loose wording', () => {
  const search = new Function(`${searchSource} return searchPapers;`)();
  const papers = [
    ['a', 'Star-forming galaxies in protoplanetary disc models', 'Reionisation and supernovae.'],
    ['b', 'Damped Lyman-$\\alpha$ absorbers', 'The value of $H_0$ is in tension.'],
    ['c', 'Atmospheres of exoplanets', 'Spectra of hot Jupiters.'],
    ['d', 'Hot gas is scattered', 'Measured during the survey.']
  ].map(([absId, title, summary]) => ({ absId, title, summary, authors: [], categories: [] }));
  const ids = query => search(papers, query).results.map(paper => paper.absId).join('');
  for (const [query, expected] of Object.entries({
    starforming: 'a', 'proto-planetary disk': 'a', reionization: 'a', 'SN': 'a', 'lyman alpha': 'b', 'Lyα': 'b', 'hubble constant': 'b',
    'exo planet': 'c', 'extrasolar planets': 'c', 'spectrum of a hot jupiter': 'c', atmopsheres: 'c', red: '', ring: ''
  })) assert.equal(ids(query), expected, query);
  assert.deepEqual(search(papers, 'starforming').corrections, [['starforming', 'star forming']]);
  assert.deepEqual(search(papers, 'exoplanit').corrections, [['exoplanit', 'exoplanets']]);
  assert.deepEqual(search(papers, 'hot jupiter flares').close.map(paper => paper.absId), ['c']);
  assert.equal(search(papers, 'hot -jupiter').results.map(paper => paper.absId).join(''), 'd');
});

test('telescopes, kind of work and public code are read from the abstract', () => {
  const from = html.indexOf('const FACILITIES = [');
  const facts = new Function(html.slice(from, html.indexOf('let searchHighlights', from)) + ' return paperFacts;')();
  const read = (title, summary) => facts({ title, summary });
  const names = text => read('', text).facilities.join();
  assert.equal(names('JWST/NIRSpec and HST spectra with Gaia astrometry.'), 'JWST,Hubble,Gaia');
  assert.equal(names('Surveys such as Rubin, Euclid, and Roman.'), 'Euclid,Roman,Rubin / LSST');
  for (const text of ['The Hubble constant at the Planck mass.', 'A Fermi gas and Fermi-Dirac statistics.', 'A Keplerian disc in Roman times.', 'A swift and fast act.', 'The Gelman-Rubin criterion.']) assert.equal(names(text), '', text);
  assert.equal(read('Discovery of a planet with TESS', 'We report the detection of a planet in TESS photometry.').kind, 'Observation');
  assert.equal(read('Inflation with a scalar field', 'We derive analytic solutions of the theory.').kind, 'Theory');
  assert.equal(read('Something', 'A sentence.').kind, '');
  const open = text => read('', text).open.join();
  assert.equal(open('The code is publicly available on GitHub.'), 'Public code');
  assert.equal(open('We release the catalog, which is publicly available.'), 'Public data');
  assert.equal(open('We present results using publicly available data.'), '');
  assert.equal(open('The data are not available.'), '');
});

function loadFilters(selectedCategory, filters) {
  const source = html.replaceAll('\r\n', '\n');
  const block = source.slice(source.indexOf('  const FILTER_GROUPS = ['), source.indexOf('  function runSearch(papers) {'));
  return new Function('selectedCategory', 'filters', 'savedFilters', `
    const SAVED_TAB_CODES = new Set(['saved']);
    const CATEGORIES = [{ code: 'all' }, { code: 'astro-ph.GA', short: 'Galaxies' }];
    const KINDS = [['Theory'], ['Observation']], KIND_LABELS = {}, FACILITIES = [['JWST'], ['Euclid']];
    const readingStates = new Map([['b', 'queue']]), favorites = new Set(['c']);
    const isHandled = id => id !== 'a';
    const paperFacts = p => p.facts, paperFigures = p => p.figures;
    ${block}
    return matchesFilters;
  `)(selectedCategory, selectedCategory === 'saved' ? { kind: ['Review'] } : filters, selectedCategory === 'saved' ? filters : {});
}

test('filters combine: any value within a group, every group together', () => {
  const papers = [
    { absId: 'a', categories: ['astro-ph.GA'], figures: [1], facts: { kind: 'Observation', facilities: ['JWST'], open: [] } },
    { absId: 'b', categories: ['astro-ph.CO'], figures: [], facts: { kind: 'Observation', facilities: ['Euclid'], open: ['Public code'] } },
    { absId: 'c', categories: ['astro-ph.GA'], figures: [1], facts: { kind: 'Theory', facilities: [], open: [] } }
  ];
  const ids = (view, filters, except) => papers.filter(p => loadFilters(view, filters)(p, except)).map(p => p.absId).join('');
  assert.equal(ids('all', {}), 'abc');
  assert.equal(ids('all', { facility: ['JWST', 'Euclid'] }), 'ab');
  assert.equal(ids('all', { facility: ['JWST', 'Euclid'], open: ['Public code'] }), 'b');
  assert.equal(ids('all', { state: ['unviewed', 'favorite'] }), 'ac');
  // Chip counts leave out their own group.
  assert.equal(ids('all', { kind: ['Theory'], figures: ['with'] }, 'kind'), 'ac');
  // Reading lists ignore the daily list's filters and the reading status; subjects apply only there.
  assert.equal(ids('saved', { state: ['unviewed'], subject: ['astro-ph.GA'] }), 'ac');
  assert.equal(ids('all', { subject: ['astro-ph.GA'] }), 'abc');
});

test('filters are saved, older saved settings still load, and labels are explained', () => {
  assert.match(html, /const saved = s\.filters \|\| \{ state: s\.readingFilter/);
  assert.match(html, /read automatically from titles and abstracts/);
  assert.match(html, /id="filterBar"/);
});

test('sync has a clear on and off state and can be turned off', () => {
  for (const id of ['syncStart', 'syncHaveCode', 'syncJoin', 'syncCopyButton', 'syncNow', 'syncStop']) assert.match(html, new RegExp('id="' + id + '"'));
  assert.match(html, /localStorage\.removeItem\('arxivSyncCode'\)/);
  assert.match(html, /if \(code !== syncCode\) return;/);
});

test('phones get a bottom bar, bottom sheets, a working back gesture and swipes', () => {
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /\.saved-tabs \{ position: fixed; inset: auto 0 0;/);
  assert.match(html, /\.settings-panel, \.filter-panel \{ position: fixed; inset: auto 0 0;/);
  assert.match(html, /history\.pushState\(\{ layer: true \}, ''\)/);
  assert.match(html, /addEventListener\('popstate'/);
  assert.match(html, /onSwipe\(document\.getElementById\('paperQuickViewBody'\)/);
  assert.match(html, /onSwipe\(document\.getElementById\('figureStage'\)/);
  assert.equal((html.match(/data-close-sheet/g) || []).length >= 3, true);
});

test('readable pages cover days and topics, escape text and list no replacements', () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'arxiv-pages-'));
  const paper = (n, extra = {}) => ({ absId: '2612.0000' + n, title: 'Paper ' + n, summary: 'We observe a galaxy with JWST.', authors: ['A', 'B', 'C', 'D'], categories: ['astro-ph.GA'], ...extra });
  try {
    writeFileSync(join(dataDir, '2026-12-21.json'), JSON.stringify({ papersBySection: { new: [1, 2, 3].map(n => paper(n)), cross: [], repl: [paper(9)] } }));
    writeFileSync(join(dataDir, '2026-12-22.json'), JSON.stringify({ papersBySection: {
      new: [paper(4, { title: '<b>$z<1$</b> & "more"', thumbnailUrl: 'https://arxiv.org/html/a.png' }), paper(5, { thumbnailUrl: 'https://example.com/a.png' })],
      cross: [paper(6, { categories: ['gr-qc', 'astro-ph.HE'], summary: 'Nothing.' })], repl: [] } }));
    writeFileSync(join(dataDir, 'latest.json'), '{}');
    const pages = new Map(buildPages({ indexHtml: html, dataDir }).map(page => [page.path, page.html]));
    assert.deepEqual([...pages.keys()], ['days/', 'topics/', 'topics/jwst/', 'topics/galaxies/', 'days/2026-12-22/', 'days/2026-12-21/']);
    const day = pages.get('days/2026-12-22/');
    assert.match(day, /3 new astrophysics papers announced on arXiv on Tuesday, 22 December 2026, including work with JWST \(2\)\./);
    assert.match(day, /&lt;b&gt;\$z&lt;1\$&lt;\/b&gt; &amp; &quot;more&quot;/);
    assert.match(day, /<link rel="canonical" href="https:\/\/fuzhh8\.github\.io\/arxiv-headlines\/days\/2026-12-22\/">/);
    assert.match(day, /href="\.\.\/\.\.\/\?day=2026-12-22"/);
    assert.match(day, /Cross-listed from other fields <small>1/);
    assert.match(day, /A, B, C and 1 more/);
    assert.doesNotMatch(day, /example\.com/);
    assert.doesNotMatch(pages.get('days/2026-12-21/'), /Paper 9/);
    assert.match(pages.get('topics/jwst/'), /5 new astrophysics papers from the week to 22 December 2026 mention or use JWST/);
    assert.match(renderSitemap([{ path: '', lastmod: '2026-12-22' }]), /<loc>https:\/\/fuzhh8\.github\.io\/arxiv-headlines\/<\/loc><lastmod>2026-12-22/);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
  assert.equal(excerpt('one two $a b c$ three', 12), 'one two…');
});

test('the home page describes itself and links to the readable pages', () => {
  assert.match(html, /<meta name="description" content="[^"]{80,170}"/);
  assert.match(html, /<link rel="canonical" href="https:\/\/fuzhh8\.github\.io\/arxiv-headlines\/"/);
  for (const path of ['days/', 'topics/']) assert.ok(html.includes('<a href="https://fuzhh8.github.io/arxiv-headlines/' + path + '">Papers by'));
  assert.match(html, /URLSearchParams\(location\.search\)\.get\('day'\)/);
});

test('double hyphens become dashes outside formulas', () => {
  const { plainLatexText } = readAppCode(html);
  assert.equal(plainLatexText('black hole--white dwarf at $z$--8 and $a--b$'), 'black hole–white dwarf at $z$–8 and $a--b$');
});
