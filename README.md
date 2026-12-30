# Predictor de velas Pro (v2.2.0 — Android PWA)

## Novedades de la v2.2.0
* **Sugerencia manual y compacta (cada 1 minuto, sin cuenta regresiva):** se reemplazó el banner invasivo por una barra delgada (`suggest-pill-bar`) que **no tapa** el panel ni cambia sola; solo aparece una vez por minuto con botones **Cambiar** / **✕**.
* **Velas visuales en tiempo real (arriba del botón Comenzar):** las tarjetas **Anterior (t-1)**, **En formación (t)** y **Siguiente (t+1)** ahora muestran mini-velas con mecha y cuerpo proporcionales, más una barra de progreso en vivo para la vela actual.
* **Estadísticas reales corregidas (justo debajo de Comenzar):** `evaluateTradesFromCandles()` ahora busca el índice exacto de `refTime` dentro del histórico recibido y evalúa automáticamente la siguiente vela cerrada (`refIdx + 1`) contra `refClose`, registrando **Acierto**, **Fallo** y **Doji** de forma confiable.
* **Mantiene v2.1.1:** radar rotativo respetando cuota de Twelve Data (`≤ 8 req/min`), archivo de ciclos aislados, horario Chile/OTC y el nuevo `icon.svg`.
