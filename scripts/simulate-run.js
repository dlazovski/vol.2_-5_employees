#!/usr/bin/env node
'use strict';

/*
 * End-to-end dry run of the workflow logic.
 *
 * It executes the Code node sources *as they appear in the built workflow JSON*
 * inside a minimal fake n8n runtime, with ScrapingBee and Google Sheets mocked.
 * The graph walk mirrors workflow/companywall-scraper.json: same node order,
 * same IF conditions, same loop-backs.
 *
 * What this proves: the pagination loop terminates, the render_js retry fires
 * once and only once, failures become Errors rows instead of aborting the run,
 * and EMBS deduplication works against both the sheet and the current run.
 * What it cannot prove: that the selectors match the real site.
 *
 * Usage: node scripts/simulate-run.js
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const WF = require(path.join(ROOT, 'workflow', 'companywall-scraper.json'));
const FIX = path.join(ROOT, 'fixtures');
const fixture = (f) => fs.readFileSync(path.join(FIX, f), 'utf8');

/* ---------------- fake n8n runtime ---------------- */

const staticData = {};
const lastOutput = new Map();

function getNodeCode(name) {
  const node = WF.nodes.find((n) => n.name === name);
  if (!node) throw new Error('No such node in workflow JSON: ' + name);
  return node.parameters.jsCode;
}

function runCodeNode(name, inputItems) {
  const items = inputItems.map((i) => (i && i.json !== undefined ? i : { json: i }));
  const sandbox = {
    console,
    $getWorkflowStaticData: () => staticData,
    $execution: { id: 'sim-execution-1' },
    $input: {
      all: () => items,
      first: () => items[0] || { json: {} }
    },
    $: (nodeName) => {
      const out = lastOutput.get(nodeName);
      if (!out) throw new Error(`Node "${nodeName}" has no output yet (referenced from "${name}")`);
      return { first: () => out[0], all: () => out, last: () => out[out.length - 1] };
    }
  };
  const script = new vm.Script('(function(){\n' + getNodeCode(name) + '\n})()');
  const result = script.runInNewContext(sandbox, { timeout: 15000 });
  const normalised = (result || []).map((r) => (r && r.json !== undefined ? r : { json: r }));
  lastOutput.set(name, normalised);
  return normalised;
}

/* ---------------- mocked ScrapingBee ---------------- */

const httpCalls = [];

const SEARCH_PAGES = {
  1: fixture('search-page-anchors.html'),
  2: fixture('search-page-json.html'),
  3: fixture('search-page-empty.html')
};

const O = 'https://www.companywall.com.mk';
const PROFILES = {
  /* plain fetch -> body, or a function of render_js */
  [`${O}/kompanija/%D0%B0%D0%BF%D1%82%D0%B5%D0%BA%D0%B0-%D1%84%D0%B0%D1%80%D0%BC%D0%B0%D0%BA%D0%BE%D0%BD-%D1%88%D1%82%D0%B8%D0%BF/MMAlYNAR`]:
    () => fixture('profile-table-layout.html'),
  [`${O}/kompanija/techno-soft-kocani/BB22CC3`]:
    () => fixture('profile-dl-layout.html'),
  [`${O}/kompanija/pekara-sonce-berovo/CC33DD4`]:
    () => fixture('profile-inline-layout.html'),
  /* JS-only page: empty shell unless render_js=true */
  [`${O}/kompanija/popularna-kompanija-edna/AAAA111`]:
    (js) => js ? fixture('profile-dl-layout.html').replace('7123456', '7999999') : fixture('profile-js-shell.html'),
  /* hard HTTP failure on every attempt */
  [`${O}/kompanija/popularna-kompanija-dve/DDDD444`]:
    () => { throw new Error('HTTP 500 - ScrapingBee upstream failure'); },
  [`${O}/kompanija/firma-eden/EE55FF6`]:
    () => fixture('profile-inline-layout.html').replace('5551112', '5000001'),
  /* ScrapingBee error body (200 with JSON payload) on both attempts */
  [`${O}/kompanija/firma-dva/GG77HH8`]:
    () => '{"message":"Cannot render page, target returned 403"}'
};

function scrapingBee(targetUrl, renderJs) {
  httpCalls.push({ url: targetUrl, render_js: renderJs });
  const isSearch = targetUrl.indexOf('/prebaruvanje') !== -1;
  if (isSearch) {
    const m = /[?&]p=(\d+)/.exec(targetUrl);
    const page = m ? parseInt(m[1], 10) : 1;
    return SEARCH_PAGES[page] !== undefined ? SEARCH_PAGES[page] : fixture('search-page-empty.html');
  }
  const handler = PROFILES[targetUrl];
  if (!handler) throw new Error('HTTP 404 - unmapped profile URL in simulation: ' + targetUrl);
  return handler(renderJs === 'true');
}

/* ---------------- mocked Google Sheets ---------------- */

const sheet = {
  Companies: [
    /* one row already present -> must be skipped as a duplicate */
    { City: 'Штип', 'Company Name': 'ПЗУ АПТЕКА ФАРМАКОН ШТИП', EMBS: '6543210' }
  ],
  Errors: []
};

const appended = [];
const errorRows = [];

/* ---------------- graph walk ---------------- */

const CONFIG = {
  city_name: 'Штип',
  base_search_url: O + '/prebaruvanje?cr=MKD&c=1517&xpnd=true',
  start_page: 1,
  max_pages: 200,
  append_page_param_on_page_one: true,
  delay_seconds: 1.5,
  spreadsheet_id: 'SIMULATED',
  sheet_tab: 'Companies',
  errors_tab: 'Errors'
};

lastOutput.set('Config', [{ json: CONFIG }]);

runCodeNode('Init Run', sheet.Companies.map((r) => ({ json: r })));

/* --- pagination loop --- */
let guard = 0;
let paginationAction = '';
for (;;) {
  if (++guard > 50) throw new Error('Simulated pagination loop did not terminate');
  const req = runCodeNode('Build Search Request', [{ json: {} }])[0].json;
  const html = scrapingBee(req.target_url, req.render_js);
  const out = runCodeNode('Parse Search Page', [{ json: { data: html } }])[0].json;
  paginationAction = out.action;
  if (out.action === 'done') break;
}

const profileItems = runCodeNode('Emit Profile URLs', [{ json: {} }]);

/* --- profile loop (SplitInBatches, batch size 1) --- */
if (profileItems[0].json._status === 'no_profiles') {
  const row = runCodeNode('Build Search Error Row', profileItems)[0].json;
  errorRows.push(row);
} else {
  for (const item of profileItems) {
    let request = runCodeNode('Build Profile Request', [item])[0].json;
    let parsed;
    let attempts = 0;

    for (;;) {
      if (++attempts > 3) throw new Error('render_js retry loop did not terminate for ' + request.profile_url);
      let body;
      try {
        body = scrapingBee(request.target_url, request.render_js);
      } catch (e) {
        /* mirrors the HTTP node's error output after its 3 retries */
        parsed = { _status: 'http_error', json: { error: { message: e.message } } };
        break;
      }
      parsed = runCodeNode('Parse Profile', [{ json: { data: body } }])[0].json;
      if (parsed._status !== 'needs_js') break;
      request = runCodeNode('Build Profile Request', [{ json: parsed }])[0].json;
    }

    if (parsed._status === 'http_error') {
      errorRows.push(runCodeNode('Build Error Row', [parsed.json])[0].json);
      continue;
    }
    if (parsed._status !== 'ok') {
      errorRows.push(runCodeNode('Build Error Row', [{ json: parsed }])[0].json);
      continue;
    }
    const filtered = runCodeNode('Filter New EMBS', [{ json: parsed }])[0].json;
    if (!filtered._skip) appended.push(filtered);
  }
}

const summary = runCodeNode('Run Summary', [{ json: {} }])[0].json;

/* ---------------- assertions ---------------- */

let passed = 0;
const failures = [];
const check = (label, actual, expected) => {
  if (String(actual) === String(expected)) { passed++; return; }
  failures.push(`${label}\n    expected: ${JSON.stringify(expected)}\n    actual:   ${JSON.stringify(actual)}`);
};

check('pagination terminated with done', paginationAction, 'done');
check('search pages fetched', httpCalls.filter((c) => c.url.indexOf('/prebaruvanje') !== -1).length, 3);
check('page 1 carries &p=1', /[?&]p=1(&|$)/.test(httpCalls[0].url), true);
check('profile URLs collected', profileItems.length, 7);

check('rows appended', appended.length, 4);
check('duplicate skipped (EMBS already in sheet)', summary.stats.skippedDuplicate, 1);
check('error rows written', errorRows.length, 2);
check('errors did not abort the run', appended.length + errorRows.length >= 6, true);

const embsAppended = appended.map((r) => r.embs).sort().join(',');
check('appended EMBS set', embsAppended, '5000001,5551112,7123456,7999999');

check('render_js retried exactly once for the JS-only page',
  httpCalls.filter((c) => c.url.indexOf('AAAA111') !== -1 && c.render_js === 'true').length, 1);
check('no render_js call for pages that parsed plainly',
  httpCalls.filter((c) => c.url.indexOf('BB22CC3') !== -1 && c.render_js === 'true').length, 0);
check('ScrapingBee error body retried with render_js then failed',
  httpCalls.filter((c) => c.url.indexOf('GG77HH8') !== -1).length, 2);

check('every appended row has a city', appended.every((r) => r.city === 'Штип'), true);
check('every appended row has a profile URL', appended.every((r) => /^https:\/\//.test(r.profile_url)), true);
check('every error row has all four columns',
  errorRows.every((r) => r.city !== undefined && r.profile_url !== undefined
    && r.error_message && r.timestamp), true);
check('http failure error row recovered the URL from the request node',
  errorRows.some((r) => r.profile_url.indexOf('DDDD444') !== -1), true);
check('summary is a single QC line', /^QC SUMMARY/.test(summary.error_message), true);

console.log('\n--- simulated run ---');
console.log('HTTP calls        :', httpCalls.length);
console.log('appended rows     :', appended.length);
console.log('error rows        :', errorRows.length);
console.log('QC summary        :', summary.error_message);
console.log('errors            :', errorRows.map((r) => `${r.profile_url.slice(-8)} -> ${r.error_message.slice(0, 70)}`).join('\n                    '));
console.log('---------------------\n');

if (failures.length) {
  console.error(`${failures.length} FAILED / ${passed} passed\n`);
  failures.forEach((f, i) => console.error(`${i + 1}. ${f}\n`));
  process.exit(1);
}
console.log(`All ${passed} simulation assertions passed.`);
