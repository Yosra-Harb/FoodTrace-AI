import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import './model.js';
import './snapshot.js';
import './connection-model.js';
const hash=async str=>createHash('sha256').update(str).digest('hex');
const make=async()=>{const data=structuredClone(globalThis.FoodTraceSnapshot);return {schemaVersion:'FP06B-v1',mode:'DEMONSTRATION',source:'COMPUTED_ON_REQUEST',generatedAt:'2026-12-16T09:00:00.000Z',dataSha256:await hash(JSON.stringify(data)),data};};
const verify=e=>globalThis.FoodTraceConnectionModel.verify(e,hash);
test('valid envelope yields exact data and explicit computation provenance',async()=>{
  const e=await make();const r=await verify(e);assert.deepEqual(r.data,e.data);assert.equal(r.provenance.generatedAt,e.generatedAt);assert.equal(r.provenance.source,'COMPUTED_ON_REQUEST');
});
test('rejects wrong envelope schema or missing fields',async()=>{
  let e=await make();e.schemaVersion='FP05C-v1';await assert.rejects(verify(e));
  e=await make();delete e.generatedAt;await assert.rejects(verify(e));
  e=await make();e.extra=true;await assert.rejects(verify(e));
});
test('rejects snapshot-only or live envelope',async()=>{
  let e=await make();e.source='SNAPSHOT_ONLY';await assert.rejects(verify(e));
  e=await make();e.mode='LIVE';await assert.rejects(verify(e));
});
test('rejects incorrect timestamp',async()=>{
  const e=await make();e.generatedAt='not-a-date';await assert.rejects(verify(e));
});
test('rejects changed data even if counts and source labels still valid',async()=>{
  const e=await make();e.data.imports[0].fileSha256='a'.repeat(64);await assert.rejects(verify(e));
});
test('rejects operational data even with matching digest',async()=>{
  const e=await make();e.data.unavailable.sharingAuthorization='IMPLEMENTED';e.dataSha256=await hash(JSON.stringify(e.data));await assert.rejects(verify(e));
});
test('rejects unknown nested payload fields even with a matching digest',async()=>{
  const e=await make();e.data.factories[0].unexpected='not in demo contract';e.dataSha256=await hash(JSON.stringify(e.data));await assert.rejects(verify(e));
});
