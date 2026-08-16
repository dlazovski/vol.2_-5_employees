/* n8n Code node: "Build Profile Request"  (Run Once for All Items)
 * Two possible inputs:
 *   1. an item from "Loop Over Profiles"  -> first attempt, render_js=false
 *   2. an item from "Needs JS Retry?"     -> second attempt, render_js=true
 */


const sd = $getWorkflowStaticData('global');
const st = sd.cw;

return $input.all().map((item) => {
  const j = item.json || {};
  const retry = j._retry_js === true;
  if (retry) st.stats.profileJsRetries++;

  const request = {
    target_url: j.profile_url,
    render_js: retry ? 'true' : 'false',
    attempt: retry ? 'render_js' : 'plain',
    profile_url: j.profile_url,
    city: j.city || (st ? st.city : ''),
    index: j.index || 0,
    of: j.of || 0
  };

  /* The loop handles one company at a time, so the downstream nodes can read
   * the in-flight request from run state instead of relying on item pairing. */
  st.current = request;

  return { json: request };
});
