/** @OnlyCurrentDoc */

// Private synthetic document only. Bind using Extensions > Apps Script.
// Never use a shared document: editors of the document can edit this script.
function probeThreadlineReport() {
  const report = readThreadlineReport_();
  console.log(JSON.stringify({readable: Boolean(report.text), characters: report.text.length}));
}

function installThreadlinePilot() {
  const config = threadlineConfig_();
  if (readThreadlineReport_().document_id !== config.docId) throw new Error('Wrong pilot document');
  uninstallThreadlinePilot();
  ScriptApp.newTrigger('observeThreadlineReport').timeBased().everyMinutes(5).create();
}

function uninstallThreadlinePilot() {
  for (const trigger of ScriptApp.getProjectTriggers()) {
    if (trigger.getHandlerFunction() === 'observeThreadlineReport') ScriptApp.deleteTrigger(trigger);
  }
}

function readThreadlineReport_() {
  const doc = DocumentApp.getActiveDocument();
  if (!doc) throw new Error('Bind this script to the pilot Google Doc');
  const parts = [];
  function visit(tabs) {
    for (const tab of tabs) {
      const text = tab.asDocumentTab().getBody().getText();
      if (text.trim()) parts.push(text);
      visit(tab.getChildTabs());
    }
  }
  visit(doc.getTabs());
  return {document_id: doc.getId(), text: parts.join('\n\n').trim()};
}

function threadlineConfig_() {
  const props = PropertiesService.getUserProperties();
  const config = PropertiesService.getScriptProperties();
  const origin = config.getProperty('THREADLINE_ORIGIN') || '';
  const token = config.getProperty('THREADLINE_PILOT_TOKEN') || '';
  const docId = config.getProperty('THREADLINE_DOC_ID') || '';
  if (!/^https:\/\/[a-z0-9-]+\.onrender\.com$/.test(origin)
      || !/^[a-f0-9]{64}$/.test(token) || !/^[A-Za-z0-9_-]{15,160}$/.test(docId)) {
    throw new Error('Set the staging origin, pilot token and document ID in Script Properties');
  }
  return {props, origin, token, docId};
}

function observeThreadlineReport() {
  const lock = LockService.getUserLock();
  if (!lock.tryLock(1000)) return 'busy';
  try {
    const {props, origin, token, docId} = threadlineConfig_();
    const payload = readThreadlineReport_();
    if (payload.document_id !== docId) throw new Error('Wrong pilot document');
    if (!payload.text || payload.text.length > 150000) {
      props.deleteProperty('TL_OBSERVED_DIGEST');
      props.deleteProperty('TL_OBSERVED_AT');
      return 'no readable report';
    }
    const version = Utilities.base64EncodeWebSafe(Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256, JSON.stringify([origin, docId, payload.text]), Utilities.Charset.UTF_8));
    const t = Date.now();
    if (props.getProperty('TL_OBSERVED_DIGEST') !== version) {
      props.setProperties({TL_OBSERVED_DIGEST: version, TL_OBSERVED_AT: String(t)});
      return 'waiting for stability';
    }
    if (props.getProperty('TL_CHECKED_DIGEST') === version) return 'unchanged';
    if (t - Number(props.getProperty('TL_OBSERVED_AT') || t) < 15 * 60 * 1000) return 'waiting for stability';
    const res = UrlFetchApp.fetch(origin + '/api/pilot/google-docs/check', {
      method: 'post',
      contentType: 'application/json',
      headers: {Authorization: 'Bearer ' + token},
      payload: JSON.stringify(payload),
      muteHttpExceptions: true,
      followRedirects: false,
    });
    if (res.getResponseCode() !== 200) throw new Error('Threadline check failed: HTTP ' + res.getResponseCode());
    const answer = JSON.parse(res.getContentText());
    if (!['checked', 'unchanged'].includes(answer.status) || !Number.isInteger(answer.check_id)) {
      throw new Error('Threadline did not confirm a check');
    }
    props.setProperty('TL_CHECKED_DIGEST', version);
    console.log(JSON.stringify({status: answer.status, checkId: answer.check_id}));
    return answer.status;
  } finally {
    lock.releaseLock();
  }
}
