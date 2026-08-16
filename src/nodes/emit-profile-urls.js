/* n8n Code node: "Emit Profile URLs"  (Run Once for All Items)
 * Turns the collected profile URLs into one item each, ready for the profile loop.
 */

const sd = $getWorkflowStaticData('global');
const st = sd.cw;
const links = Array.from(new Set((st.links || []).map((u) => String(u).trim()).filter(Boolean)));

st.stats.profilesFound = links.length;

if (links.length === 0) {
  return [{
    json: {
      _status: 'no_profiles',
      city: st.city,
      base_search_url: st.baseUrl,
      pages_log: st.pages,
      message: 'No company profile links were collected for this city. '
        + 'Check base_search_url, and verify that profile links still match "/kompanija/<slug>/<id>".'
    }
  }];
}

return links.map((url, i) => ({
  json: {
    _status: 'ok',
    profile_url: url,
    city: st.city,
    index: i + 1,
    of: links.length
  }
}));
