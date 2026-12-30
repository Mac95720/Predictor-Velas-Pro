# Predictor de velas Pro (v2.1.1 — Android PWA)

## Mejoras incluidas en v2.1.1
* **Radar rotativo con control de cuota Twelve Data (≤ 8 req/min):** en lugar de lanzar 8 peticiones simultáneas, consulta 1 activo por turno con un contador en tiempo real (`0/8 req/min`) y reserva margen cuando el análisis está activo.
* **Caché sincronizada con el ciclo principal:** el activo que estás observando actualiza su puntaje en el radar sin gastar una petición extra.
* **Evaluación estadística real (`refClose` intacto):** al confirmar la vela de cierre, se asigna `targetTime` sin sobrescribir el precio de referencia original (`refClose`) con el que se emitió la señal.
* **Aislamiento y archivo de ciclos anteriores:** cada vez que detienes o cambias de activo/temporalidad (manual o por sugerencia de 15s), se guarda un resumen aislado del ciclo (`#id`, par, temporalidad, aciertos, fallos, dojis, % y hora Chile).
* **Nuevo icono `icon.svg` con el nombre de la app:** incluido en el paquete, en la barra superior de la PWA y en `manifest.json` / `sw.js` sin 404.
