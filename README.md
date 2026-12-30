# Predictor de velas Pro (v2.7.0)

* **Banner superior accionable + umbral configurable:** chips `55% / 60% / 65% / 70%` persistidos en `localStorage`, botón directo **Cambiar a <par>**, desplegable **Top 3** y etiqueta **Fallback** cuando ningún par supera el umbral.
* **Escaneo cada 1 min:** contador `Scan en MM:SS` sincronizado con el ciclo de 60 s del radar.
* **Pulsómetro de Vela Viva:** tarjeta central ancha con cuerpo reactivo, línea *ghost* del cierre previo, pulso proporcional a la fuerza del delta y barra magnética `↓ / ↑` flanqueada por `Prev` y `Proyección`.
* **UX móvil sin recortes:** títulos compactos (`Prev`, `En curso`, `Proyección`), `clamp()` en fuentes y separación explícita entre el activo actual y el badge `Radar: 8 pares · 1m`.
