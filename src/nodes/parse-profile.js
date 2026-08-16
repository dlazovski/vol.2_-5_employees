/* n8n Code node: "Parse Profile"  (Run Once for All Items)
 * Input : raw HTML of one company profile page
 * Output: one item, _status = ok | needs_js | parse_failed
 * Never throws: a bad page becomes an Errors-tab row instead of a failed run.
 */

// @inline ../lib/parsers.js

const sd = $getWorkflowStaticData('global');
const st = sd.cw;
const req = (st && st.current) ? st.current : {};
const city = req.city || (st ? st.city : '');
const profileUrl = req.profile_url || '';
const triedJs = String(req.render_js) === 'true';

let html = '';
try {
  const raw = $input.first().json || {};
  html = typeof raw.data === 'string' ? raw.data
    : (typeof raw.body === 'string' ? raw.body : '');
} catch (e) {
  html = '';
}

const fail = (message, extra) => [{
  json: Object.assign({
    _status: 'parse_failed',
    city: city,
    profile_url: profileUrl,
    error_message: message,
    render_js_used: triedJs
  }, extra || {})
}];

const beeError = isScrapingBeeError(html);
if (beeError) {
  if (!triedJs) {
    return [{ json: { _status: 'needs_js', _retry_js: true, profile_url: profileUrl, city: city, reason: 'ScrapingBee error body on plain fetch' } }];
  }
  return fail('ScrapingBee error response: ' + beeError);
}

let parsed;
try {
  parsed = parseProfile(html, { city: city });
} catch (e) {
  return fail('Parser exception: ' + (e && e.message ? e.message : String(e)));
}

if (parsed.needsJs && !triedJs) {
  return [{
    json: {
      _status: 'needs_js',
      _retry_js: true,
      profile_url: profileUrl,
      city: city,
      reason: 'no company name and no EMBS in plain HTML (html length ' + parsed.htmlLength + ')'
    }
  }];
}

if (!parsed.fields.embs) {
  return fail(
    'EMBS not found on page (render_js=' + triedJs + ', html ' + parsed.htmlLength + ' bytes, '
    + parsed.lineCount + ' text lines). Missing fields: ' + parsed.missing.join(', '),
    { company_name: parsed.fields.company_name }
  );
}

/* QC: count blank fields per field name so the run summary can flag selector drift. */
st.stats.profilesParsed++;
for (const key of parsed.missing) {
  st.stats.missingByField[key] = (st.stats.missingByField[key] || 0) + 1;
}

return [{
  json: {
    _status: 'ok',
    city: city,
    company_name: parsed.fields.company_name,
    embs: parsed.fields.embs,
    tax_number: parsed.fields.tax_number,
    email: parsed.fields.email,
    phone: parsed.fields.phone,
    owners: parsed.fields.owners,
    nkz: parsed.fields.nkz,
    address: parsed.fields.address,
    profile_url: profileUrl,
    _render_js_used: triedJs,
    _missing_fields: parsed.missing.join(','),
    _strategies: parsed.strategies
  }
}];
