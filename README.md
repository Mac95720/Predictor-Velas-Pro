# Predictor de velas Pro (v2.3.0 — Modo Lúdico Arcade)

## Novedades de la v2.3.0
* **Diseño lúdico y colorido:** paleta vibrante (`#0f172a` → `#1e1b4b` → `#0c4a6e`) con orbes luminosos suaves, tarjetas glassmorphism redondeadas y secciones secundarias plegables para que la vista principal sea mucho más limpia y fácil de leer.
* **Carrusel animado de velas:** al cerrarse cada vela, las tres tarjetas (**Pasada**, **Ahora**, **Próxima**) se deslizan con efecto de cinta/carrusel y la tarjeta **Próxima** hace un rebote divertido.
* **Sonidos arcade diferenciados:**
  * Acierto: acorde alegre ascendente (C5–E5–G5) + vibración corta.
  * Fallo: tono suave descendente.
  * Doji: doble toque neutro.
  * Cambio de vela: efecto *pop/shift*.
* **Cambio de activo limpio:** al cambiar de activo o temporalidad (manual o desde la sugerencia), la app ejecuta `purgePendingTrades()`, dejando sin efecto la predicción que estaba en formación y sacándola de la estadística para recomenzar con un análisis completamente limpio.
