import type { AppLocale } from "./index";

export type AppMessages = {
  localeLabel: string;
  nav: {
    pricing: string;
    signIn: string;
    createAccount: string;
    waitlist: string;
    dashboard: string;
    library: string;
    billing: string;
    signOut: string;
    languageAria: string;
  };
  landing: {
    badge: string;
    heroTitle: string;
    heroSubtitle: string;
    heroCtaPrimary: string;
    heroCtaWaitlist: string;
    heroCtaSecondary: string;
    showcaseEyebrow: string;
    showcaseTitle: string;
    formats: {
      reels: { name: string; desc: string };
      longForm: { name: string; desc: string };
      videoPodcast: { name: string; desc: string };
      audioPodcast: { name: string; desc: string };
    };
  };
  profiles: {
    chooseTitle: string;
    durationLabel: string;
    selected: string;
    choose: string;
    estimatedInvestment: string;
    creditSingular: string;
    creditPlural: string;
    showSample: string;
    hideSample: string;
    realSamplePrefix: string;
    noExtraCharge: string;
    summarySummaryPrefix: string;
    summaryNote: string;
    motionStudio: {
      badge: string;
      tagline: string;
      summary: string;
      bullets: {
        reels: string[];
        long_form: string[];
        video_podcast: string[];
      };
    };
    cinemaUltra: {
      badge: string;
      tagline: string;
      summary: string;
      bullets: {
        reels: string[];
        long_form: string[];
        video_podcast: string[];
      };
    };
  };
  production: {
    contentLanguageHint: string;
    inProgress: string;
    completed: string;
    failed: string;
    download: string;
    retry: string;
    cancel: string;
  };
  errors: {
    unauthenticated: string;
    invalidInput: string;
    generic: string;
    insufficientCredits: string;
  };
};

export const MESSAGES: Record<AppLocale, AppMessages> = {
  es: {
    localeLabel: "Español",
    nav: {
      pricing: "Planes",
      signIn: "Iniciar sesión",
      createAccount: "Crear cuenta",
      waitlist: "Avisarme",
      dashboard: "Panel",
      library: "Biblioteca",
      billing: "Facturación",
      signOut: "Cerrar sesión",
      languageAria: "Cambiar idioma de la interfaz",
    },
    landing: {
      badge: "Estudio audiovisual con IA",
      heroTitle: "De una idea a un video de cine, sin cámara ni edición",
      heroSubtitle:
        "ATOMIVID produce Reels, documentales para YouTube, Video Podcasts y Audio Podcasts con guion, narración natural, dirección visual, música y subtítulos listos para publicar.",
      heroCtaPrimary: "Crear cuenta",
      heroCtaWaitlist: "Avisarme cuando abran los pagos",
      heroCtaSecondary: "Ver planes",
      showcaseEyebrow: "Estudio audiovisual completo",
      showcaseTitle: "Cuatro formatos. Dos niveles de dirección cinematográfica.",
      formats: {
        reels: { name: "Reels & Shorts", desc: "Vertical 9:16 listo para redes" },
        longForm: { name: "YouTube Long Form", desc: "Documentales 16:9 hasta 30 min" },
        videoPodcast: { name: "Video Podcast", desc: "Presentadores con voz sincronizada" },
        audioPodcast: { name: "Audio Podcast", desc: "Episodios exclusivamente sonoros" },
      },
    },
    profiles: {
      chooseTitle: "Elige la calidad de tu producción",
      durationLabel: "Duración",
      selected: "Seleccionado",
      choose: "Elegir",
      estimatedInvestment: "Inversión estimada",
      creditSingular: "crédito propuesto",
      creditPlural: "créditos propuestos",
      showSample: "Ver muestra real",
      hideSample: "Ocultar muestra",
      realSamplePrefix: "Muestra real de",
      noExtraCharge: "Sin cargo adicional",
      summarySummaryPrefix: "Ver resumen de créditos y tarifas",
      summaryNote:
        "Los precios y cobros definitivos no se activan hasta la aprobación final de dirección; no se realiza ningún cargo al seleccionar este perfil.",
      motionStudio: {
        badge: "Calidad Profesional",
        tagline: "Imágenes cinematográficas con movimiento y profundidad",
        summary:
          "Ideal para publicar con consistencia y estética profesional: imágenes de alta definición, parallax 3D, transiciones fluidas y narración natural.",
        bullets: {
          reels: [
            "Escenas ilustradas y fotorrealistas en alta definición",
            "Parallax 3D, zoom suave y dirección de cámara",
            "Narración natural, música y subtítulos dinámicos",
          ],
          long_form: [
            "Documental Full HD con dirección visual cuidada",
            "Parallax 3D, mapas y transiciones cinematográficas",
            "Narración de estudio y mezcla de audio equilibrada",
          ],
          video_podcast: [
            "Tus presentadores con sincronización labial natural",
            "Escenas visuales animadas entre intervenciones",
            "Subtítulos limpios y audio listo para publicar",
          ],
        },
      },
      cinemaUltra: {
        badge: "Estándar Cinematográfico",
        tagline: "Escenas reales de video con acción física y sonido inmersivo",
        summary:
          "Nuestro nivel insignia para lanzamientos y contenido memorable: movimiento real dentro de cada plano, edición ágil y atmósfera sonora de cine.",
        bullets: {
          reels: [
            "Secuencias de video con acción y física real en cada toma",
            "Edición rápida estilo tráiler pensada para retener atención",
            "Sonido ambiental inmersivo integrado con tu narración",
          ],
          long_form: [
            "Secuencias cinematográficas reales en momentos clave",
            "Apertura, giros narrativos y clímax de alto impacto",
            "Diseño sonoro envolvente en Full HD 1920×1080",
          ],
          video_podcast: [
            "Presentadores intactos con sincronización natural",
            "Escenas cinematográficas que ilustran los temas clave",
            "Atmósfera sonora premium durante todo el episodio",
          ],
        },
      },
    },
    production: {
      contentLanguageHint: "El idioma del contenido generado es independiente del idioma de la interfaz.",
      inProgress: "En producción",
      completed: "Listo",
      failed: "Requiere atención",
      download: "Descargar",
      retry: "Reintentar",
      cancel: "Cancelar",
    },
    errors: {
      unauthenticated: "Inicia sesión para continuar.",
      invalidInput: "Revisa los datos ingresados e inténtalo de nuevo.",
      generic: "Ocurrió un error inesperado. Tu trabajo sigue guardado.",
      insufficientCredits: "Saldo de créditos insuficiente para esta producción.",
    },
  },
  en: {
    localeLabel: "English",
    nav: {
      pricing: "Pricing",
      signIn: "Sign in",
      createAccount: "Create account",
      waitlist: "Notify me",
      dashboard: "Dashboard",
      library: "Library",
      billing: "Billing",
      signOut: "Sign out",
      languageAria: "Switch interface language",
    },
    landing: {
      badge: "AI Audiovisual Studio",
      heroTitle: "From an idea to cinema-grade video, no camera or editing needed",
      heroSubtitle:
        "ATOMIVID produces Reels, YouTube documentaries, Video Podcasts, and Audio Podcasts with natural narration, visual direction, music, and captions ready to publish.",
      heroCtaPrimary: "Create account",
      heroCtaWaitlist: "Notify me when checkout opens",
      heroCtaSecondary: "View plans",
      showcaseEyebrow: "Complete audiovisual studio",
      showcaseTitle: "Four formats. Two levels of cinematic direction.",
      formats: {
        reels: { name: "Reels & Shorts", desc: "Vertical 9:16 ready for social" },
        longForm: { name: "YouTube Long Form", desc: "16:9 documentaries up to 30 min" },
        videoPodcast: { name: "Video Podcast", desc: "Hosts with natural lip-sync" },
        audioPodcast: { name: "Audio Podcast", desc: "Audio-only episodes" },
      },
    },
    profiles: {
      chooseTitle: "Choose your production quality",
      durationLabel: "Duration",
      selected: "Selected",
      choose: "Select",
      estimatedInvestment: "Estimated investment",
      creditSingular: "proposed credit",
      creditPlural: "proposed credits",
      showSample: "Watch real sample",
      hideSample: "Hide sample",
      realSamplePrefix: "Real sample of",
      noExtraCharge: "No extra charge",
      summarySummaryPrefix: "View credit & pricing summary",
      summaryNote:
        "Final pricing and live billing remain inactive until leadership approval; no charge is made when selecting this profile.",
      motionStudio: {
        badge: "Professional Quality",
        tagline: "Cinematic imagery with smooth motion and depth",
        summary:
          "Built for consistent, polished publishing: high-definition visuals, 3D parallax, fluid transitions, and natural narration.",
        bullets: {
          reels: [
            "High-definition photorealistic and illustrated scenes",
            "3D parallax, gentle zoom, and camera direction",
            "Natural voiceover, music, and dynamic captions",
          ],
          long_form: [
            "Full HD documentary with cohesive visual direction",
            "3D parallax, maps, and cinematic transitions",
            "Studio narration and balanced audio mixing",
          ],
          video_podcast: [
            "Your hosts with natural lip synchronization",
            "Animated visual scenes between host segments",
            "Crisp captions and publish-ready audio",
          ],
        },
      },
      cinemaUltra: {
        badge: "Cinema Standard",
        tagline: "Real video sequences with physical motion and immersive sound",
        summary:
          "Our flagship tier for launches and unforgettable storytelling: real motion inside every shot, agile trailer pacing, and theatrical sound design.",
        bullets: {
          reels: [
            "Video sequences with real physical action in every shot",
            "Fast trailer-style editing built to hold attention",
            "Immersive ambient sound blended with your narration",
          ],
          long_form: [
            "Real cinematic sequences at pivotal narrative beats",
            "High-impact hook, act turns, and dramatic climax",
            "Surround-feeling sound design in Full HD 1920×1080",
          ],
          video_podcast: [
            "Natural, uninterrupted host lip synchronization",
            "Cinematic visual sequences supporting key topics",
            "Premium atmospheric audio throughout the episode",
          ],
        },
      },
    },
    production: {
      contentLanguageHint: "Generated content language is independent from your interface language.",
      inProgress: "In production",
      completed: "Ready",
      failed: "Needs attention",
      download: "Download",
      retry: "Retry",
      cancel: "Cancel",
    },
    errors: {
      unauthenticated: "Please sign in to continue.",
      invalidInput: "Please review your inputs and try again.",
      generic: "Something unexpected happened. Your work is safely saved.",
      insufficientCredits: "Insufficient credit balance for this production.",
    },
  },
};

export function getMessages(locale: AppLocale): AppMessages {
  return MESSAGES[locale] ?? MESSAGES.es;
}
