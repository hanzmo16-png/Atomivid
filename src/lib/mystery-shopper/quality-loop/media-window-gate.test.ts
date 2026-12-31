import assert from 'node:assert/strict';
import test from 'node:test';
import type { Cycle, Product } from './model';
import {
  classifyMediaCheckDetail,
  evaluateConsecutiveMediaWindows,
} from './media-window-gate';

const SHA = 'a'.repeat(40);
const OTHER_SHA = 'b'.repeat(40);
const PRODUCTS: Product[] = ['youtube', 'reels', 'audio-podcast', 'video-podcast'];

function makeCycle(
  id: string,
  startedAt: string,
  opts: {
    trigger?: Cycle['trigger'];
    sha?: string;
    mediaState?: 'PASS' | 'BLOCKED' | 'FAIL';
    mediaDetail?: string;
    extraChecks?: Cycle['checks'];
  } = {},
): Cycle {
  const mediaState = opts.mediaState ?? 'PASS';
  const mediaDetail = opts.mediaDetail ?? 'Complete object receipt revalidated by strong ETag + exact length';
  const checks: Cycle['checks'] = [];
  for (const product of PRODUCTS) {
    for (const checkId of ['download-sample', 'playback-sample', 'full-file-integrity']) {
      checks.push({
        id: checkId,
        product,
        state: mediaState,
        severity: 'P1',
        owner: 'codex',
        module: 'delivery',
        detail: mediaDetail,
      });
    }
  }
  if (opts.extraChecks) checks.push(...opts.extraChecks);
  return {
    id,
    trigger: opts.trigger ?? 'schedule',
    scope: 'authenticated-readonly',
    authenticated: true,
    sha: opts.sha ?? SHA,
    runnerSha: opts.sha ?? SHA,
    startedAt,
    finishedAt: startedAt,
    url: 'https://github.com/hanzmo16-png/Atomivid/actions/runs/1',
    sentinel: 'READ',
    spendUsd: 0,
    checks,
  };
}

test('clasifica explícitamente verificación directa vs reutilizada vs fallo/bloqueo', () => {
  assert.equal(classifyMediaCheckDetail('PASS', 'all bytes read this cycle'), 'DIRECT_VERIFICATION');
  assert.equal(classifyMediaCheckDetail('PASS', 'receipt revalidated by strong ETag'), 'REUSED_VALID_CERTIFICATE');
  assert.equal(classifyMediaCheckDetail('BLOCKED', 'MEDIA_ADMISSION_DENIED'), 'EXECUTION_BLOCKED');
  assert.equal(classifyMediaCheckDetail('BLOCKED', 'MEDIA_COMPLETE_RESPONSE_MISMATCH'), 'FILE_MODIFIED');
  assert.equal(classifyMediaCheckDetail('BLOCKED', 'MEDIA_MP4_TRUNCATED_BOX'), 'FILE_INCOMPATIBLE');
  assert.equal(classifyMediaCheckDetail('FAIL', 'MEDIA_COMPLETE_DECODE_OR_PRODUCT_FAILED'), 'AUTHENTIC_FAILURE');
  assert.equal(classifyMediaCheckDetail('BLOCKED', 'USAGE_SNAPSHOT_OUT_OF_CYCLE'), 'CERTIFICATE_EXPIRED');
});

test('dos ventanas elegibles consecutivas con el mismo SHA certifican, incluso con tick intermedio fuera de ventana', () => {
  const cycles = [
    makeCycle('cron-2026-12-31T12:00:00.000Z', '2026-12-31T12:23:00Z'),
    makeCycle('cron-2026-12-31T12:30:00.000Z', '2026-12-31T12:53:00Z', {
      mediaState: 'BLOCKED',
      mediaDetail: 'MEDIA_ADMISSION_DENIED / NOT_A_MEDIA_SLOT_OR_ALLOWANCE_USED',
    }),
    makeCycle('cron-2026-12-31T18:00:00.000Z', '2026-12-31T18:23:00Z'),
  ];
  const res = evaluateConsecutiveMediaWindows(cycles, SHA);
  assert.equal(res.certified, true);
  assert.equal(res.consecutiveEligiblePassed, 2);
});

test('fallo de seguridad/integridad intermedio o cambio de SHA reinicia la secuencia', () => {
  const cycles = [
    makeCycle('cron-2026-12-31T12:00:00.000Z', '2026-12-31T12:23:00Z'),
    makeCycle('cron-2026-12-31T12:30:00.000Z', '2026-12-31T12:53:00Z', {
      extraChecks: [
        {
          id: 'full-file-integrity',
          product: 'youtube',
          state: 'FAIL',
          severity: 'P0',
          owner: 'codex',
          module: 'delivery',
          detail: 'MEDIA_MP4_TRUNCATED_BOX',
        },
      ],
    }),
    makeCycle('cron-2026-12-31T18:00:00.000Z', '2026-12-31T18:23:00Z'),
  ];
  const res = evaluateConsecutiveMediaWindows(cycles, SHA);
  assert.equal(res.certified, false);
  assert.equal(res.consecutiveEligiblePassed, 1);

  const shaMismatch = evaluateConsecutiveMediaWindows(
    [
      makeCycle('cron-2026-12-31T12:00:00.000Z', '2026-12-31T12:23:00Z', { sha: OTHER_SHA }),
      makeCycle('cron-2026-12-31T18:00:00.000Z', '2026-12-31T18:23:00Z', { sha: SHA }),
    ],
    SHA,
  );
  assert.equal(shaMismatch.certified, false);
  assert.equal(shaMismatch.consecutiveEligiblePassed, 1);
});

test('ejecución manual no sustituye ventanas schedule auténticas', () => {
  const res = evaluateConsecutiveMediaWindows(
    [
      makeCycle('manual-123', '2026-12-31T15:00:00Z', { trigger: 'workflow_dispatch' }),
      makeCycle('manual-124', '2026-12-31T15:30:00Z', { trigger: 'workflow_dispatch' }),
    ],
    SHA,
  );
  assert.equal(res.certified, false);
  assert.equal(res.consecutiveEligiblePassed, 0);
});
