// Run with: node scripts/test-google-docs-pilot.mjs
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const id = 'synthetic-google-doc-001';
const state = new Map();
let time = 1, calls = 0, http = 200, currentId = id, tries = 0;
let content = 'Introduction without a question.';
const settings = {
  THREADLINE_ORIGIN: 'https://synthetic-threadline-staging.onrender.com',
  THREADLINE_DOC_ID: id,
  THREADLINE_PILOT_TOKEN: 'a'.repeat(64),
};
function tab(contents, children = []) {
  return {
    asDocumentTab: () => ({getBody: () => ({getText: () => contents})}),
    getChildTabs: () => children,
  };
}
const env = vm.createContext({
  console: {log: () => {}},
  Date: {now: () => time},
  DocumentApp: {getActiveDocument: () => ({
    getId: () => currentId,
    getTabs: () => [tab(content, [tab('Appendix text')])],
  })},
  PropertiesService: {
    getUserProperties: () => ({
      getProperty: (key) => state.get(key),
      setProperties: (obj) => Object.entries(obj).forEach(([k, v]) => state.set(k, v)),
      setProperty: (key, val) => state.set(key, val),
      deleteProperty: (key) => state.delete(key),
    }),
    getScriptProperties: () => ({getProperty: (key) => settings[key]}),
  },
  LockService: {getUserLock: () => ({tryLock: () => true, releaseLock() {}})},
  Utilities: {
    DigestAlgorithm: {SHA_256: 'SHA_256'}, Charset: {UTF_8: 'UTF_8'},
    computeDigest: (_alg, msg) => createHash('sha256').update(msg).digest(),
    base64EncodeWebSafe: (bytes) => bytes.toString('base64url'),
  },
  UrlFetchApp: {fetch: (url, options) => {
    tries++;
    assert.equal(url, settings.THREADLINE_ORIGIN + '/api/pilot/google-docs/check');
    assert.equal(options.headers.Authorization, 'Bearer ' + settings.THREADLINE_PILOT_TOKEN);
    assert.equal(options.followRedirects, false);
    assert.deepEqual(JSON.parse(options.payload), {document_id: id, text: content + '\n\nAppendix text'});
    if (http === 200) calls++;
    return {getResponseCode: () => http, getContentText: () => JSON.stringify({status: 'checked', check_id: calls})};
  }},
});
vm.runInContext(readFileSync(new URL('../docs/google-docs-pilot.gs', import.meta.url), 'utf8'), env);
const observe = () => vm.runInContext('observeThreadlineReport()', env);
assert.equal(observe(), 'waiting for stability');
time += 14 * 60 * 1000;
assert.equal(observe(), 'waiting for stability');
assert.equal(tries, 0);
time += 60 * 1000;
assert.equal(observe(), 'checked');
assert.equal(observe(), 'unchanged');
content = 'Research question: How can we reduce waste?';
assert.equal(observe(), 'waiting for stability');
time += 15 * 60 * 1000;
http = 503;
assert.throws(observe, /HTTP 503/);
http = 200;
assert.equal(observe(), 'checked');
assert.equal(observe(), 'unchanged');
currentId = 'wrong-google-document';
assert.throws(observe, /Wrong pilot document/);
assert.equal(calls, 2);
assert.equal(tries, 3);
console.log('PASS: wait, check, skip unchanged, retry, reject wrong document and preserve nested tabs');
