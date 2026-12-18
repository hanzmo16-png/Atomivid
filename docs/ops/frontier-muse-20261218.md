# Frontier / Muse: integración incremental — 18 diciembre 2026

Base de trabajo: PR 446, `ac4a46fa2971b123a8b3906eaa7372930ca28212`. Producción observada en `a1c928915416a77180855d7692a90fef8a1f55eb`. No reemplaza el motor V6 ni los candidatos privados posteriores; integrar únicamente este delta tras revisar conflictos. Sin cambios en configuración de producción, saldos, RLS, proveedores ni topes del Corrector.

## AQL
- Adaptación propia inspirada en FrontierCutBench: L1 integridad completa, hash SHA-256, reproducción y despliegue; L2 fidelidad al guion, narrativa, continuidad, voz, subtítulos/lip-sync; L3 dirección creativa. L1 pesa 10, L2 70, L3 20. Umbral 85/100 en total y por nivel editorial; los criterios críticos requieren al menos 70/100. Una evidencia parcial, obsoleta, fixture, sin hash o despliegue discordante no acredita una salida.
- En Command Center y resumen AQL se distingue integridad de calidad editorial. El nuevo reporte no cambia los resultados históricos ni implica que se generó un video nuevo.
- La revisión artística es humana, local y explícita; no se escribe en producción ni se simula como automática. Cada criterio debe aportar evidencia y timecode, ligado al SHA exacto de clip y guion. El CLI vuelve a calcular ambos hashes. La revisión no autentica al firmante y no es una certificación productiva. No se ha realizado una evaluación creativa real.

## Corrector + Sentinel
- Un defecto AQL solo entra al precheck de gasto cuando el último ciclo auténtico es fresco (75 min), despliegue y runner coinciden, existen fallos actuales, no hay asignación AQL ni reclamo de otro miembro sobre el módulo, Sentinel fue leído y readiness del producto es PASS. Los problemas de recursos y STOP no se remiten al modelo.
- Se revisa al reclamar, antes de reservar, durante model-precheck y antes de la llamada. Sigue siendo un control de observación y no una reserva atómica del AQL; permanecen las protecciones del Cost Guard, la reserva CAS, revisión independiente y aprobación del propietario. No se da permiso de gasto por observar readiness.
- Proyección correcta: saldo libre desconocido, no confundir presupuesto interno con billetera; fechas de consumo en la zona del presupuesto, STOP, incertidumbre y límites visibles. No se integra una tarjeta nueva sin fuente real.
- El presupuesto versionado existente permanece exactamente como está ($0.50/reparación, $2/día, $20/mes).

## Muse 2 (piloto local, sin llamadas)
- Fal publica $0.01/imagen y $0.08/segundo de image-to-video en las páginas de los endpoints consultadas el 18-dic. Su guía indica una tarifa distinta; se usa la más alta en el cálculo y se exige verificarla de nuevo antes de cualquier envío.
- 3 imágenes + 3 clips de 5s: $1.23 de inferencia estimada. Techo propuesto total $1.50, NO autorizado/reservado por el módulo. Sin reintentos, extensiones, ni costos auxiliares fingidos. Comparar con assets ya existentes/consentidos de Recraft/FLUX y proveedor de movimiento vigente; costos de baseline si no existen deben presupuestarse aparte.
- La cuenta fal es compartida: `shared-account-guard.ts` explícitamente documenta que no existe acreditación de admisión atómica por cuenta. Por eso no se registra Muse ni se habilita un adaptador de ejecución. Próxima condición: reserva atómica conjunta, conciliación de costos máximos y auxiliares, fondos reales, pricing vigente, aprobación de referencias y ejecución aislada.
- Caso de prueba: documental, reel publicitario, educación. Medir éxito editorial, continuidad y costo por segundo usable, incluyendo intentos rechazados. No promueve el proveedor automáticamente, aun con resultado positivo.

Comandos reproducibles (local, $0):
```sh
npm run test:frontier-muse
node --import tsx scripts/quality/frontier-muse.ts muse-plan
node --import tsx scripts/quality/frontier-muse.ts muse-evaluate receipts.json
node --import tsx scripts/quality/frontier-muse.ts review cycle.json review.json asset.mp4 script.txt
```

Los fixtures de pruebas son solo controles de lógica, no outputs de Muse ni videos reales.
