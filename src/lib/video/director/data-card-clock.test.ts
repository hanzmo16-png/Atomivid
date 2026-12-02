/** Isolated regressions from the unchanged data-card worker E2E. No provider or media generation. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DIRECTOR_INPUT_VERSION, type DirectorInputRaw } from './contract';
import { dataCardAsset } from './data-card';
import { proposePlan } from './propose';
import { bundledRecipeCatalog } from './recipes';

const text = 'Hoy hablamos de Prueba local del worker con Director. Hoy hablamos de Prueba local El 90 por ciento lo olvida en una semana.';
function recordedInput(start = 0, shortenedBy = 0): DirectorInputRaw {
  const duration = 7.415887850467293, end = start + duration;
  const card = dataCardAsset({ id: 'scene-0', text });
  card.content!.window = { segmentId: 'scene-0', from: 0, to: (duration - shortenedBy) / duration };
  return { version: DIRECTOR_INPUT_VERSION, genre: 'reel', aspect: '9:16', totalSeconds: end,
    segments: [{ id: 'scene-0', start, end, text }], inventory: [card],
    constraints: { minShotSeconds: 1.5, maxShotSeconds: 6, maxTitleSeconds: 3, subtitleLines: 2 },
    budget: { remainingUsd: 0, unitCostsUsd: { ai_image: 0.07, ai_video: 0.5 } } };
}

test('measured card holds survive millisecond-rounded outer cuts without missing material', () => {
  for (const start of [0, 1.12349, 10.00051]) {
    const plan = proposePlan(recordedInput(start), bundledRecipeCatalog());
    assert.ok(plan.shots.length >= 2);
    assert.ok(plan.shots.every(s => s.asset.assetId === 'scene-0:card' && s.recipeId === 'reel-data-card'));
    assert.ok(plan.shots.slice(1).every(s => s.asset.continuation));
    assert.equal(plan.paidCalls, 0);
    assert.ok(plan.shots.every(s => !s.movement.realMotion));
  }
});

test('restoring measured outer endpoints never stretches a shorter planned card window', () => {
  for (const shortage of [0.00005, 0.001, 1]) {
    const plan = proposePlan(recordedInput(0, shortage), bundledRecipeCatalog());
    assert.ok(plan.shots.slice(1).some(s => s.asset.assetId !== 'scene-0:card'), 'even 50 microseconds of genuinely missing planned time remains refused');
  }
});

test('a measured card still cannot move to a different claim segment', () => {
  const input = recordedInput();
  input.inventory![0].content!.window!.segmentId = 'another-claim';
  const plan = proposePlan(input, bundledRecipeCatalog());
  assert.ok(plan.shots.every(s => s.asset.assetId !== 'scene-0:card'));
});
