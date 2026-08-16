/* n8n Code node: "Parse Search Page"  (Run Once for All Items)
 * Input : raw HTML of one search-results page (ScrapingBee response, text)
 * Output: one item describing what to do next -> action = next_page | retry_js | done
 */

// @inline ../lib/parsers.js

const sd = $getWorkflowStaticData('global');
const st = sd.cw;

/* What "Build Search Request" just asked for. Read from run state rather than
 * $('Build Search Request') so the loop does not depend on n8n's item pairing. */
const requestedPage = st.page;
const usedJs = st.retriedJs === true;

const raw = $input.first().json || {};
const html = typeof raw.data === 'string' ? raw.data
  : (typeof raw.body === 'string' ? raw.body : (typeof raw === 'string' ? raw : ''));

const beeError = isScrapingBeeError(html);
if (beeError) {
  throw new Error('ScrapingBee returned an error for search page ' + requestedPage + ': ' + beeError);
}

st.iterations = (st.iterations || 0) + 1;
st.stats.searchPagesFetched++;
if (usedJs) st.stats.searchJsRetries++;

const found = extractProfileLinks(html, SITE_ORIGIN);
const lines = htmlToLines(html);
const total = extractTotalCount(lines);
const noResultsMarker = hasNoResultsMarker(lines.join('\n'));

/* Which of this page's links have not been collected on an earlier page. */
const known = {};
for (const u of st.links) known[u] = true;
const newLinks = found.links.filter((u) => !known[u]);
for (const u of newLinks) st.links.push(u);

const pageKey = found.links.slice().sort().join('|').slice(0, 4000);

let action = 'next_page';
let stopReason = '';

if (st.iterations > st.maxPages * 2 + 5) {
  action = 'done';
  stopReason = 'iteration guard tripped (' + st.iterations + ' iterations)';
} else if (found.links.length === 0) {
  if (!usedJs && !noResultsMarker) {
    /* Nothing found and no explicit "no results" text: could be a JS-rendered list. */
    action = 'retry_js';
    stopReason = 'zero links without render_js - retrying with render_js=true';
  } else {
    action = 'done';
    stopReason = noResultsMarker
      ? 'no-results marker on page (' + noResultsMarker + ')'
      : 'zero company links returned';
  }
} else if (newLinks.length === 0) {
  action = 'done';
  stopReason = 'page returned only links already collected (pagination exhausted or clamped)';
} else if (pageKey && pageKey === st.prevKey) {
  action = 'done';
  stopReason = 'page content identical to previous page';
} else if (st.page >= st.maxPages) {
  action = 'done';
  stopReason = 'max_pages limit reached (' + st.maxPages + ')';
}

st.pages.push({
  page: requestedPage,
  render_js: usedJs ? 'true' : 'false',
  links_on_page: found.links.length,
  new_links: newLinks.length,
  strict_pattern: found.strict,
  total_count_text: total.raw,
  total_count: total.number,
  action: action,
  stop_reason: stopReason
});

if (action === 'retry_js') {
  st.retriedJs = true;
} else if (action === 'next_page') {
  st.prevKey = pageKey;
  st.retriedJs = false;
  st.page = st.page + 1;
}

/* Page 1 with nothing at all, even after render_js, means the selectors or the
 * search URL are wrong rather than the city being empty - flag it loudly. */
const suspect = action === 'done' && st.links.length === 0;

return [{
  json: {
    action: action,
    stop_reason: stopReason,
    suspect_no_results: suspect,
    page: requestedPage,
    render_js: usedJs ? 'true' : 'false',
    links_on_page: found.links.length,
    new_links: newLinks.length,
    collected_total: st.links.length,
    strict_link_pattern: found.strict,
    reported_total_count: total.number,
    reported_total_text: total.raw,
    html_length: String(html || '').length,
    city: st.city
  }
}];
