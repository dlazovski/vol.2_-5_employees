/* n8n Code node: "Filter New EMBS"  (Run Once for All Items)
 * Marks items whose EMBS is already in the sheet (or already appended in this
 * run). Items are never dropped - dropping them would stall the batch loop.
 */


const sd = $getWorkflowStaticData('global');
const st = sd.cw;

return $input.all().map((item) => {
  const j = Object.assign({}, item.json);
  const key = String(j.embs || '').replace(/\D+/g, '');

  let skip = false;
  let reason = '';

  if (!key) {
    skip = true;
    reason = 'no EMBS';
  } else if (st.existing[key]) {
    skip = true;
    reason = 'EMBS already in sheet';
  } else if (st.seen[key]) {
    skip = true;
    reason = 'EMBS already appended in this run';
  }

  if (skip) {
    st.stats.skippedDuplicate++;
  } else {
    st.seen[key] = true;
    st.existing[key] = true;
    st.stats.appended++;
  }

  j._skip = skip;
  j._skip_reason = reason;
  return { json: j };
});
