// Manifiestos de las 3 GitHub Apps del Corrector 2.0 (flujo oficial "Registering a GitHub App from a manifest").
// Sin webhooks, privadas, permisos mínimos. Fuente de verdad: src/lib/corrector/identities.ts (una prueba verifica que coinciden).
window.CORRECTOR_APPS = {
  detector: {
    env: "corrector-detector", variable: "CORRECTOR_DETECTOR_CLIENT_ID", secret: "CORRECTOR_DETECTOR_PRIVATE_KEY",
    manifest: {
      name: "atomivid-detector", url: "https://github.com/hanzmo16-png/Atomivid", public: false,
      hook_attributes: { url: "https://github.com/hanzmo16-png/Atomivid", active: false },
      redirect_url: "https://atomivid-git-grok-corrector-v2-atomivid.vercel.app/corrector-setup/callback.html",
      default_permissions: { metadata: "read", actions: "read", checks: "read", contents: "read", deployments: "read", issues: "read", pull_requests: "read" },
      default_events: [],
      description: "ATOMIVID DETECTOR: solo lectura (Actions, checks, despliegues, issues, PR). Sin escritura, sin merge, sin administración."
    }
  },
  corrector: {
    env: "corrector-writer", variable: "CORRECTOR_CORRECTOR_CLIENT_ID", secret: "CORRECTOR_CORRECTOR_PRIVATE_KEY",
    manifest: {
      name: "atomivid-corrector", url: "https://github.com/hanzmo16-png/Atomivid", public: false,
      hook_attributes: { url: "https://github.com/hanzmo16-png/Atomivid", active: false },
      redirect_url: "https://atomivid-git-grok-corrector-v2-atomivid.vercel.app/corrector-setup/callback.html",
      default_permissions: { metadata: "read", contents: "write", pull_requests: "write" },
      default_events: [],
      description: "ATOMIVID CORRECTOR: empuja solo ramas corrector/** y abre PR en BORRADOR. Sin workflows, sin merge (ruleset), sin despliegue, sin administración."
    }
  },
  reviewer: {
    env: "corrector-reviewer", variable: "CORRECTOR_REVIEWER_CLIENT_ID", secret: "CORRECTOR_REVIEWER_PRIVATE_KEY",
    manifest: {
      name: "atomivid-reviewer", url: "https://github.com/hanzmo16-png/Atomivid", public: false,
      hook_attributes: { url: "https://github.com/hanzmo16-png/Atomivid", active: false },
      redirect_url: "https://atomivid-git-grok-corrector-v2-atomivid.vercel.app/corrector-setup/callback.html",
      default_permissions: { metadata: "read", contents: "read", checks: "read", pull_requests: "write" },
      default_events: [],
      description: "ATOMIVID REVIEWER: revisión independiente (comentario de revisión en el PR). Sin escritura de código, sin push, sin merge."
    }
  }
};
