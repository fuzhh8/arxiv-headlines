import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeUserStates } from '../user-store.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const start = html.indexOf('function paginationItems');
const end = html.indexOf('/* Saved-paper views */', start);
const dateStart = html.indexOf('function offsetDate');
const dateEnd = html.indexOf('function categoryToDataDir', dateStart);
const searchStart = html.indexOf('function normalizeSearchText');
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
  for (const [, source] of inlineScripts) new Function(source);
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
  const { normalizeSearchText, paperMatchesSearch, paperSearchScore } = new Function(`
    ${searchSource}
    return { normalizeSearchText, paperMatchesSearch, paperSearchScore };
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
  assert.ok(
    paperSearchScore(paper, 'neutron') > paperSearchScore(abstractOnly, 'neutron'),
    'title matches should rank above abstract-only matches'
  );
});

test('advanced search help documents supported query syntax', () => {
  assert.match(html, /id="searchHelpButton"/);
  assert.match(html, /id="searchHelpPanel"/);
  assert.match(html, /title:planet/);
  assert.match(html, /author:smith/);
  assert.match(html, /exoplanet OR biosignature/);
  assert.match(html, /function parseAdvancedQuery/);
  assert.match(html, /searchScore/);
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
  const local = { favorites: ['a', 'b'], readingStates: { x: 'queue', y: 'read' }, favoriteClock: { a: 1, b: 5 }, readingClock: { x: 9 } };
  const remote = { favorites: ['c'], readingStates: { y: 'queue', z: 'read' }, favoriteClock: { a: 2, b: 3 }, readingClock: { x: 4, y: 7 } };
  const merged = mergeSyncStates(local, remote);
  assert.deepEqual(merged, mergeUserStates(local, remote));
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
