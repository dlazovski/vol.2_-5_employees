/* n8n Code node: "Build Error Row"  (Run Once for All Items)
 * Fed by the HTTP error output of "Fetch Profile Page" and by parse failures.
 * Normalises both shapes into the Errors-tab schema.
 */


const sd = $getWorkflowStaticData('global');
const st = sd.cw;

/* The in-flight request, recorded by "Build Profile Request". */
const req = (st && st.current) ? st.current : {};

return $input.all().map((item) => {
  const j = item.json || {};

  let message = j.error_message
    || (j.error && (j.error.message || j.error.description))
    || j.message
    || (typeof j.error === 'string' ? j.error : '')
    || 'Unknown failure while fetching or parsing the profile page';

  if (j.httpCode || j.statusCode) {
    message = 'HTTP ' + (j.httpCode || j.statusCode) + ': ' + message;
  }

  const url = j.profile_url || req.profile_url || '';
  const city = j.city || req.city || (st ? st.city : '');

  if (st) st.stats.errors++;

  return {
    json: {
      city: city,
      profile_url: url,
      error_message: String(message).slice(0, 900),
      timestamp: new Date().toISOString()
    }
  };
});
