/* n8n Code node: "Build Search Request"  (Run Once for All Items)
 * Entry point of the pagination loop. Reached from "Init Run" on the first
 * iteration and from "Wait Between Pages" on every following iteration.
 */


const sd = $getWorkflowStaticData('global');
const st = sd.cw;

if (!st) throw new Error('Pagination state missing - run the workflow from the Manual Trigger so "Init Run" executes first.');

let url = st.baseUrl;
if (st.page > 1 || st.appendPageParamOnPageOne) {
  url += (url.indexOf('?') === -1 ? '?' : '&') + 'p=' + st.page;
}

return [{
  json: {
    target_url: url,
    render_js: st.retriedJs ? 'true' : 'false',
    page: st.page,
    attempt: st.retriedJs ? 'render_js' : 'plain',
    city: st.city
  }
}];
