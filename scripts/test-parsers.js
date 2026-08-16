#!/usr/bin/env node
'use strict';

/*
 * Offline tests for src/lib/parsers.js.
 *
 * The live site is not reachable from the build environment, so these fixtures
 * are hand-written approximations of three plausible markup styles (table, dl,
 * inline). They do not prove the selectors match companywall.com.mk - they prove
 * the parsers do not depend on any single markup style, which is the property
 * that matters when the real structure turns out to differ.
 *
 * Usage: node scripts/test-parsers.js
 */

const fs = require('fs');
const path = require('path');
const P = require('../src/lib/parsers.js');

const FIX = path.resolve(__dirname, '..', 'fixtures');
const read = (f) => fs.readFileSync(path.join(FIX, f), 'utf8');

let passed = 0;
const failures = [];

function check(label, actual, expected) {
  const ok = String(actual) === String(expected);
  if (ok) { passed++; return; }
  failures.push(`${label}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`);
}

function checkTrue(label, actual) {
  if (actual) { passed++; return; }
  failures.push(`${label}\n    expected truthy, got: ${JSON.stringify(actual)}`);
}

/* ------------------------------------------------------------------ */
/* Profile: table layout                                                */
/* ------------------------------------------------------------------ */
{
  const r = P.parseProfile(read('profile-table-layout.html'), { city: 'Штип' });
  const f = r.fields;
  check('table/name', f.company_name, 'ПЗУ АПТЕКА ФАРМАКОН ШТИП');
  check('table/embs', f.embs, '6543210');
  check('table/edb', f.tax_number, 'MK4029012501234');
  check('table/email', f.email, 'farmakon@example.mk');
  check('table/phone', f.phone, '032/391-201');
  check('table/nkz', f.nkz, '47.73 Трговија на мало со фармацевтски производи во специјализирани продавници');
  check('table/address', f.address, 'ул. Ванчо Прке бр. 12, 2000 Штип');
  check('table/owners', f.owners,
    'Сопственик: ВИТО МИТРОВСКИ (50.00%); Сопственик: АНА МИТРОВСКА (50.00%); Управител: ФИЛИП БЛАЖЕСКИ');
  check('table/needsJs', r.needsJs, false);
  check('table/missing', r.missing.length, 0);
  checkTrue('table/site email filtered out', f.email.indexOf('companywall') === -1);
}

/* ------------------------------------------------------------------ */
/* Profile: definition-list layout                                      */
/* ------------------------------------------------------------------ */
{
  const r = P.parseProfile(read('profile-dl-layout.html'), { city: 'Кочани' });
  const f = r.fields;
  check('dl/name', f.company_name, 'ТЕХНО СОФТ ДООЕЛ КОЧАНИ');
  check('dl/embs', f.embs, '7123456');
  check('dl/edb', f.tax_number, '4030012345678');
  check('dl/nkz', f.nkz, '62.01 Компјутерско програмирање');
  check('dl/address', f.address, 'бул. Кузман Јосифовски Питу бб, Кочани');
  check('dl/phones joined', f.phone, '033 123 456;070 987 654');
  check('dl/owners', f.owners, 'Управител: ГОРАН СТОЈАНОВ; Содружник: МАРИЈА ПЕТРОВА (75%)');
  check('dl/email blank is tolerated', f.email, '');
  check('dl/missing is email only', r.missing.join(','), 'email');
  check('dl/needsJs', r.needsJs, false);
}

/* ------------------------------------------------------------------ */
/* Profile: inline layout (label and value in the same text line)       */
/* ------------------------------------------------------------------ */
{
  const r = P.parseProfile(read('profile-inline-layout.html'), { city: 'Берово' });
  const f = r.fields;
  check('inline/name', f.company_name, 'ПЕКАРА СОНЦЕ ДОО БЕРОВО');
  check('inline/embs via regex tier', f.embs, '5551112');
  check('inline/edb via regex tier', f.tax_number, 'MK4057009501111');
  check('inline/nkz', f.nkz, '10.71 Производство на леб, свежи печива и колачи');
  check('inline/address', f.address, 'ул. Маршал Тито бр. 5, Берово');
  check('inline/phones split on comma', f.phone, '033/471-100;070/123-456');
  check('inline/email', f.email, 'kontakt@firma.com.mk');
  check('inline/owners deduped across styles', f.owners,
    'Управител: ГОРДАНА АНГЕЛОВА; Сопственик: ГОРДАНА АНГЕЛОВА (100.00%)');
  check('inline/missing', r.missing.length, 0);
}

/* ------------------------------------------------------------------ */
/* Profile: JS shell -> must ask for a render_js retry                  */
/* ------------------------------------------------------------------ */
{
  const r = P.parseProfile(read('profile-js-shell.html'), { city: 'Штип' });
  check('shell/needsJs', r.needsJs, true);
  check('shell/embs', r.fields.embs, '');
}

/* ------------------------------------------------------------------ */
/* Profile: empty / error bodies must not throw                         */
/* ------------------------------------------------------------------ */
{
  check('empty body needsJs', P.parseProfile('', {}).needsJs, true);
  check('null body needsJs', P.parseProfile(null, {}).needsJs, true);
  checkTrue('ScrapingBee error detected',
    P.isScrapingBeeError('{"message":"Invalid api key"}').length > 0);
  check('normal html is not an error', P.isScrapingBeeError('<html><body>ok</body></html>'), '');
  checkTrue('empty body flagged as error', P.isScrapingBeeError('').length > 0);
}

/* ------------------------------------------------------------------ */
/* Search results                                                       */
/* ------------------------------------------------------------------ */
{
  const html = read('search-page-anchors.html');
  const r = P.extractProfileLinks(html, P.SITE_ORIGIN);
  check('search/strict pattern used', r.strict, true);
  check('search/link count (query + fragment deduped)', r.links.length, 5);
  checkTrue('search/relative link absolutised',
    r.links.indexOf('https://www.companywall.com.mk/kompanija/techno-soft-kocani/BB22CC3') !== -1);
  checkTrue('search/query string stripped',
    r.links.indexOf('https://www.companywall.com.mk/kompanija/pekara-sonce-berovo/CC33DD4') !== -1);
  checkTrue('search/non-profile link excluded',
    r.links.every((u) => u.indexOf('/za-nas') === -1));

  const total = P.extractTotalCount(P.htmlToLines(html));
  check('search/total count parsed', total.number, 1234);
  check('search/no false no-results marker', P.hasNoResultsMarker(P.htmlToText(html)), '');
}

{
  const r = P.extractProfileLinks(read('search-page-json.html'), P.SITE_ORIGIN);
  check('search-json/link count', r.links.length, 2);
  checkTrue('search-json/escaped slashes unescaped',
    r.links.indexOf('https://www.companywall.com.mk/kompanija/firma-eden/EE55FF6') !== -1);
}

{
  const html = read('search-page-empty.html');
  const r = P.extractProfileLinks(html, P.SITE_ORIGIN);
  check('search-empty/zero links', r.links.length, 0);
  checkTrue('search-empty/no-results marker found',
    P.hasNoResultsMarker(P.htmlToText(html)).length > 0);
}

/* ------------------------------------------------------------------ */
/* Pagination stop logic (mirrors "Parse Search Page")                  */
/* ------------------------------------------------------------------ */
{
  const collected = [];
  const decide = (links, renderJs, marker) => {
    const known = {};
    collected.forEach((u) => { known[u] = true; });
    const fresh = links.filter((u) => !known[u]);
    fresh.forEach((u) => collected.push(u));
    if (links.length === 0) return (renderJs !== 'true' && !marker) ? 'retry_js' : 'done';
    if (fresh.length === 0) return 'done';
    return 'next_page';
  };

  check('stop/page 1 with results', decide(['a', 'b', 'c'], 'false', ''), 'next_page');
  check('stop/page 2 new results', decide(['d', 'e'], 'false', ''), 'next_page');
  check('stop/page 3 repeats page 2 (site clamps p)', decide(['d', 'e'], 'false', ''), 'done');
  check('stop/zero links without js -> retry', decide([], 'false', ''), 'retry_js');
  check('stop/zero links with js -> done', decide([], 'true', ''), 'done');
  check('stop/zero links + marker -> done', decide([], 'false', 'нема резултат'), 'done');
  check('stop/footer-only page stops immediately', decide(['a'], 'false', ''), 'done');
}

/* ------------------------------------------------------------------ */
/* Text helpers                                                         */
/* ------------------------------------------------------------------ */
{
  check('entities/nbsp+amp', P.cleanWhitespace(P.decodeEntities('А&nbsp;&amp;&nbsp;Б')), 'А & Б');
  check('entities/numeric', P.decodeEntities('&#1064;&#x442;&#x438;&#x43F;'), 'Штип');
  check('lines/script stripped',
    P.htmlToLines('<div>А</div><script>var x="Б";</script><div>В</div>').join('|'), 'А|В');
  check('labelRest/same line', P.labelRest('ЕМБС: 1234567', 'ЕМБС'), '1234567');
  check('labelRest/bare label', P.labelRest('ЕМБС', 'ЕМБС'), '');
  check('labelRest/no match', P.labelRest('ЕМБСХ 1234567', 'ЕМБС'), null);
  check('labelRest/different label', P.labelRest('ЕДБ: 1', 'ЕМБС'), null);
}

/* ------------------------------------------------------------------ */

if (failures.length) {
  console.error(`\n${failures.length} FAILED / ${passed} passed\n`);
  failures.forEach((f, i) => console.error(`${i + 1}. ${f}\n`));
  process.exit(1);
}
console.log(`All ${passed} parser assertions passed.`);
