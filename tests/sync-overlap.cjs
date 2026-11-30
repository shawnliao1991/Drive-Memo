const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const {test} = require("node:test");

test("a delayed poll cannot mistake our unacknowledged upload for another writer", {timeout: 3000}, async () => {
  let cloud = "original", local = "", version = 1, delayNextRead = false;
  const pollStarted = Promise.withResolvers(), releasePoll = Promise.withResolvers();
  const sent = Promise.withResolvers(), acknowledge = Promise.withResolvers(), finished = Promise.withResolvers();
  const uploads = [], conflicts = [], statuses = [];
  const context = {
    window: {DriveMemoBackendAuth: {create: () => ({initialize: async () => true, getToken: async () => "test"})}},
    document: {hidden: false}, localStorage: {getItem() {}, setItem() {}}, sessionStorage: {removeItem() {}},
    Headers, console, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    async fetch(url, options) {
      if (delayNextRead) {
        delayNextRead = false;
        pollStarted.resolve();
        await releasePoll.promise;
      }
      if (options.method === "PATCH") {
        cloud = options.body;
        version++;
        uploads.push(cloud);
        if (uploads.length === 1) {
          sent.resolve();
          await acknowledge.promise;
        }
      }
      return {ok: true, json: async () => ({version: String(version)}), text: async () => cloud};
    }
  };
  vm.runInNewContext(fs.readFileSync("sync.js", "utf8"), context);
  const sync = context.window.DriveMemoSync.create({
    config: {AUTH_BACKEND: true, AUTOSAVE_DELAY_MS: 5}, getFileId: () => "journal",
    getLocalContent: () => local, applyContent: text => {local = text},
    onConflict: conflict => conflicts.push(conflict),
    onStatus(text) {
      statuses.push(text);
      if (uploads.length === 2 && text === "已同步成功") finished.resolve();
    }
  });
  await sync.initialize();
  delayNextRead = true;
  const poll = sync.syncCheck();
  await pollStarted.promise;
  local = "first";
  sync.localContentChanged();
  assert.equal(statuses.at(-1), "待儲存");
  await sent.promise;
  assert.equal(statuses.at(-1), "已送出同步");
  local = "first and second";
  sync.localContentChanged();
  releasePoll.resolve();
  await poll;
  assert.equal(conflicts.length, 0);
  assert.equal(statuses.at(-1), "待儲存");
  acknowledge.resolve();
  await finished.promise;
  assert.deepEqual(uploads, ["first", "first and second"]);
  assert.equal(cloud, local);
  assert.equal(sync.getDebugSnapshot().localDirty, false);
});
