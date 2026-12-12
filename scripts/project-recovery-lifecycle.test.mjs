import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';
const { createProjectRecovery } = await load('project');
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function fixture() {
  const requests = [], databases = [];
  const factory = { open() {
    const database = { closes: 0, close() { this.closes++; }, transaction() {
      return { objectStore: () => ({ get: () => { const request = {}; queueMicrotask(() => { request.result = 'safe'; request.onsuccess(); }); return request; } }) };
    } };
    const request = { result: database }; requests.push(request); databases.push(database); return request;
  } };
  return { factory, requests, databases };
}
test('blocked recovery open can retry and its late success cannot leak or replace the new connection', { timeout: 3000 }, async () => {
  const { factory, requests, databases } = fixture(), recovery = createProjectRecovery(factory);
  const first = recovery.load(); const rejected = assert.rejects(first, /blocked/); await tick(); requests[0].onblocked(); await rejected;
  const retry = recovery.load(); await tick(); assert.equal(requests.length, 2);
  requests[1].onsuccess(); assert.equal(await retry, 'safe');
  requests[0].onsuccess(); assert.equal(databases[0].closes, 1);
  assert.equal(await recovery.load(), 'safe'); assert.equal(requests.length, 2);
  recovery.close(); await tick(); assert.equal(databases[1].closes, 1);
});
test('a synchronous storage open failure is retryable', { timeout: 3000 }, async () => {
  const { factory, requests } = fixture(); let fail = true;
  const recovery = createProjectRecovery({ open() { if (fail) { fail = false; throw Error('storage unavailable'); } return factory.open(); } });
  await assert.rejects(recovery.load(), /storage unavailable/);
  const retry = recovery.load(); await tick(); requests[0].onsuccess(); assert.equal(await retry, 'safe'); recovery.close();
});
test('an old closed connection versionchange cannot evict the replacement', { timeout: 3000 }, async () => {
  const { factory, requests, databases } = fixture(), recovery = createProjectRecovery(factory);
  const initial = recovery.load(); await tick(); requests[0].onsuccess(); await initial;
  recovery.close(); await tick();
  const replacement = recovery.load(); await tick(); requests[1].onsuccess(); await replacement;
  databases[0].onversionchange();
  assert.equal(await recovery.load(), 'safe'); assert.equal(requests.length, 2);
  recovery.close(); await tick();
});

test('closing immediately after a failed open does not create an unhandled rejection', { timeout: 3000 }, async () => {
  const { factory, requests } = fixture(), recovery = createProjectRecovery(factory);
  const pending = recovery.load(), rejected = assert.rejects(pending, /blocked/); await tick();
  requests[0].onblocked(); recovery.close();
  await rejected; await new Promise(resolve => setTimeout(resolve, 0));
});
