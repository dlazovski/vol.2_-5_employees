/* n8n Code node: "Init Run"  (Run Once for All Items)
 * Input : rows already present in the Google Sheet (from "Read Existing Rows")
 * Output: one item that seeds the pagination loop
 * Also  : resets the run-scoped state held in workflow static data
 */


const cfg = $('Config').first().json;

const city = String(cfg.city_name || '').trim();
const baseUrl = String(cfg.base_search_url || '').trim();

if (!city) throw new Error('Config: "city_name" is empty.');
if (!/^https?:\/\//i.test(baseUrl)) {
  throw new Error('Config: "base_search_url" must be a full https:// search URL without the &p= parameter.');
}
if (/[?&]p=/.test(baseUrl)) {
  throw new Error('Config: "base_search_url" still contains a &p= page parameter - remove it, the workflow adds it per page.');
}

/* EMBS values already in the sheet -> deduplication set. */
const existing = {};
let existingRows = 0;
for (const item of $input.all()) {
  const row = item.json || {};
  for (const key of Object.keys(row)) {
    if (String(key).trim().toUpperCase() !== 'EMBS') continue;
    const v = String(row[key] === null || row[key] === undefined ? '' : row[key]).replace(/\D+/g, '');
    if (v) { existing[v] = true; existingRows++; }
  }
}

const state = {
  runId: String($execution.id),
  city: city,
  baseUrl: baseUrl,
  page: Math.max(1, parseInt(cfg.start_page, 10) || 1),
  maxPages: Math.max(1, parseInt(cfg.max_pages, 10) || 200),
  appendPageParamOnPageOne: cfg.append_page_param_on_page_one !== false,
  retriedJs: false,
  prevKey: '',
  iterations: 0,
  links: [],
  pages: [],
  existing: existing,
  seen: {},
  stats: {
    searchPagesFetched: 0,
    searchJsRetries: 0,
    profilesFound: 0,
    profilesParsed: 0,
    profileJsRetries: 0,
    appended: 0,
    skippedDuplicate: 0,
    errors: 0,
    missingByField: {}
  }
};

const sd = $getWorkflowStaticData('global');
sd.cw = state;

return [{
  json: {
    city: city,
    base_search_url: baseUrl,
    start_page: state.page,
    max_pages: state.maxPages,
    existing_embs_in_sheet: Object.keys(existing).length,
    existing_rows_scanned: existingRows,
    run_id: state.runId
  }
}];
