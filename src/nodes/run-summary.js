/* n8n Code node: "Run Summary"  (Run Once for All Items)
 * Runs once, after the profile loop finishes. Produces a QC line that is written
 * to the Errors tab so every run leaves an auditable trace of what happened and
 * which fields came back blank most often (the early warning for selector drift).
 */


const sd = $getWorkflowStaticData('global');
const st = sd.cw || { stats: {}, pages: [], city: '' };
const s = st.stats || {};

const missing = Object.keys(s.missingByField || {})
  .sort((a, b) => s.missingByField[b] - s.missingByField[a])
  .map((k) => k + '=' + s.missingByField[k])
  .join(' ');

const parsed = s.profilesParsed || 0;
const warnings = [];
for (const key of Object.keys(s.missingByField || {})) {
  const share = parsed ? s.missingByField[key] / parsed : 0;
  /* Email and phone are legitimately absent on many companies; the rest are not. */
  const tolerated = key === 'email' || key === 'phone';
  if (!tolerated && share > 0.5) {
    warnings.push('VERIFY SELECTOR: "' + key + '" blank on ' + Math.round(share * 100) + '% of pages');
  }
}

const message = 'QC SUMMARY | search pages=' + (s.searchPagesFetched || 0)
  + ' (js retries=' + (s.searchJsRetries || 0) + ')'
  + ' | profiles found=' + (s.profilesFound || 0)
  + ' parsed=' + parsed
  + ' (js retries=' + (s.profileJsRetries || 0) + ')'
  + ' | appended=' + (s.appended || 0)
  + ' duplicates skipped=' + (s.skippedDuplicate || 0)
  + ' errors=' + (s.errors || 0)
  + ' | blank fields: ' + (missing || 'none')
  + (warnings.length ? ' | ' + warnings.join(' ; ') : '');

return [{
  json: {
    city: st.city,
    profile_url: '-',
    error_message: message,
    timestamp: new Date().toISOString(),
    stats: s,
    pages: st.pages,
    warnings: warnings
  }
}];
