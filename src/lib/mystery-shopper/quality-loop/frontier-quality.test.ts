import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateFrontierQuality, FRONTIER_RUBRIC_VERSION, rubric, type Review } from './frontier-quality';
import { certificationReport, clientCertificationReport } from './certification';
import type { Cycle, Check } from './model';
const SHA = 'a'.repeat(40), ASSET = 'b'.repeat(64), AT = '2026-12-18T15:10:00Z';
const check = (id: string, product: Check['product'], detail = ''): Check => ({ id, product, detail, state: 'PASS', severity: 'P1', owner: 'codex', module: 'delivery' });
const cycle = (): Cycle => ({
  id: 'auth1', trigger: 'schedule', scope: 'authenticated-readonly', startedAt: '2026-12-18T15:00:00Z', finishedAt: AT,
  sha: SHA, runnerSha: SHA, url: 'https://github.com/hanzmo16-png/Atomivid/actions/runs/1', authenticated: true, sentinel: 'READ', spendUsd: 0,
  checks: [...['qa-auth','deployed-sha','deployment-sha-stability'].map(id => check(id,'account-nav')), check('download-sample','youtube'), check('playback-sample','youtube'), check('full-file-integrity','youtube',`complete-media/1; SHA256=${ASSET}; bytes=1024; object=opaque; verifiedAt=2026-12-18T15:05:00Z; sourceSha=${SHA}; full audio/video decode; duration=30s; all bytes read this cycle`)],
});
const review = (): Review => ({ version: FRONTIER_RUBRIC_VERSION, product:'youtube', cycleId:'auth1',sourceSha:SHA,assetSha256:ASSET,scriptSha256:'c'.repeat(64),reviewer:'human reviewer',reviewedAt:AT,criteria:rubric('youtube').map(c => ({id:c.id,score:90,evidence:'Observed exact scene and sound',seconds:5})) });
test('technical PASS does not imply editorial quality or fresh generation', () => {
  const r = evaluateFrontierQuality(cycle(),'youtube',AT);
  assert.equal(r.technical,'PASS'); assert.equal(r.reference,'BLOCKED'); assert.equal(r.creative,'BLOCKED'); assert.equal(r.score,null);
  assert.equal(certificationReport(cycle(),AT)[0].frontierQuality.overall,'BLOCKED');
});
test('full reviewer coverage yields separate quality score', () => {
  const r = evaluateFrontierQuality(cycle(),'youtube',AT,review());
  assert.equal(r.overall,'PASS'); assert.equal(r.score,91);
});
test('critical defect cannot be averaged away', () => {
  const v=review(); v.criteria.find(c=>c.id==='subtitle-and-visual-legibility')!.score=69;
  const r=evaluateFrontierQuality(cycle(),'youtube',AT,v);
  assert.ok(r.score!>=85); assert.equal(r.overall,'FAIL');
});
test('partial file, fixture, mixed SHA, stale cycle and failed playback cannot pass technical', () => {
  const a=cycle(); a.checks.at(-1)!.detail='sample only'; assert.equal(evaluateFrontierQuality(a,'youtube',AT,review()).technical,'BLOCKED');
  const c=cycle(); c.scope='fixture'; assert.equal(evaluateFrontierQuality(c,'youtube',AT,review()).technical,'BLOCKED');
  const s=cycle(); s.sha='d'.repeat(40); assert.equal(evaluateFrontierQuality(s,'youtube',AT,review()).technical,'BLOCKED');
  assert.equal(evaluateFrontierQuality(cycle(),'youtube','2026-12-18T16:30:00Z',review()).technical,'BLOCKED');
  const f=cycle(); f.checks.find(c=>c.id==='playback-sample')!.state='FAIL'; assert.equal(evaluateFrontierQuality(f,'youtube',AT,review()).overall,'FAIL');
});
test('wrong asset, duplicate criterion, out-of-range timecode, missing script block review', () => {
  for (const mutate of [(r:Review)=>r.assetSha256='d'.repeat(64),(r:Review)=>r.criteria[1].id=r.criteria[0].id,(r:Review)=>r.criteria[0].seconds=30,(r:Review)=>r.scriptSha256='unknown']) {
    const v=review(); mutate(v); assert.equal(evaluateFrontierQuality(cycle(),'youtube',AT,v).overall,'BLOCKED');
  }
});
test('client cannot upgrade the server evidence', () => {
  const server=certificationReport(cycle(),'2026-12-18T16:30:00Z');
  assert.equal(clientCertificationReport(cycle(),AT,server)[0].frontierQuality.technical,'BLOCKED');
});
