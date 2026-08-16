#!/usr/bin/env node
'use strict';

/*
 * Builds workflow/companywall-scraper.json from the Code node sources in src/.
 *
 * The parser library (src/lib/parsers.js) is inlined into every Code node that
 * carries a `// @inline ../lib/parsers.js` marker, so the parsers live in one
 * testable file while each n8n Code node stays fully self contained.
 *
 * Usage: node scripts/build-workflow.js
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const NODES_DIR = path.join(ROOT, 'src', 'nodes');
const LIB_PATH = path.join(ROOT, 'src', 'lib', 'parsers.js');
const OUT_PATH = path.join(ROOT, 'workflow', 'companywall-scraper.json');

const SCRAPINGBEE_CRED = { id: 'REPLACE_WITH_SCRAPINGBEE_CREDENTIAL_ID', name: 'ScrapingBee api_key (HTTP Query Auth)' };
const SHEETS_CRED = { id: 'REPLACE_WITH_GOOGLE_SHEETS_CREDENTIAL_ID', name: 'Google Sheets account' };

const DEFAULT_CITY = 'Штип';
const DEFAULT_SEARCH_URL =
  'https://www.companywall.com.mk/prebaruvanje?cr=MKD&n=&mv=&r=2&c=1517&cp=&at=&area=&subarea=&sbjact=t' +
  '&blckd=&dbf=&dbt=&type=&bly=2025&dsm[0].Code=201&dsm[0].From=0&dsm[0].To=0&dsm[1].Code=48&dsm[1].From=1' +
  '&dsm[1].To=5&dsm[-1].Code=0&dsm[-1].From=0&dsm[-1].To=0&distinctcodes=&xpnd=true';

/* Deterministic, UUID-shaped node IDs so rebuilds produce a stable diff. */
let idCounter = 0;
function uid() {
  idCounter += 1;
  return '00000000-0000-4000-8000-' + idCounter.toString(16).padStart(12, '0');
}

function loadLib() {
  let src = fs.readFileSync(LIB_PATH, 'utf8');
  src = src.replace(/^'use strict';\s*/, '');
  const cut = src.indexOf('if (typeof module !== ');
  if (cut !== -1) src = src.slice(0, cut);
  return src.trim();
}

const LIB_SRC = loadLib();

/* Only nodes that actually parse HTML carry the inline marker - copying the
 * library into the bookkeeping nodes too would triple the import size. */
const PARSER_SYMBOLS = [
  'parseProfile', 'extractProfileLinks', 'extractTotalCount', 'hasNoResultsMarker',
  'isScrapingBeeError', 'htmlToLines', 'htmlToText', 'SITE_ORIGIN', 'cleanWhitespace',
  'decodeEntities', 'findLabelValue', 'findAllLabelValues', 'uniq'
];

function code(name) {
  const src = fs.readFileSync(path.join(NODES_DIR, `${name}.js`), 'utf8');
  const hasMarker = src.indexOf('// @inline ../lib/parsers.js') !== -1;

  if (!hasMarker) {
    const body = src.replace(/^\s*\/\*[\s\S]*?\*\//, '');
    const used = PARSER_SYMBOLS.filter((s) => new RegExp('\\b' + s + '\\s*\\(|\\b' + s + '\\b(?=[.,;)\\s])').test(body));
    if (used.length) {
      throw new Error(`${name}.js uses parser symbols (${used.join(', ')}) but has no // @inline ../lib/parsers.js marker`);
    }
    return src.trimEnd() + '\n';
  }

  /* The replacement must be a function: the library contains "$'" (inside a
   * regex string), which String.replace would treat as a substitution pattern. */
  return src
    .replace('// @inline ../lib/parsers.js', () =>
      '/* ---- inlined from src/lib/parsers.js by scripts/build-workflow.js ---- */\n' +
      LIB_SRC +
      '\n/* ---- end of inlined parser library ---- */'
    )
    .trimEnd() + '\n';
}

/* ------------------------------------------------------------------ */
/* Node factories                                                       */
/* ------------------------------------------------------------------ */

function codeNode(name, file, position) {
  return {
    parameters: { mode: 'runOnceForAllItems', jsCode: code(file) },
    id: uid('c'),
    name,
    type: 'n8n-nodes-base.code',
    typeVersion: 2,
    position
  };
}

function ifNode(name, leftValue, rightValue, position, operation) {
  return {
    parameters: {
      conditions: {
        options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
        conditions: [
          {
            id: uid('f'),
            leftValue,
            rightValue,
            operator: { type: 'string', operation: operation || 'equals' }
          }
        ],
        combinator: 'and'
      },
      looseTypeValidation: true,
      options: {}
    },
    id: uid('i'),
    name,
    type: 'n8n-nodes-base.if',
    typeVersion: 2,
    position
  };
}

function waitNode(name, position) {
  return {
    parameters: {
      amount: "={{ $('Config').first().json.delay_seconds }}",
      unit: 'seconds'
    },
    id: uid('w'),
    name,
    type: 'n8n-nodes-base.wait',
    typeVersion: 1.1,
    position,
    webhookId: uid('h')
  };
}

function scrapingBeeNode(name, position, extra) {
  return Object.assign({
    parameters: {
      url: 'https://app.scrapingbee.com/api/v1/',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpQueryAuth',
      sendQuery: true,
      queryParameters: {
        parameters: [
          { name: 'url', value: '={{ $json.target_url }}' },
          { name: 'render_js', value: '={{ $json.render_js }}' }
        ]
      },
      options: {
        timeout: 180000,
        response: { response: { responseFormat: 'text', outputPropertyName: 'data' } }
      }
    },
    id: uid('s'),
    name,
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.2,
    position,
    credentials: { httpQueryAuth: SCRAPINGBEE_CRED },
    retryOnFail: true,
    maxTries: 3,
    waitBetweenTries: 5000
  }, extra || {});
}

function schemaFor(columns) {
  return columns.map((c) => ({
    id: c,
    displayName: c,
    required: false,
    defaultMatch: false,
    display: true,
    type: 'string',
    canBeUsedToMatch: true,
    removed: false
  }));
}

function sheetsAppendNode(name, position, tabExpr, mapping) {
  return {
    parameters: {
      operation: 'append',
      documentId: {
        __rl: true,
        value: "={{ $('Config').first().json.spreadsheet_id }}",
        mode: 'id'
      },
      sheetName: { __rl: true, value: tabExpr, mode: 'name' },
      columns: {
        mappingMode: 'defineBelow',
        value: mapping,
        matchingColumns: [],
        schema: schemaFor(Object.keys(mapping)),
        attemptToConvertTypes: false,
        convertFieldsToString: true
      },
      options: {}
    },
    id: uid('g'),
    name,
    type: 'n8n-nodes-base.googleSheets',
    typeVersion: 4.5,
    position,
    credentials: { googleSheetsOAuth2Api: SHEETS_CRED },
    retryOnFail: true,
    maxTries: 3,
    waitBetweenTries: 5000
  };
}

const COMPANY_MAPPING = {
  City: '={{ $json.city }}',
  'Company Name': '={{ $json.company_name }}',
  EMBS: '={{ $json.embs }}',
  'Tax Number': '={{ $json.tax_number }}',
  Email: '={{ $json.email }}',
  Phone: '={{ $json.phone }}',
  'Owners/Managers': '={{ $json.owners }}',
  NKZ: '={{ $json.nkz }}',
  Address: '={{ $json.address }}',
  'Profile URL': '={{ $json.profile_url }}'
};

const ERROR_MAPPING = {
  City: '={{ $json.city }}',
  'Profile URL': '={{ $json.profile_url }}',
  'Error Message': '={{ $json.error_message }}',
  Timestamp: '={{ $json.timestamp }}'
};

const ERRORS_TAB = "={{ $('Config').first().json.errors_tab }}";

function stickyNote(name, content, position, size, colour) {
  return {
    parameters: { content, height: size[1], width: size[0], color: colour || 5 },
    id: uid(),
    name,
    type: 'n8n-nodes-base.stickyNote',
    typeVersion: 1,
    position
  };
}

/* ------------------------------------------------------------------ */
/* Workflow                                                             */
/* ------------------------------------------------------------------ */

const nodes = [
  {
    parameters: {},
    id: uid('t'),
    name: 'Manual Trigger',
    type: 'n8n-nodes-base.manualTrigger',
    typeVersion: 1,
    position: [-620, 300]
  },

  {
    parameters: {
      assignments: {
        assignments: [
          { id: uid('a'), name: 'city_name', value: DEFAULT_CITY, type: 'string' },
          { id: uid('a'), name: 'base_search_url', value: DEFAULT_SEARCH_URL, type: 'string' },
          { id: uid('a'), name: 'start_page', value: 1, type: 'number' },
          { id: uid('a'), name: 'max_pages', value: 200, type: 'number' },
          { id: uid('a'), name: 'append_page_param_on_page_one', value: true, type: 'boolean' },
          { id: uid('a'), name: 'delay_seconds', value: 1.5, type: 'number' },
          { id: uid('a'), name: 'spreadsheet_id', value: 'REPLACE_WITH_SPREADSHEET_ID', type: 'string' },
          { id: uid('a'), name: 'sheet_tab', value: 'Companies', type: 'string' },
          { id: uid('a'), name: 'errors_tab', value: 'Errors', type: 'string' }
        ]
      },
      includeOtherFields: false,
      options: {}
    },
    id: uid('v'),
    name: 'Config',
    type: 'n8n-nodes-base.set',
    typeVersion: 3.4,
    position: [-420, 300]
  },

  {
    parameters: {
      operation: 'read',
      documentId: { __rl: true, value: '={{ $json.spreadsheet_id }}', mode: 'id' },
      sheetName: { __rl: true, value: '={{ $json.sheet_tab }}', mode: 'name' },
      options: {}
    },
    id: uid('r'),
    name: 'Read Existing Rows',
    type: 'n8n-nodes-base.googleSheets',
    typeVersion: 4.5,
    position: [-220, 300],
    credentials: { googleSheetsOAuth2Api: SHEETS_CRED },
    alwaysOutputData: true,
    retryOnFail: true,
    maxTries: 3,
    waitBetweenTries: 5000
  },

  codeNode('Init Run', 'init-run', [-20, 300]),
  codeNode('Build Search Request', 'build-search-request', [180, 300]),
  scrapingBeeNode('Fetch Search Page', [380, 300]),
  codeNode('Parse Search Page', 'parse-search-page', [580, 300]),
  ifNode('Pagination Done?', '={{ $json.action }}', 'done', [780, 300]),
  waitNode('Wait Between Pages', [580, 500]),

  codeNode('Emit Profile URLs', 'emit-profile-urls', [980, 200]),
  ifNode('Any Profiles Found?', '={{ $json._status }}', 'ok', [1180, 200]),
  codeNode('Build Search Error Row', 'build-search-error-row', [1180, 500]),
  sheetsAppendNode('Append Search Error', [1380, 500], ERRORS_TAB, ERROR_MAPPING),

  {
    parameters: { batchSize: 1, options: { reset: false } },
    id: uid('b'),
    name: 'Loop Over Profiles',
    type: 'n8n-nodes-base.splitInBatches',
    typeVersion: 3,
    position: [1380, 200]
  },

  codeNode('Run Summary', 'run-summary', [1600, 40]),
  sheetsAppendNode('Append Run Summary', [1800, 40], ERRORS_TAB, ERROR_MAPPING),

  waitNode('Wait Between Profiles', [1600, 240]),
  codeNode('Build Profile Request', 'build-profile-request', [1800, 240]),
  scrapingBeeNode('Fetch Profile Page', [2000, 240], { onError: 'continueErrorOutput' }),
  codeNode('Parse Profile', 'parse-profile', [2200, 200]),
  ifNode('Needs JS Retry?', '={{ $json._status }}', 'needs_js', [2400, 200]),
  ifNode('Parse OK?', '={{ $json._status }}', 'ok', [2600, 260]),
  codeNode('Filter New EMBS', 'filter-new-embs', [2800, 180]),
  /* Compared as an explicit string so the branch never depends on how n8n
   * coerces a boolean in loose type validation. */
  ifNode('Is New Company?', "={{ $json._skip ? 'skip' : 'new' }}", 'new', [3000, 180]),
  sheetsAppendNode('Append Company Row', [3200, 120], "={{ $('Config').first().json.sheet_tab }}", COMPANY_MAPPING),

  codeNode('Build Error Row', 'build-error-row', [2200, 560]),
  sheetsAppendNode('Append Error Row', [2400, 560], ERRORS_TAB, ERROR_MAPPING),

  stickyNote(
    'Note - Switch city',
    '## 1. Switch city here\n\nEdit **only** `city_name` and `base_search_url` in the **Config** node '
    + 'before each run, then hit Execute Workflow.\n\n`base_search_url` must NOT contain `&p=` - the '
    + 'workflow appends the page parameter itself.\n\nAlso set `spreadsheet_id` once, and make sure the '
    + 'spreadsheet has a `Companies` tab and an `Errors` tab with their header rows.',
    [-640, -60], [420, 300], 4
  ),
  stickyNote(
    'Note - Pagination loop',
    '## 2. Pagination loop\n\nBuild -> Fetch -> Parse -> Done?\n\nNot done: wait, then loop back with '
    + '`p+1` (or the same page with `render_js=true` when the plain HTML had no company links).\n\n'
    + 'Stops on: zero links, zero *new* links, repeated page content, a no-results marker, or `max_pages`.',
    [180, -60], [700, 300], 5
  ),
  stickyNote(
    'Note - Profile loop',
    '## 3. Profile loop\n\nOne company at a time: wait -> fetch (plain) -> parse.\n\nNo name and no EMBS '
    + '=> automatic retry with `render_js=true`. Still unusable, or the HTTP call failed after 3 retries '
    + '=> a row on the **Errors** tab, and the loop carries on.\n\nDuplicates (EMBS already in the sheet) '
    + 'are skipped, not appended.',
    [1560, -140], [900, 320], 6
  )
];

const connections = {
  'Manual Trigger': { main: [[{ node: 'Config', type: 'main', index: 0 }]] },
  Config: { main: [[{ node: 'Read Existing Rows', type: 'main', index: 0 }]] },
  'Read Existing Rows': { main: [[{ node: 'Init Run', type: 'main', index: 0 }]] },
  'Init Run': { main: [[{ node: 'Build Search Request', type: 'main', index: 0 }]] },
  'Build Search Request': { main: [[{ node: 'Fetch Search Page', type: 'main', index: 0 }]] },
  'Fetch Search Page': { main: [[{ node: 'Parse Search Page', type: 'main', index: 0 }]] },
  'Parse Search Page': { main: [[{ node: 'Pagination Done?', type: 'main', index: 0 }]] },
  'Pagination Done?': {
    main: [
      [{ node: 'Emit Profile URLs', type: 'main', index: 0 }],
      [{ node: 'Wait Between Pages', type: 'main', index: 0 }]
    ]
  },
  'Wait Between Pages': { main: [[{ node: 'Build Search Request', type: 'main', index: 0 }]] },
  'Emit Profile URLs': { main: [[{ node: 'Any Profiles Found?', type: 'main', index: 0 }]] },
  'Any Profiles Found?': {
    main: [
      [{ node: 'Loop Over Profiles', type: 'main', index: 0 }],
      [{ node: 'Build Search Error Row', type: 'main', index: 0 }]
    ]
  },
  'Build Search Error Row': { main: [[{ node: 'Append Search Error', type: 'main', index: 0 }]] },
  'Loop Over Profiles': {
    main: [
      [{ node: 'Run Summary', type: 'main', index: 0 }],
      [{ node: 'Wait Between Profiles', type: 'main', index: 0 }]
    ]
  },
  'Run Summary': { main: [[{ node: 'Append Run Summary', type: 'main', index: 0 }]] },
  'Wait Between Profiles': { main: [[{ node: 'Build Profile Request', type: 'main', index: 0 }]] },
  'Build Profile Request': { main: [[{ node: 'Fetch Profile Page', type: 'main', index: 0 }]] },
  'Fetch Profile Page': {
    main: [
      [{ node: 'Parse Profile', type: 'main', index: 0 }],
      [{ node: 'Build Error Row', type: 'main', index: 0 }]
    ]
  },
  'Parse Profile': { main: [[{ node: 'Needs JS Retry?', type: 'main', index: 0 }]] },
  'Needs JS Retry?': {
    main: [
      [{ node: 'Build Profile Request', type: 'main', index: 0 }],
      [{ node: 'Parse OK?', type: 'main', index: 0 }]
    ]
  },
  'Parse OK?': {
    main: [
      [{ node: 'Filter New EMBS', type: 'main', index: 0 }],
      [{ node: 'Build Error Row', type: 'main', index: 0 }]
    ]
  },
  'Filter New EMBS': { main: [[{ node: 'Is New Company?', type: 'main', index: 0 }]] },
  'Is New Company?': {
    main: [
      [{ node: 'Append Company Row', type: 'main', index: 0 }],
      [{ node: 'Loop Over Profiles', type: 'main', index: 0 }]
    ]
  },
  'Append Company Row': { main: [[{ node: 'Loop Over Profiles', type: 'main', index: 0 }]] },
  'Build Error Row': { main: [[{ node: 'Append Error Row', type: 'main', index: 0 }]] },
  'Append Error Row': { main: [[{ node: 'Loop Over Profiles', type: 'main', index: 0 }]] }
};

const workflow = {
  name: 'CompanyWall.mk scraper (ScrapingBee -> Google Sheets)',
  nodes,
  connections,
  active: false,
  settings: { executionOrder: 'v1', saveManualExecutions: true, timezone: 'Europe/Skopje' },
  pinData: {},
  meta: { instanceId: 'companywall-scraper' },
  tags: []
};

/* ---- sanity checks before writing ---- */
const names = nodes.map((n) => n.name);
const dupes = names.filter((n, i) => names.indexOf(n) !== i);
if (dupes.length) throw new Error('Duplicate node names: ' + dupes.join(', '));

for (const [from, conn] of Object.entries(connections)) {
  if (!names.includes(from)) throw new Error('Connection from unknown node: ' + from);
  for (const output of conn.main) {
    for (const target of output) {
      if (!names.includes(target.node)) throw new Error('Connection to unknown node: ' + target.node);
    }
  }
}

fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
fs.writeFileSync(OUT_PATH, JSON.stringify(workflow, null, 2) + '\n', 'utf8');

console.log(
  'Wrote %s (%d nodes, %d connection sources, %d KB)',
  path.relative(ROOT, OUT_PATH),
  nodes.length,
  Object.keys(connections).length,
  Math.round(fs.statSync(OUT_PATH).size / 1024)
);
