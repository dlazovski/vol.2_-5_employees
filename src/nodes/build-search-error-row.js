/* n8n Code node: "Build Search Error Row"  (Run Once for All Items)
 * Only runs when the whole city produced zero profile URLs, which almost always
 * means a wrong search URL or changed markup rather than an empty city.
 */


const sd = $getWorkflowStaticData('global');
const st = sd.cw;
const j = $input.first().json || {};

const pages = (st && st.pages ? st.pages : []).map((p) =>
  'p' + p.page + '(js=' + p.render_js + ',links=' + p.links_on_page + ',stop=' + (p.stop_reason || '-') + ')'
).join(' ');

return [{
  json: {
    city: j.city || (st ? st.city : ''),
    profile_url: (st ? st.baseUrl : ''),
    error_message: 'NO PROFILES COLLECTED. ' + (j.message || '') + ' Pages: ' + (pages || 'none'),
    timestamp: new Date().toISOString()
  }
}];
