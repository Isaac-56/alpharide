"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const logic = require("../top_up_logic");
const walletLogic = require("../wallet_logic");
const source = fs.readFileSync(require.resolve("../wallet_functions"), "utf8");
const block = source.slice(source.indexOf("const { sanitizeProof,"), source.indexOf("exports.adminSetDriverWalletStatus"));
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADklEQVQImWP4DwYMEAoAU7oL9W/sIDEAAAAASUVORK5CYII=", "base64");
const requestId = logic.referenceKey("BANK-123");
function harness() {
  const docs = new Map([["drivers/d1", { firstName:"Test", lastName:"Driver" }], ["driver_wallets/d1", { balance:100, lifetimeCredits:100 }]]);
  const files = new Map();
  let seq = 0;
  let tail = Promise.resolve();
  const ref = path => ({ path, id: path.split("/").at(-1), get: async () => snap(path), collection: name => collection(path + "/" + name) });
  const collection = path => ({ doc: (id = "auto" + ++seq) => ref(path + "/" + id) });
  const snap = path => ({ exists: docs.has(path), id: path.split("/").at(-1), data: () => docs.get(path), get: key => docs.get(path)?.[key] });
  const db = {
    collection,
    runTransaction(fn) {
      const work = tail.then(async () => {
        const writes = [];
        const result = await fn({ get: async ref => snap(ref.path),
          update: (ref, data) => writes.push([ref.path,data]),
          set: (ref, data) => writes.push([ref.path,data]),
          create: (ref, data) => writes.push([ref.path,data]),
        });
        for (const [path, data] of writes) {
          const previous = docs.get(path) ?? {};
          const values = Object.fromEntries(Object.entries(data).map(([k,v]) => [k, v?.increment === undefined ? v : (previous[k]??0)+v.increment]));
          docs.set(path, {...previous,...values});
        }
        return result;
      });
      tail = work.catch(() => {});
      return work;
    }
  };
  const context = { exports: {}, require: require("node:module").createRequire(require.resolve("../wallet_functions")), Buffer, db, ...walletLogic, callable: fn => fn,
    requireUid: request => request.auth.uid,
    requireAdmin: request => { if (!request.auth.admin) throw new Error("permission-denied"); return {uid:"admin",email:"admin@example.test"}; },
    resolveDriverId: async data => data.driverId,
    cleanText: value => value ?? "",
    walletReference: id => ref("driver_wallets/"+id),
    walletPayload: (id, data) => data,
    FieldValue: { serverTimestamp: () => 1, increment: value => ({ increment: value }) },
    HttpsError: class extends Error { constructor(code,message){super(message);this.code=code;} },
    getStorage: () => ({bucket: () => ({file: path => ({
      save: async (bytes, options) => {
        if (files.has(path)) throw Object.assign(new Error("exists"), {code:412});
        files.set(path,{bytes, metadata:options.metadata});
      },
      getMetadata: async () => [files.get(path).metadata],
      download: async () => [files.get(path).bytes],
    })})}),
  };
  vm.runInNewContext(block, context, {filename:require.resolve("../wallet_functions")});
  const call = (name, data, admin=false, uid="d1") => context.exports[name]({data,auth:{uid,admin}});
  return {docs, files, call, submit: (data={}) => call("submitDriverTopUp",{amount:500,paymentReference:"BANK-123",proof:png.toString("base64"),...data})};
}

test("proof uploads privately without crediting; repeat submission is idempotent", async () => {
  const h = harness();
  assert.equal((await h.submit()).status,"pending");
  assert.equal((await h.submit()).status,"pending");
  assert.equal(h.files.size,1);
  assert.equal(h.docs.get("driver_wallets/d1").balance,100);
  await assert.rejects(h.submit({amount:900}), /already submitted/);
  await assert.rejects(h.submit({paymentReference:"BANK-456"}), /already submitted/);
});
test("proof can only be previewed by admin", async () => {
  const h=harness(); await h.submit();
  await assert.rejects(h.call("adminGetTopUpProof",{requestId}),/permission-denied/);
  const proof=await h.call("adminGetTopUpProof",{requestId},true);
  assert.equal(proof.base64,(await logic.sanitizeProof(png.toString("base64"))).bytes.toString("base64"));
  assert.equal(proof.contentType,"image/jpeg");
});
test("two approval attempts can credit only once and write a single ledger record", async () => {
  const h=harness(); await h.submit();
  const results=await Promise.allSettled([h.call("adminCreditDriverWallet",{topUpRequestId:requestId},true),h.call("adminCreditDriverWallet",{topUpRequestId:requestId},true)]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(h.docs.get("driver_wallets/d1").balance,600);
  assert.equal(h.docs.get("driver_top_up_requests/"+requestId).status,"approved");
  assert.equal([...h.docs.keys()].filter(k=>k.startsWith("driver_wallets/d1/transactions/")).length,1);
});
test("rejection never credits and cannot be followed by approval", async () => {
  const h=harness(); await h.submit();
  await h.call("adminRejectDriverTopUp",{requestId,reason:"Unverified payment"},true);
  await assert.rejects(h.call("adminCreditDriverWallet",{topUpRequestId:requestId},true),/already been reviewed/);
  assert.equal(h.docs.get("driver_wallets/d1").balance,100);
  assert.equal(h.docs.get("driver_top_up_requests/"+requestId).status,"rejected");
});
test("proof checks reject oversized, non-image and malformed uploads", () => {
  assert.throws(()=>logic.decodeProof(Buffer.from("not an image").toString("base64")));
  assert.throws(()=>logic.decodeProof("A".repeat(3*1024*1024)));
  assert.throws(()=>logic.decodeProof("invalid!"));
  assert.equal(logic.decodeProof(png.toString("base64")).contentType,"image/png");
  assert.equal(logic.referenceKey("bank 123"),requestId);
});
