import {
  AbsoluteFill,
  Audio,
  Freeze,
  Img,
  OffthreadVideo,
  Sequence,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import {
  TYPE,
  detailLayout,
  revealLayout,
  mediumTransform,
  typeScale,
  wideFieldBox,
  cameraTransform,
  documentFrame,
  documentLayout,
  kenBurnsTransform,
  lookStyle,
  safeAreas,
  soundCueVolume,
  svgRevealState,
  transitionFrames,
  validateDirection,
  type CuratedSvgReveal,
  type DocumentDirection,
  type SafeAreas,
  type SceneDirection,
  type ShotDirection,
  type SoundCue,
} from "./long-form-direction";
import { type NarrationGap, musicVolumeAtSeconds, voiceVolumeAtSeconds } from "./audio-mix";
import { LARGE_CARD, provenanceLabel, type SceneProvenance } from "./long-form-card-fit";
import { coverWindowSeconds, fitCover, type CoverSpec } from "./cover-rules";
import { OpeningTitle } from "./OpeningTitle";
import { useCoverFont } from "./cover-font";

/**
 * Composición 16:9 para Long Form — independiente de VerticalReel.tsx
 * (9:16, Shorts/Avatar), que queda sin ningún cambio. No importa nada de
 * src/lib/video/long-form/ a propósito: el bundler de Remotion
 * (@remotion/bundler) empaqueta este archivo por separado y mantener sus
 * tipos/funciones auxiliares autocontenidos evita cualquier duda sobre
 * resolución de alias de módulos dentro de ese bundle — los tipos de abajo
 * son estructuralmente compatibles con DocumentaryGraphicSpec
 * (src/lib/video/long-form/diagram-map.ts); el orquestador les pasa los
 * mismos datos ya resueltos como props serializables.
 */

export type LongFormMediaAsset = {
  kind: "media";
  mediaType: "image" | "video";
  url: string;
  /**
   * "contain": imagen completa (fotos de archivo con otra proporción) sobre
   * un fondo de la misma imagen desenfocado y oscurecido — sin recortar el
   * contenido ni dejar barras negras. Por defecto "cover" (comportamiento anterior).
   */
  fit?: "cover" | "contain";
};

export type LongFormDiagramNode = { id: string; label: string; x: number; y: number };
export type LongFormDiagramEdge = { from: string; to: string; label?: string };
export type LongFormDiagramGraphic = {
  kind: "diagram";
  title: string;
  nodes: LongFormDiagramNode[];
  edges: LongFormDiagramEdge[];
  isFixture: boolean;
};

export type LongFormMapMarker = { id: string; label: string; latitude: number; longitude: number };
export type LongFormMapGraphic = {
  kind: "map";
  title: string;
  bounds: { minLat: number; maxLat: number; minLon: number; maxLon: number };
  markers: LongFormMapMarker[];
  isFixture: boolean;
};

export type LongFormTextGraphic = {
  kind: "text";
  title: string;
  body: string;
  citation?: string;
  isFixture: boolean;
  /** "large": tarjeta legible (título ≥ 72 px, cuerpo ≥ 44 px; ver long-form-card-fit.ts). Sin valor: tamaños anteriores. */
  size?: "large";
};

/** SVG CURADO (registro verificado): solo se revelan UN trazo y UNA etiqueta que ya existen en él. */
export type LongFormCuratedSvgGraphic = {
  kind: "curated_svg";
  title?: string;
  svg: CuratedSvgReveal;
  isFixture: boolean;
};

export type LongFormGraphicAsset = {
  kind: "graphic";
  graphic: LongFormDiagramGraphic | LongFormMapGraphic | LongFormTextGraphic | LongFormCuratedSvgGraphic;
};

export type LongFormShotScene = {
  id: string;
  startSeconds: number;
  endSeconds: number;
  /** Absolute timeline time of the final visible frame to hold during a bounded outro. */
  holdFromSeconds?: number;
  asset: LongFormMediaAsset | LongFormGraphicAsset;
  motion: "static" | "ken_burns" | "pan" | "cut";
  direction?: SceneDirection;
  /** Procedencia del recurso; "ai_recreation" muestra siempre el rótulo "Recreación IA". */
  provenance?: SceneProvenance;
  /** Crédito breve visible (p. ej. "Archivo: Library of Congress, 1913"). */
  creditText?: string;
  /** Escena NO terminada (carencia o revisión pendiente): se marca visiblemente, nunca pasa por terminada. */
  pending?: string;
};

export type LongFormCaption = {
  text: string;
  startSeconds: number;
  endSeconds: number;
  emphasisWords?: string[];
};

export type LongFormDocProps = {
  audioUrl: string;
  musicUrl?: string;
  /** Undefined preserves legacy music; [] explicitly requests silence. */
  soundCues?: SoundCue[];
  durationSeconds: number;
  scenes: LongFormShotScene[];
  captions: LongFormCaption[];
  narrationGaps?: NarrationGap[];
  accentColor?: string;
  showLogo?: boolean;
  /**
   * Portada de apertura (opcional): título grande sobre los primeros
   * segundos, dentro de la primera escena. Ausente = el video no cambia.
   * El llamador la valida antes (render.ts → validateCover).
   */
  opening?: CoverSpec;
};

const DEFAULT_ACCENT_COLOR = "#8f7ff5";

export function LongFormDoc({
  audioUrl,
  musicUrl,
  soundCues,
  durationSeconds,
  scenes,
  captions,
  narrationGaps = [],
  accentColor = DEFAULT_ACCENT_COLOR,
  showLogo = false,
  opening,
}: LongFormDocProps) {
  const { fps, durationInFrames } = useVideoConfig();
  validateDirection(scenes, soundCues, durationSeconds);
  // Plan v5: la película habla una sola tipografía (títulos, rótulos, subtítulos). v1–v4: sin cambios.
  const directed = scenes.some((s) => s.direction?.shot);
  useCoverFont(Boolean(opening));

  return (
    <AbsoluteFill style={{ backgroundColor: "black" }}>
      {scenes.map((scene, i) => {
        const isFirst = i === 0;
        const isLast = i === scenes.length - 1;
        const from = Math.round(scene.startSeconds * fps);
        const rawTo = isLast ? durationInFrames : Math.round(scene.endSeconds * fps);
        const next = scenes[i + 1];
        const incoming = transitionFrames(scene.direction, fps, scene.endSeconds - scene.startSeconds);
        const outgoing = next ? Math.min(
          transitionFrames(next.direction, fps, next.endSeconds - next.startSeconds),
          Math.floor((scene.endSeconds - scene.startSeconds) * fps / 2),
        ) : 0;
        const extendedTo = Math.min(durationInFrames, rawTo + outgoing);
        const sequenceDuration = Math.max(1, extendedTo - from);
        const holdFrame = isLast && scene.holdFromSeconds !== undefined
          ? Math.max(0, Math.floor((scene.holdFromSeconds - scene.startSeconds) * fps) - 1)
          : null;

        return (
          <Sequence key={scene.id} from={from} durationInFrames={sequenceDuration}>
            <Freeze frame={holdFrame ?? 0} active={(frame) => holdFrame !== null && frame >= holdFrame}>
              <SceneRenderer
                scene={scene}
                durationInFrames={sequenceDuration}
                fadeInFrames={isFirst ? 0 : Math.min(incoming, Math.floor((scenes[i - 1].endSeconds - scenes[i - 1].startSeconds) * fps / 2))}
                fadeOutFrames={next?.direction ? 0 : outgoing}
                isHook={isFirst}
              />
            </Freeze>
          </Sequence>
        );
      })}

      <AbsoluteFill
        style={{ background: "linear-gradient(to bottom, rgba(0,0,0,0) 62%, rgba(0,0,0,0.55) 100%)" }}
      />

      {opening && scenes.length > 0 && <OpeningCover spec={opening} firstSceneEndSeconds={scenes[0].endSeconds} labelsTopLeft={Boolean(provenanceLabel(scenes[0].provenance) || scenes[0].creditText || scenes[0].pending)} />}
      <Captions captions={captions} accentColor={accentColor} directed={directed} />

      {showLogo && <LogoBadge accentColor={accentColor} />}

      {audioUrl && (
        <Audio src={audioUrl} volume={(frame) => voiceVolumeAtSeconds(frame / fps, durationSeconds)} />
      )}
      {soundCues === undefined && musicUrl && (
        <Audio
          src={musicUrl}
          loop
          volume={(frame) => musicVolumeAtSeconds(frame / fps, durationSeconds, narrationGaps)}
        />
      )}
      {soundCues?.map((cue) => {
        const from = Math.round(cue.startSeconds * fps);
        return <Sequence key={cue.id} from={from} durationInFrames={Math.max(1, Math.round(cue.endSeconds * fps) - from)}>
          <Audio src={cue.src} loopVolumeCurveBehavior="extend" loop={cue.loop ?? false} trimBefore={Math.max(0, Math.round((cue.sourceStartSeconds ?? 0) * fps))}
            volume={(frame) => soundCueVolume(cue, (from + frame) / fps, soundCues, narrationGaps)} />
        </Sequence>;
      })}
    </AbsoluteFill>
  );
}

function SceneRenderer({
  scene,
  durationInFrames,
  fadeInFrames,
  fadeOutFrames,
  isHook,
}: {
  scene: LongFormShotScene;
  durationInFrames: number;
  fadeInFrames: number;
  fadeOutFrames: number;
  isHook: boolean;
}) {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const progress = durationInFrames > 1 ? frame / (durationInFrames - 1) : 0;

  // Ken Burns/fade independientes de VerticalReel.tsx a propósito (ver
  // comentario de cabecera) — misma filosofía de movimiento (impulso más
  // marcado en el gancho de apertura), mismos topes (1.08; gancho 1.16), con
  // aceleración y frenado suaves (long-form-direction.ts: cámara compartida).
  const kenBurnsActive = scene.motion === "ken_burns" || scene.motion === "pan";
  // Eased camera only for directed shots (v5+); v1–v3 keep production's linear move exactly.
  const eased = scene.direction?.shot !== undefined;
  const { scale, translateX } = kenBurnsActive ? kenBurnsTransform(progress, isHook, eased) : { scale: 1, translateX: 0 };

  let opacity = 1;
  if (fadeInFrames > 0) {
    opacity = Math.min(
      opacity,
      interpolate(frame, [0, fadeInFrames], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }),
    );
  }
  if (fadeOutFrames > 0) {
    opacity = Math.min(
      opacity,
      interpolate(frame, [durationInFrames - fadeOutFrames, durationInFrames], [1, 0], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
      }),
    );
  }

  const look = lookStyle(
    scene.direction?.look,
    scene.direction?.camera ? cameraTransform(scene.direction.camera, progress, eased) : `scale(${scale}) translateX(${translateX}px)`,
  );
  const mediaStyle = {
    width: "100%",
    height: "100%",
    objectFit: "cover" as const,
    transform: look.transform,
    ...(look.transformOrigin ? { transformOrigin: look.transformOrigin } : {}),
    ...(look.filter ? { filter: look.filter } : {}),
  };

  const doc = scene.direction?.document;
  const safe = safeAreas(width, height);
  const shot = scene.direction?.shot;
  if (shot) {
    return (
      <AbsoluteFill style={{ overflow: "hidden", opacity, backgroundColor: "#050505" }}>
        <DirectedShot
          scene={scene}
          shot={shot}
          progress={progress}
          filter={look.filter}
          vignette={look.vignette}
          reframe={scene.direction?.look}
        />
        <DirectedLabels scene={scene} shot={shot} />
      </AbsoluteFill>
    );
  }
  return (
    <AbsoluteFill style={{ overflow: "hidden", opacity }}>
      {scene.asset.kind === "media" && scene.asset.mediaType === "image" && doc ? (
        <DocumentSequence url={scene.asset.url} document={doc} progress={progress} filter={look.filter} />
      ) : scene.asset.kind === "media" ? (
        scene.asset.mediaType === "video" ? (
          <OffthreadVideo src={scene.asset.url} trimBefore={Math.round((scene.direction?.mediaStartSeconds ?? 0) * fps)} muted style={mediaStyle} />
        ) : scene.asset.fit === "contain" ? (
          <>
            <Img
              src={scene.asset.url}
              style={{ width: "100%", height: "100%", objectFit: "cover", filter: "blur(40px) brightness(0.4)", transform: "scale(1.15)" }}
            />
            <AbsoluteFill>
              <Img src={scene.asset.url} style={{ ...mediaStyle, objectFit: "contain" }} />
            </AbsoluteFill>
          </>
        ) : (
          <Img src={scene.asset.url} style={mediaStyle} />
        )
      ) : (
        <AbsoluteFill style={scene.direction?.look?.preset === "schematic_mono" && look.filter ? { filter: look.filter } : undefined}>
          <GraphicRenderer graphic={scene.asset.graphic} progress={progress} />
        </AbsoluteFill>
      )}
      {look.vignette > 0 && (
        <AbsoluteFill style={{ background: `radial-gradient(ellipse at center, rgba(0,0,0,0) 55%, rgba(0,0,0,${look.vignette}) 100%)` }} />
      )}
      <SceneLabels scene={scene} safe={safe} />
    </AbsoluteFill>
  );
}

/**
 * Documento VERIFICADO con regiones CURADAS: la página completa (contain), un
 * movimiento suave hacia el titular, opcionalmente fecha/detalle, y vuelta a la
 * página completa. Sin copias, sin texto nuevo: el mismo archivo, reencuadrado,
 * con el resto atenuado mientras se lee una región.
 */
function DocumentSequence({ url, document, progress, filter }: { url: string; document: DocumentDirection; progress: number; filter?: string }) {
  const { width, height } = useVideoConfig();
  const f = documentFrame(document, progress, width, height);
  const page = documentLayout(document, width, height);
  return (
    <>
      <Img src={url} style={{ width: "100%", height: "100%", objectFit: "cover", filter: "blur(40px) brightness(0.35)", transform: "scale(1.15)" }} />
      <AbsoluteFill style={{ transform: `translate(${f.translateX}px, ${f.translateY}px) scale(${f.scale})`, transformOrigin: "50% 50%" }}>
        <Img src={url} style={{ position: "absolute", left: page.x, top: page.y, width: page.w, height: page.h, ...(filter ? { filter } : {}) }} />
      </AbsoluteFill>
      {f.focus && f.dim > 0 && (
        <AbsoluteFill>
          <div style={{ position: "absolute", left: 0, top: 0, width: "100%", height: Math.max(0, f.focus.y), backgroundColor: `rgba(0,0,0,${f.dim})` }} />
          <div style={{ position: "absolute", left: 0, top: f.focus.y + f.focus.h, width: "100%", bottom: 0, backgroundColor: `rgba(0,0,0,${f.dim})` }} />
          <div style={{ position: "absolute", left: 0, top: f.focus.y, width: Math.max(0, f.focus.x), height: f.focus.h, backgroundColor: `rgba(0,0,0,${f.dim})` }} />
          <div style={{ position: "absolute", left: f.focus.x + f.focus.w, top: f.focus.y, right: 0, height: f.focus.h, backgroundColor: `rgba(0,0,0,${f.dim})` }} />
        </AbsoluteFill>
      )}
    </>
  );
}

// --- Plan v5: dirección por rol (escala/encuadre), una sola familia tipográfica ---

function DirectedShot({
  scene,
  shot,
  progress,
  filter,
  vignette = 0,
  reframe,
}: {
  scene: LongFormShotScene;
  shot: ShotDirection;
  progress: number;
  filter?: string;
  vignette?: number;
  reframe?: SceneDirection["look"];
}) {
  const { width, height, fps } = useVideoConfig();
  if (scene.asset.kind === "graphic") {
    if (scene.asset.graphic.kind === "curated_svg") {
      // Mismo campo negro que un plano general: el mapa no ocupa los márgenes de rótulos ni de subtítulos.
      const box = wideFieldBox(width, height);
      return (
        <AbsoluteFill style={filter && scene.direction?.look?.preset === "schematic_mono" ? { filter } : undefined}>
          <div style={{ position: "absolute", left: box.x, top: box.y, width: box.w, height: box.h }}>
            <CuratedSvgCard graphic={scene.asset.graphic} progress={progress} directed />
          </div>
        </AbsoluteFill>
      );
    }
    return <DirectedCard graphic={scene.asset.graphic} year={shot.card?.year} />;
  }
  const asset = scene.asset;
  const media = (style: React.CSSProperties) =>
    asset.mediaType === "video" ? (
      <OffthreadVideo src={asset.url} trimBefore={Math.round((scene.direction?.mediaStartSeconds ?? 0) * fps)} muted style={{ ...style, ...(filter ? { filter } : {}) }} />
    ) : (
      <Img src={asset.url} style={{ ...style, ...(filter ? { filter } : {}) }} />
    );
  const vignetteLayer =
    vignette > 0 ? (
      <AbsoluteFill
        style={{
          pointerEvents: "none",
          background: `radial-gradient(ellipse at center, rgba(0,0,0,0) 54%, rgba(0,0,0,${Math.min(0.8, vignette).toFixed(2)}) 100%)`,
        }}
      />
    ) : null;
  if (shot.scale === "DETAIL" && shot.reveal && shot.region && shot.sourceWidth && shot.sourceHeight) {
    // v6: la página completa se mueve hacia el titular curado, que termina dominando el cuadro; la página sigue ahí.
    const R = revealLayout(shot.region, shot.sourceWidth, shot.sourceHeight, width, height, progress);
    const box = wideFieldBox(width, height);
    const f = { ...R.focus, y: R.focus.y - box.y };
    const dim = `rgba(0,0,0,${R.dim.toFixed(3)})`;
    return (
      <AbsoluteFill>
        <div style={{ position: "absolute", left: 0, top: box.y, width: "100%", height: box.h, overflow: "hidden" }}>
          {media({ position: "absolute", left: R.page.x, top: R.page.y - box.y, width: R.page.w, height: R.page.h })}
          <div style={{ position: "absolute", left: 0, top: 0, width: "100%", height: Math.max(0, f.y), backgroundColor: dim }} />
          <div style={{ position: "absolute", left: 0, top: f.y + f.h, width: "100%", bottom: 0, backgroundColor: dim }} />
          <div style={{ position: "absolute", left: 0, top: f.y, width: Math.max(0, f.x), height: f.h, backgroundColor: dim }} />
          <div style={{ position: "absolute", left: f.x + f.w, top: f.y, right: 0, height: f.h, backgroundColor: dim }} />
        </div>
      </AbsoluteFill>
    );
  }
  if (shot.scale === "DETAIL" && shot.region && shot.sourceWidth && shot.sourceHeight) {
    // La región CURADA toma el cuadro; la página sigue ahí (bordes y contexto), atenuada.
    const L = detailLayout(shot.region, shot.sourceWidth, shot.sourceHeight, width, height, progress);
    const box = wideFieldBox(width, height);
    // La página queda dentro de la franja del plano general: rótulos arriba y subtítulos abajo caen en negro, nunca sobre el documento.
    const f = { ...L.focus, y: L.focus.y - box.y };
    const dim = "rgba(0,0,0,0.62)";
    return (
      <AbsoluteFill>
        <div style={{ position: "absolute", left: 0, top: box.y, width: "100%", height: box.h, overflow: "hidden" }}>
          {media({ position: "absolute", left: L.page.x, top: L.page.y - box.y, width: L.page.w, height: L.page.h })}
          <div style={{ position: "absolute", left: 0, top: 0, width: "100%", height: Math.max(0, f.y), backgroundColor: dim }} />
          <div style={{ position: "absolute", left: 0, top: f.y + f.h, width: "100%", bottom: 0, backgroundColor: dim }} />
          <div style={{ position: "absolute", left: 0, top: f.y, width: Math.max(0, f.x), height: f.h, backgroundColor: dim }} />
          <div style={{ position: "absolute", left: f.x + f.w, top: f.y, right: 0, height: f.h, backgroundColor: dim }} />
        </div>
      </AbsoluteFill>
    );
  }
  if (shot.scale === "MEDIUM") {
    const m = mediumTransform(progress, shot.focus ?? { x: 0.5, y: 0.5 });
    return (
      <AbsoluteFill>
        {media({ width: "100%", height: "100%", objectFit: "cover", transform: m.transform, transformOrigin: m.transformOrigin })}
        {vignetteLayer}
      </AbsoluteFill>
    );
  }
  if (shot.wide === "bleed") {
    const isArchival = scene.provenance === "archival_documentary";
    const activeCam =
      asset.mediaType === "image" && !isArchival
        ? scene.direction?.camera && scene.direction.camera !== "still"
          ? scene.direction.camera
          : "pull"
        : undefined;
    const bleedCamera = activeCam ? cameraTransform(activeCam, progress, true) : undefined;
    const reframeScale =
      asset.mediaType === "image" && reframe?.scale && reframe.scale !== 1 ? `scale(${reframe.scale})` : "";
    const combinedTransform = [bleedCamera && bleedCamera !== "none" ? bleedCamera : "", reframeScale]
      .filter(Boolean)
      .join(" ");
    const transformOrigin =
      reframe?.originX !== undefined || reframe?.originY !== undefined
        ? `${(reframe.originX ?? 0.5) * 100}% ${(reframe.originY ?? 0.5) * 100}%`
        : undefined;
    return (
      <AbsoluteFill>
        {media({
          width: "100%",
          height: "100%",
          objectFit: "cover",
          ...(combinedTransform ? { transform: combinedTransform } : {}),
          ...(transformOrigin ? { transformOrigin } : {}),
        })}
        {vignetteLayer}
      </AbsoluteFill>
    );
  }
  // v5/v6: si el plano general tiene regiones curadas del registro verificado, ejecuta la animación documental real.
  if (asset.mediaType === "image" && scene.direction?.document) {
    return (
      <AbsoluteFill>
        <DocumentSequence url={asset.url} document={scene.direction.document} progress={progress} filter={filter} />
      </AbsoluteFill>
    );
  }
  // WIDE "field": la imagen completa, quieta, en un campo negro diseñado (conserva reencuadre verificado si aplica).
  const box = wideFieldBox(width, height);
  const fieldReframeStyle =
    asset.mediaType === "image" && reframe?.scale && reframe.scale !== 1
      ? {
          transform: `scale(${reframe.scale})`,
          transformOrigin: `${(reframe.originX ?? 0.5) * 100}% ${(reframe.originY ?? 0.5) * 100}%`,
        }
      : {};
  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#2d364b",
        backgroundImage: "radial-gradient(circle at 38% 35%, #3a4560 0%, #2d364b 58%, #262e41 100%)",
      }}
    >
      <div style={{ position: "absolute", left: box.x, top: box.y, width: box.w, height: box.h, overflow: "hidden" }}>
        {media({ width: "100%", height: "100%", objectFit: "contain", ...fieldReframeStyle })}
      </div>
    </AbsoluteFill>
  );
}

/** Ausencia dirigida / transición de tipo: año en serif, pasaje en sans, sobre pizarra oscura editorial (evita pantallas negras absolutas). */
function DirectedCard({ graphic, year }: { graphic: LongFormGraphicAsset["graphic"]; year?: string }) {
  const { width, height } = useVideoConfig();
  const t = typeScale(width, height);
  const box = wideFieldBox(width, height);
  const line = graphic.kind === "text" ? graphic.body || graphic.title : graphic.title;
  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#2d364b",
        backgroundImage: "radial-gradient(circle at 30% 25%, #3a4560 0%, #2d364b 58%, #262e41 100%)",
      }}
    >
      <div style={{ position: "absolute", left: box.x, top: box.y, width: box.w, height: box.h, display: "flex", flexDirection: "column", justifyContent: "center", gap: Math.round(t.cardLine * 0.8) }}>
        {year && <div style={{ fontFamily: TYPE.serif, fontSize: t.cardYear, lineHeight: 1, color: "#efe9dd" }}>{year}</div>}
        <div style={{ fontFamily: TYPE.sans, fontSize: t.cardLine, lineHeight: 1.35, color: "#e8e3d9", maxWidth: Math.min(box.w, t.cardLine * 26) }}>{line}</div>
      </div>
    </AbsoluteFill>
  );
}

/**
 * Rótulos v5 como parte de la película: arriba a la izquierda la procedencia
 * ("Recreación IA"), la carencia y el año/lugar de la secuencia; arriba a la
 * derecha el crédito. Mismos márgenes y escala en 16:9 y 9:16; nunca sobre los
 * subtítulos ni dentro de la caja de la imagen de un plano general.
 */
export function DirectedLabels({ scene, shot }: { scene: LongFormShotScene; shot: ShotDirection }) {
  const { width, height } = useVideoConfig();
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const safe = safeAreas(width, height);
  const t = typeScale(width, height);
  const label = provenanceLabel(scene.provenance);
  const slugOpacity = shot.slug ? interpolate(frame / fps, [0, 0.4, 3.2, 3.8], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" }) : 0;
  const shadow = "0 1px 3px rgba(0,0,0,0.85)";
  return (
    <AbsoluteFill>
      <div style={{ position: "absolute", left: safe.side, top: safe.top, display: "flex", flexDirection: "column", alignItems: "flex-start", gap: Math.round(t.label * 0.5) }}>
        {scene.pending && <div style={{ fontFamily: TYPE.sans, fontSize: t.label, fontWeight: 700, color: "#ff8a80", textShadow: shadow, letterSpacing: "0.04em" }}>Material pendiente</div>}
        {label && <div style={{ fontFamily: TYPE.sans, fontSize: t.label, fontWeight: 700, color: "#ffffff", textShadow: shadow, letterSpacing: "0.06em", borderBottom: "2px solid rgba(255,255,255,0.85)", paddingBottom: 4 }}>{label}</div>}
        {shot.slug && slugOpacity > 0 && (
          <div style={{ opacity: slugOpacity, marginTop: Math.round(t.label * 0.4) }}>
            {shot.slug.year && <div style={{ fontFamily: TYPE.serif, fontSize: t.year, lineHeight: 1, color: "#f3eee4", textShadow: shadow }}>{shot.slug.year}</div>}
            {shot.slug.place && <div style={{ fontFamily: TYPE.sans, fontSize: t.place, letterSpacing: "0.18em", textTransform: "uppercase", color: "rgba(255,255,255,0.88)", textShadow: shadow, marginTop: 8 }}>{shot.slug.place}</div>}
          </div>
        )}
      </div>
      {(shot.statement || shot.name) && (
        <ImpactType statement={shot.statement} name={shot.name} />
      )}
      {scene.creditText && (
        <div style={{ position: "absolute", right: safe.side, top: safe.top, maxWidth: Math.round(width * (height > width ? 0.5 : 0.36)), textAlign: "right", fontFamily: TYPE.sans, fontSize: t.credit, lineHeight: 1.3, color: "rgba(255,255,255,0.8)", textShadow: shadow, overflowWrap: "anywhere" }}>
          {scene.creditText}
        </div>
      )}
    </AbsoluteFill>
  );
}

/**
 * v6: la tipografía de impacto vive SOBRE la imagen, abajo a la izquierda y por encima de la banda de
 * subtítulos: año en serif grande + lugar en sans (declaración de apertura), o el nombre verificado en serif.
 */
function ImpactType({ statement, name }: { statement?: { year?: string; place?: string }; name?: string }) {
  const { width, height, fps } = useVideoConfig();
  const frame = useCurrentFrame();
  const safe = safeAreas(width, height);
  const t = typeScale(width, height);
  const u = Math.min(width, height);
  const bottom = height - (safe.bottom + Math.round(t.caption * 1.3 * 2 + 32) + Math.round(u * 0.03));
  const seconds = frame / fps;
  const opacity = statement
    ? interpolate(seconds, [0.3, 1.1, 6.2, 7.2], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })
    : interpolate(seconds, [0.8, 1.5, 5.4, 6.2], [0, 1, 1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  if (opacity <= 0) return null;
  const shadow = "0 2px 18px rgba(0,0,0,0.75), 0 1px 3px rgba(0,0,0,0.9)";
  return (
    <div style={{ position: "absolute", left: safe.side, top: 0, height: bottom, display: "flex", flexDirection: "column", justifyContent: "flex-end", opacity }}>
      {statement?.year && <div style={{ fontFamily: TYPE.serif, fontSize: Math.round(u * 0.15), lineHeight: 0.95, color: "#f6f1e7", textShadow: shadow }}>{statement.year}</div>}
      {statement?.place && <div style={{ fontFamily: TYPE.sans, fontSize: Math.round(u * 0.03), fontWeight: 700, letterSpacing: "0.2em", textTransform: "uppercase", color: "#ffffff", textShadow: "0 0 2px rgba(0,0,0,0.95), 0 1px 4px rgba(0,0,0,0.9), 0 2px 16px rgba(0,0,0,0.8)", marginTop: Math.round(u * 0.012) }}>{statement.place}</div>}
      {name && <div style={{ fontFamily: TYPE.serif, fontSize: Math.round(u * 0.056), lineHeight: 1.05, color: "#f6f1e7", textShadow: shadow }}>{name}</div>}
    </div>
  );
}

const LANDSCAPE_SAFE = safeAreas(1920, 1080);

export function SceneLabels({ scene, safe = LANDSCAPE_SAFE }: { scene: LongFormShotScene; safe?: SafeAreas }) {
  const label = provenanceLabel(scene.provenance);
  if (!label && !scene.creditText && !scene.pending) return null;
  return (
    <AbsoluteFill style={{ justifyContent: "flex-start", alignItems: "flex-start", padding: `${safe.top}px ${safe.side}px` }}>
      <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: 10, maxWidth: "100%", fontFamily: "Arial, Helvetica, sans-serif" }}>
        {scene.pending && (
          <div style={{ padding: "8px 16px", borderRadius: 8, backgroundColor: "rgba(200,40,40,0.9)", color: "white", fontSize: 30, fontWeight: 800 }}>
            Material pendiente
          </div>
        )}
        {label && (
          <div style={{ padding: "6px 14px", borderRadius: 999, backgroundColor: "rgba(10,10,14,0.62)", border: "1px solid rgba(255,255,255,0.35)", color: "white", fontSize: safe.labelFontSize, fontWeight: 700, textShadow: "0 1px 4px rgba(0,0,0,0.7)" }}>
            {label}
          </div>
        )}
        {scene.creditText && (
          <div style={{ padding: "4px 12px", borderRadius: 6, backgroundColor: "rgba(10,10,14,0.5)", color: "rgba(255,255,255,0.92)", fontSize: safe.labelFontSize, overflowWrap: "anywhere", textShadow: "0 1px 4px rgba(0,0,0,0.8)" }}>
            {scene.creditText}
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
}

// --- Gráficos determinísticos (texto/diagrama/mapa) — sin IA, sin red ----

function GraphicRenderer({ graphic, progress }: { graphic: LongFormGraphicAsset["graphic"]; progress: number }) {
  switch (graphic.kind) {
    case "curated_svg":
      return <CuratedSvgCard graphic={graphic} progress={progress} />;
    case "text":
      return <TextCard graphic={graphic} />;
    case "diagram":
      return <DiagramCard graphic={graphic} />;
    case "map":
      return <MapCard graphic={graphic} />;
    default:
      return null;
  }
}

function GraphicBackground({ children }: { children: React.ReactNode }) {
  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#0b0d14",
        backgroundImage: "radial-gradient(circle at 30% 20%, #1a1f2e 0%, #0b0d14 70%)",
        justifyContent: "center",
        alignItems: "center",
        padding: 96,
      }}
    >
      {children}
    </AbsoluteFill>
  );
}

function TextCard({ graphic }: { graphic: LongFormTextGraphic }) {
  if (graphic.size === "large") {
    // Por encima de la franja de subtítulos; el preflight (fitLargeCard) garantiza que cabe sin encoger.
    return (
      <GraphicBackground>
        <div style={{ maxWidth: LARGE_CARD.MAX_WIDTH_PX, textAlign: "center", fontFamily: "Arial, Helvetica, sans-serif", marginBottom: 200 }}>
          <div style={{ fontSize: LARGE_CARD.TITLE_PX, lineHeight: LARGE_CARD.TITLE_LINE_HEIGHT, fontWeight: 800, color: "#f2f0ff" }}>{graphic.title}</div>
          {graphic.body && (
            <div style={{ marginTop: LARGE_CARD.GAP_PX, fontSize: LARGE_CARD.BODY_PX, lineHeight: LARGE_CARD.BODY_LINE_HEIGHT, color: "white" }}>{graphic.body}</div>
          )}
          {graphic.citation && <div style={{ marginTop: 24, fontSize: 28, color: "#b9b3e6" }}>{graphic.citation}</div>}
        </div>
      </GraphicBackground>
    );
  }
  return (
    <GraphicBackground>
      <div style={{ maxWidth: 1400, textAlign: "center", fontFamily: "Arial, Helvetica, sans-serif" }}>
        <div style={{ fontSize: 40, fontWeight: 800, color: "#e8e6f5", marginBottom: 24 }}>{graphic.title}</div>
        <div style={{ fontSize: 32, color: "white", lineHeight: 1.45 }}>{graphic.body}</div>
        {graphic.citation && (
          <div style={{ marginTop: 28, fontSize: 20, color: "#9d97c9" }}>{graphic.citation}</div>
        )}
      </div>
    </GraphicBackground>
  );
}

function DiagramCard({ graphic }: { graphic: LongFormDiagramGraphic }) {
  const W = 1600;
  const H = 800;
  const nodeById = new Map(graphic.nodes.map((n) => [n.id, n]));

  return (
    <GraphicBackground>
      <div style={{ width: "100%", textAlign: "center" }}>
        <div style={{ fontSize: 32, fontWeight: 700, color: "#e8e6f5", marginBottom: 16, fontFamily: "Arial, sans-serif" }}>
          {graphic.title}
        </div>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
          {graphic.edges.map((edge, i) => {
            const from = nodeById.get(edge.from);
            const to = nodeById.get(edge.to);
            if (!from || !to) return null;
            const x1 = from.x * W;
            const y1 = from.y * H;
            const x2 = to.x * W;
            const y2 = to.y * H;
            return (
              <g key={i}>
                <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#8f7ff5" strokeWidth={2} opacity={0.7} />
                {edge.label && (
                  <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 8} fill="#c9c4f0" fontSize={18} textAnchor="middle" fontFamily="Arial, sans-serif">
                    {edge.label}
                  </text>
                )}
              </g>
            );
          })}
          {graphic.nodes.map((node) => (
            <g key={node.id}>
              <circle cx={node.x * W} cy={node.y * H} r={14} fill="#8f7ff5" />
              <text x={node.x * W} y={node.y * H + 40} fill="white" fontSize={22} textAnchor="middle" fontFamily="Arial, sans-serif">
                {node.label}
              </text>
            </g>
          ))}
        </svg>
      </div>
    </GraphicBackground>
  );
}

/** SVG curado: la base se dibuja tal cual; el trazo y la etiqueta APROBADOS se revelan con el tiempo (sin geometría nueva). */
function CuratedSvgCard({ graphic, progress, directed = false }: { graphic: LongFormCuratedSvgGraphic; progress: number; directed?: boolean }) {
  const { pathDrawn, labelOpacity } = svgRevealState(progress);
  const { svg } = graphic;
  return (
    <AbsoluteFill style={{ backgroundColor: directed ? "#050505" : "#0b0d14", justifyContent: "center", alignItems: "center" }}>
      <svg viewBox={svg.viewBox} preserveAspectRatio="xMidYMid meet" style={{ width: "100%", height: "100%" }}>
        <g dangerouslySetInnerHTML={{ __html: svg.baseMarkup }} />
        <path d={svg.path.d} fill="none" stroke={svg.path.stroke} strokeWidth={svg.path.strokeWidth} strokeLinecap="round" strokeLinejoin="round" pathLength={1} strokeDasharray={1} strokeDashoffset={1 - pathDrawn} />
        <text x={svg.label.x} y={svg.label.y} fontSize={svg.label.fontSize} fill={svg.label.fill} opacity={labelOpacity} fontFamily={directed ? TYPE.sans : "Arial, Helvetica, sans-serif"} fontWeight={directed ? 600 : 700}>
          {svg.label.text}
        </text>
      </svg>
    </AbsoluteFill>
  );
}

/** Proyección equirrectangular simple — copia intencional de la de diagram-map.ts (ver comentario de cabecera de este archivo sobre aislamiento del bundle). */
function projectMarkerLocal(marker: LongFormMapMarker, bounds: LongFormMapGraphic["bounds"]) {
  const lonSpan = bounds.maxLon - bounds.minLon;
  const latSpan = bounds.maxLat - bounds.minLat;
  const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
  return {
    xNorm: clamp01((marker.longitude - bounds.minLon) / lonSpan),
    yNorm: clamp01(1 - (marker.latitude - bounds.minLat) / latSpan),
  };
}

function MapCard({ graphic }: { graphic: LongFormMapGraphic }) {
  const W = 1600;
  const H = 800;

  return (
    <GraphicBackground>
      <div style={{ width: "100%", textAlign: "center" }}>
        <div style={{ fontSize: 32, fontWeight: 700, color: "#e8e6f5", marginBottom: 16, fontFamily: "Arial, sans-serif" }}>
          {graphic.title}
        </div>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
          <rect x={0} y={0} width={W} height={H} fill="#12172a" stroke="#2a3050" strokeWidth={2} />
          {Array.from({ length: 5 }).map((_, i) => (
            <line key={`v${i}`} x1={(W / 4) * i} y1={0} x2={(W / 4) * i} y2={H} stroke="#1e2440" strokeWidth={1} />
          ))}
          {Array.from({ length: 5 }).map((_, i) => (
            <line key={`h${i}`} x1={0} y1={(H / 4) * i} x2={W} y2={(H / 4) * i} stroke="#1e2440" strokeWidth={1} />
          ))}
          {graphic.markers.map((marker) => {
            const { xNorm, yNorm } = projectMarkerLocal(marker, graphic.bounds);
            return (
              <g key={marker.id}>
                <circle cx={xNorm * W} cy={yNorm * H} r={12} fill="#e24b4b" />
                <text x={xNorm * W} y={yNorm * H - 20} fill="white" fontSize={22} textAnchor="middle" fontFamily="Arial, sans-serif">
                  {marker.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </GraphicBackground>
  );
}

/** Portada de apertura: visible desde el primer fotograma (sin fundido de entrada) y se desvanece al final de su ventana. */
function OpeningCover({ spec, firstSceneEndSeconds, labelsTopLeft }: { spec: CoverSpec; firstSceneEndSeconds: number; labelsTopLeft: boolean }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { untilSeconds, fadeOutSeconds } = coverWindowSeconds(firstSceneEndSeconds);
  const t = frame / fps;
  if (t >= untilSeconds) return null;
  const opacity = interpolate(t, [untilSeconds - fadeOutSeconds, untilSeconds], [1, 0], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return (
    <AbsoluteFill>
      <OpeningTitle spec={spec} layout={fitCover(spec, "video", { labelsTopLeft })} opacity={opacity} />
    </AbsoluteFill>
  );
}

// --- Captions (adaptadas a 16:9 — zonas seguras de YouTube, no TikTok) ---

// Zonas seguras por proporción (16:9: 120 px abajo / 1400 px de ancho, como antes; 9:16: ver safeAreas).
const CAPTION_APPEAR_FRAMES = 5;

function Captions({ captions, accentColor, directed = false }: { captions: LongFormCaption[]; accentColor: string; directed?: boolean }) {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const safe = safeAreas(width, height);
  const ts = typeScale(width, height);
  const t = frame / fps;

  const active = captions.find((c) => t >= c.startSeconds && t < c.endSeconds);
  if (!active) return null;

  const activeStartFrame = Math.round(active.startSeconds * fps);
  const framesSinceStart = frame - activeStartFrame;
  const appearProgress = Math.min(1, Math.max(0, framesSinceStart / CAPTION_APPEAR_FRAMES));
  const opacity = interpolate(appearProgress, [0, 1], [0, 1]);
  const translateY = interpolate(appearProgress, [0, 1], [10, 0]);

  const emphasisSet = new Set((active.emphasisWords ?? []).map((w) => w.toLowerCase()));
  const words = active.text.split(/\s+/);

  if (directed) {
    // v5: misma sans que los rótulos, sin borde de color; legible sobre cualquier imagen.
    return (
      <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", paddingBottom: safe.bottom, paddingLeft: safe.side, paddingRight: safe.side }}>
        <div style={{ maxWidth: safe.captionMaxWidth, padding: "10px 22px", borderRadius: 6, backgroundColor: "rgba(0,0,0,0.58)", opacity, transform: `translateY(${translateY}px)` }}>
          <div style={{ fontFamily: TYPE.sans, fontWeight: 600, fontSize: ts.caption, color: "white", textAlign: "center", lineHeight: 1.3 }}>{active.text}</div>
        </div>
      </AbsoluteFill>
    );
  }

  return (
    <AbsoluteFill style={{ justifyContent: "flex-end", alignItems: "center", paddingBottom: safe.bottom, paddingLeft: safe.side, paddingRight: safe.side }}>
      <div
        style={{
          maxWidth: safe.captionMaxWidth,
          padding: "14px 32px",
          borderRadius: 14,
          backgroundColor: "rgba(10,10,14,0.68)",
          border: "1px solid rgba(143,127,245,0.35)",
          opacity,
          transform: `translateY(${translateY}px)`,
        }}
      >
        <div
          style={{
            fontFamily: "Arial, Helvetica, sans-serif",
            fontWeight: 800,
            fontSize: safe.captionFontSize,
            color: "white",
            textAlign: "center",
            lineHeight: 1.25,
            textShadow: "0 2px 8px rgba(0,0,0,0.9), 0 0 20px rgba(0,0,0,0.7)",
            WebkitTextStroke: "1px rgba(0,0,0,0.35)",
          }}
        >
          {words.map((word, i) => {
            const stripped = word.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
            const isEmphasis = emphasisSet.has(stripped);
            return (
              <span key={i} style={isEmphasis ? { color: accentColor } : undefined}>
                {word}
                {i < words.length - 1 ? " " : ""}
              </span>
            );
          })}
        </div>
      </div>
    </AbsoluteFill>
  );
}

const LOGO_BADGE_TOP = 48;
const LOGO_BADGE_RIGHT = 48;

function LogoBadge({ accentColor }: { accentColor: string }) {
  return (
    <AbsoluteFill style={{ justifyContent: "flex-start", alignItems: "flex-end" }}>
      <div
        style={{
          marginTop: LOGO_BADGE_TOP,
          marginRight: LOGO_BADGE_RIGHT,
          display: "flex",
          alignItems: "center",
          gap: 8,
          padding: "8px 14px",
          borderRadius: 999,
          backgroundColor: "rgba(10,10,14,0.55)",
          border: "1px solid rgba(255,255,255,0.14)",
        }}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <g stroke={accentColor} strokeWidth="1.5" strokeLinecap="round">
            <ellipse cx="12" cy="12" rx="10" ry="4.1" />
            <ellipse cx="12" cy="12" rx="10" ry="4.1" transform="rotate(60 12 12)" />
            <ellipse cx="12" cy="12" rx="10" ry="4.1" transform="rotate(120 12 12)" />
          </g>
          <circle cx="12" cy="12" r="2.6" fill={accentColor} />
        </svg>
        <span style={{ fontFamily: "Arial, Helvetica, sans-serif", fontWeight: 700, fontSize: 20, color: "white", textShadow: "0 1px 4px rgba(0,0,0,0.6)" }}>
          Atomicvid
        </span>
      </div>
    </AbsoluteFill>
  );
}
