/** Fixed-scope paid pilot. No production provider registration, no fallback, no retry.
 * Transport and admission are independently injected; the orchestrator cannot bypass admission.
 * All financial amounts are integer cents, rounded UP at the provider boundary.
 */
import { MUSE_PILOT } from './muse-pilot';

export type MuseInput = { prompt: string; aspect_ratio: string; num_images?: 1; output_format?: 'jpeg'; duration?: number; resolution?: '720p'; image_url?: string };
export type MuseOutput = { requestId: string; assetUrl: string; sha256: string; actualCents: number };
export type MuseTransport = {
  estimateExact(endpoint: string, payload: MuseInput): Promise<number>;
  submitOnce(endpoint: string, payload: MuseInput): Promise<{ requestId: string }>;
  collect(endpoint: string, requestId: string): Promise<MuseOutput>;
};
/** A reservation must be durable across processes. Only the account authority may grant it.
 * A per-process balance check or passing a boolean is NOT an admissible production implementation.
 */
export type MuseAdmission = {
  reserveWholePilot(input: { id: string; ceilingCents: number; scenes: number }): Promise<{ id: string; ceilingCents: number }>;
  reserveCall(input: { pilotId: string; operationId: string; maximumCents: number; endpoint: string }): Promise<void>;
  recordSubmission(operationId: string, providerRequestId: string): Promise<void>;
  settle(operationId: string, actualCents: number): Promise<void>;
  finish(pilotId: string): Promise<void>;
  hold(pilotId: string, reason: string): Promise<void>;
};
type Phase = 'image' | 'video';
type Receipt = MuseOutput & { sceneId: string; phase: Phase; reservedCents: number };
const validCents = (v: number) => Number.isSafeInteger(v) && v > 0;
const validOutput = (x: MuseOutput, requestId: string) => x.requestId === requestId && /^[a-f0-9]{64}$/.test(x.sha256)
  && validCents(x.actualCents) && /^https:\/\//.test(x.assetUrl);
export async function runMuseSession(admission: MuseAdmission, transport: MuseTransport, approveReference: (sceneId: string, image: MuseOutput)=>Promise<boolean>, record: (receipts: readonly Receipt[])=>Promise<void>) {
  const pilotId = MUSE_PILOT.id;
  const cap = MUSE_PILOT.maxExperimentCents;
  const reservation = await admission.reserveWholePilot({id: pilotId, ceilingCents: cap, scenes: MUSE_PILOT.scenes.length});
  if (reservation.id !== pilotId || reservation.ceilingCents !== cap) throw new Error('PILOT_RESERVATION_INVALID');
  let committed = 0;
  const receipts: Receipt[] = [];
  const call = async (sceneId: string, phase: Phase, endpoint: string, payload: MuseInput, publishedCents: number) => {
    const operationId = `${pilotId}:${sceneId}:${phase}`;
    const exact = await transport.estimateExact(endpoint, payload);
    if (!validCents(exact)) throw new Error('PRICE_NOT_EXACT');
    // Conservative reserve: higher of fresh account quote and published estimate, +25% rounded up.
    const maximum = Math.ceil(Math.max(exact, publishedCents) * 1.25);
    if (committed + maximum > cap) throw new Error('PILOT_BUDGET_EXHAUSTED');
    await admission.reserveCall({pilotId, operationId, maximumCents: maximum, endpoint});
    committed += maximum;
    // If submit/collect fails, the reservation remains held, not retried or released.
    const {requestId} = await transport.submitOnce(endpoint, payload);
    if (!/^[a-zA-Z0-9_-]{8,128}$/.test(requestId)) throw new Error('INVALID_REQUEST_ID');
    await admission.recordSubmission(operationId, requestId);
    const output = await transport.collect(endpoint, requestId);
    if (!validOutput(output, requestId) || output.actualCents > maximum) throw new Error('UNCERTAIN_OR_OVER_CAP_CHARGE');
    if (receipts.some(r=>r.requestId===requestId || r.sha256===output.sha256)) throw new Error('DUPLICATE_PROVIDER_EVIDENCE');
    await admission.settle(operationId, output.actualCents);
    committed += output.actualCents - maximum;
    receipts.push({...output, sceneId, phase, reservedCents: maximum});
    await record(receipts.slice());
    return output;
  };
  try {
    for (const scene of MUSE_PILOT.scenes) {
      const image = await call(scene.id,'image',MUSE_PILOT.imageEndpoint,{prompt:scene.image,aspect_ratio:scene.ratio,num_images:1,output_format:'jpeg'},MUSE_PILOT.pricing.imageCents);
      if (!await approveReference(scene.id,image)) throw new Error('REFERENCE_REVIEW_REQUIRED');
      await call(scene.id,'video',MUSE_PILOT.videoEndpoint,{prompt:scene.motion,aspect_ratio:scene.ratio,duration:scene.seconds,resolution:'720p',image_url:image.assetUrl},scene.seconds*MUSE_PILOT.pricing.videoSecondCents);
    }
    await admission.finish(pilotId);
    return {state:'READY_FOR_HUMAN_QUALITY_COMPARISON' as const, spentCents:committed, receipts};
  } catch (err) {
    const reason=err instanceof Error && /^[A-Z0-9_]{3,80}$/.test(err.message) ? err.message : 'MUSE_SESSION_STOPPED';
    await admission.hold(pilotId,reason);
    throw err;
  }
}
