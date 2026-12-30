const APP_VERSION = 'v2.7.0';
const KEY_TD = 'pvp_td_key_v2';
const KEY_PAIR = 'pvp_pair_v2';
const KEY_TF = 'pvp_tf_v2';
const KEY_TRADES = 'pvp_trades_v2';
const KEY_CYCLES = 'pvp_cycles_v2';
const KEY_ALERTS = 'pvp_alerts_v2';
const KEY_THRESHOLD = 'pvp_threshold_v2';

const MAX_REQ_PER_MIN = 8;
const SCAN_INTERVAL_SEC = 60;
const ALLOWED_THRESHOLDS = [55, 60, 65, 70];
let apiRequestTimestamps = [];
const SUGGEST_COOLDOWN_MS = 60000;
let lastSuggestUpdateAt = 0;

const WATCHLIST = [
    'EUR/USD', 'GBP/USD', 'USD/JPY', 'USD/CHF', 'USD/CAD', 'AUD/USD', 'NZD/USD',
    'EUR/JPY', 'GBP/JPY',
    'USD/CLP', 'USD/BRL', 'USD/MXN', 'USD/COP', 'USD/PEN',
    'USD/ARS', 'USD/BOB', 'USD/ZAR', 'USD/TRY', 'USD/BDT', 'USD/VND'
];
const RADAR_PRIORITY_PAIRS = ['EUR/USD', 'GBP/USD', 'USD/JPY', 'USD/CLP', 'USD/MXN', 'USD/BRL', 'USD/ZAR', 'USD/ARS'];
const TIMEFRAMES = ['1min', '5min', '15min', '1h'];

const PAIR_MARKET_META = {
    'EUR/USD': { label: 'FX Global', localBankStart: 0, localBankEnd: 24, alwaysFx: true },
    'GBP/USD': { label: 'FX Global', localBankStart: 0, localBankEnd: 24, alwaysFx: true },
    'USD/JPY': { label: 'FX Global', localBankStart: 0, localBankEnd: 24, alwaysFx: true },
    'USD/CHF': { label: 'FX Global', localBankStart: 0, localBankEnd: 24, alwaysFx: true },
    'USD/CAD': { label: 'FX Global', localBankStart: 0, localBankEnd: 24, alwaysFx: true },
    'AUD/USD': { label: 'FX Global', localBankStart: 0, localBankEnd: 24, alwaysFx: true },
    'NZD/USD': { label: 'FX Global', localBankStart: 0, localBankEnd: 24, alwaysFx: true },
    'EUR/JPY': { label: 'FX Global', localBankStart: 0, localBankEnd: 24, alwaysFx: true },
    'GBP/JPY': { label: 'FX Global', localBankStart: 0, localBankEnd: 24, alwaysFx: true },
    'USD/CLP': { label: 'Chile', localBankStart: 8, localBankEnd: 14, alwaysFx: false },
    'USD/BRL': { label: 'Brasil', localBankStart: 9, localBankEnd: 17, alwaysFx: false },
    'USD/MXN': { label: 'México', localBankStart: 10, localBankEnd: 17, alwaysFx: false },
    'USD/COP': { label: 'Colombia', localBankStart: 10, localBankEnd: 15, alwaysFx: false },
    'USD/PEN': { label: 'Perú', localBankStart: 11, localBankEnd: 15, alwaysFx: false },
    'USD/ARS': { label: 'Argentina', localBankStart: 10, localBankEnd: 15, alwaysFx: false },
    'USD/BOB': { label: 'Bolivia', localBankStart: 9, localBankEnd: 16, alwaysFx: false },
    'USD/ZAR': { label: 'Sudáfrica', localBankStart: 4, localBankEnd: 12, alwaysFx: false },
    'USD/TRY': { label: 'Turquía', localBankStart: 4, localBankEnd: 11, alwaysFx: false },
    'USD/BDT': { label: 'Bangladesh', localBankStart: 22, localBankEnd: 5, alwaysFx: false },
    'USD/VND': { label: 'Vietnam', localBankStart: 21, localBankEnd: 4, alwaysFx: false }
};

let running = false, sessionId = 0, activeCycleStartedAt = null, lastSeenCandleTime = null;
let pollTimer = null, radarTimer = null, clockTimer = null, toastTimer = null;
let deferredInstallPrompt = null, audioCtx = null, suggestedSwitchTarget = null, radarCursor = 0;
let confidenceThreshold = 60, lastScanAt = 0, latestPred = null, latestCandles = null;
let quickSwitchPair = null, top3Snapshot = [];
const radarCache = {};

function tfSeconds(tf) { return ({ '1min': 60, '5min': 300, '15min': 900, '1h': 3600 })[tf] || 300; }
function formatPrice(pair, val) {
    if (!Number.isFinite(val)) return '-.-----';
    if (pair.endsWith('/JPY') || ['USD/CLP','USD/COP','USD/ARS','USD/VND','USD/BDT'].includes(pair)) return val.toFixed(2);
    return val < 20 ? val.toFixed(5) : val.toFixed(3);
}

function loadThreshold() {
    try {
        const raw = parseInt(localStorage.getItem(KEY_THRESHOLD) || '60', 10);
        return ALLOWED_THRESHOLDS.includes(raw) ? raw : 60;
    } catch (e) { return 60; }
}
function saveThreshold(th) {
    try { localStorage.setItem(KEY_THRESHOLD, String(th)); } catch (e) {}
}
function syncThresholdUI() {
    document.querySelectorAll('.th-chip').forEach(btn => {
        btn.classList.toggle('active', Number(btn.dataset.th) === confidenceThreshold);
    });
    const rTitle = document.getElementById('radarFilterTitle');
    if (rTitle) rTitle.textContent = `Mejores oportunidades (filtro ≥ ${confidenceThreshold}%)`;
    const badge = document.getElementById('suggestionBadge');
    if (badge) badge.textContent = `Radar: ${RADAR_PRIORITY_PAIRS.length} pares · 1m`;
}

function getAudioCtx() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
}
function playTone(freq, startOffset, duration, type = 'sine', volume = 0.09) {
    const ctx = getAudioCtx();
    if (!ctx) return;
    const t = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.type = type; osc.frequency.setValueAtTime(freq, t);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(volume, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(t); osc.stop(t + duration + 0.02);
}
function playGameSound(kind) {
    if (!loadAlertsEnabled()) return;
    try {
        if (kind === 'WIN') {
            playTone(523.25, 0.00, 0.10, 'square', 0.065);
            playTone(659.25, 0.09, 0.10, 'square', 0.065);
            playTone(783.99, 0.18, 0.12, 'square', 0.07);
            playTone(1046.50, 0.29, 0.30, 'triangle', 0.13);
            if (navigator.vibrate) navigator.vibrate([45, 30, 60]);
        } else if (kind === 'LOSS') {
            playTone(392.00, 0.00, 0.14, 'sawtooth', 0.065);
            playTone(369.99, 0.14, 0.14, 'sawtooth', 0.065);
            playTone(349.23, 0.28, 0.14, 'sawtooth', 0.065);
            playTone(261.63, 0.42, 0.36, 'sawtooth', 0.07);
            if (navigator.vibrate) navigator.vibrate(140);
        } else if (kind === 'DOJI') {
            playTone(587.33, 0.00, 0.09, 'triangle', 0.08);
            playTone(587.33, 0.11, 0.09, 'triangle', 0.08);
            playTone(659.25, 0.22, 0.14, 'triangle', 0.08);
        } else if (kind === 'SHIFT') {
            playTone(480, 0.00, 0.07, 'sine', 0.055);
            playTone(620, 0.06, 0.09, 'sine', 0.055);
        }
    } catch (e) {}
}
function showGameToast(text, cls = 'info') {
    const el = document.getElementById('gameToast');
    if (!el) return;
    el.textContent = text; el.className = `game-toast ${cls}`; el.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

function pruneApiWindow() {
    const cutoff = Date.now() - 60000;
    apiRequestTimestamps = apiRequestTimestamps.filter(ts => ts > cutoff);
    const pill = document.getElementById('quotaPill');
    if (pill) pill.textContent = `${apiRequestTimestamps.length}/${MAX_REQ_PER_MIN} req/min`;
}
function canCallApi(reserve = 0) { pruneApiWindow(); return (apiRequestTimestamps.length + reserve) < MAX_REQ_PER_MIN; }
function recordApiCall() { apiRequestTimestamps.push(Date.now()); pruneApiWindow(); }

function getChileHourInfo() {
    try {
        const now = new Date();
        const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Santiago', weekday: 'short', hour: '2-digit', hour12: false }).formatToParts(now);
        const wd = parts.find(p => p.type === 'weekday')?.value || 'Mon';
        const hr = parseInt(parts.find(p => p.type === 'hour')?.value || '12', 10);
        return { isWeekend: (wd === 'Sat' || wd === 'Sun'), hr };
    } catch (e) { const now = new Date(); return { isWeekend: now.getDay() === 0 || now.getDay() === 6, hr: now.getHours() }; }
}
function getMarketStatus(pair) {
    const meta = PAIR_MARKET_META[pair] || { label: 'FX', localBankStart: 0, localBankEnd: 24, alwaysFx: true };
    const { isWeekend, hr } = getChileHourInfo();
    if (isWeekend) return { state: 'OTC', cls: 'otc', text: `OTC (Fin de semana • ${meta.label})` };
    if (meta.alwaysFx) return { state: 'ABIERTO', cls: 'open', text: `ABIERTO (FX 24/5)` };
    const inBank = meta.localBankStart < meta.localBankEnd ? (hr >= meta.localBankStart && hr < meta.localBankEnd) : (hr >= meta.localBankStart || hr < meta.localBankEnd);
    return inBank ? { state: 'ABIERTO', cls: 'open', text: `ABIERTO (Banca ${meta.label})` } : { state: 'OTC', cls: 'otc', text: `OTC / Fuera banca ${meta.label}` };
}

function loadKey() { try { return (localStorage.getItem(KEY_TD) || '').trim(); } catch (e) { return ''; } }
function saveKey(k) { try { k ? localStorage.setItem(KEY_TD, k.trim()) : localStorage.removeItem(KEY_TD); } catch (e) {} }
function loadTrades() { try { return JSON.parse(localStorage.getItem(KEY_TRADES) || '[]'); } catch (e) { return []; } }
function saveTrades(list) { try { localStorage.setItem(KEY_TRADES, JSON.stringify(list.slice(0, 200))); } catch (e) {} }
function loadCycles() { try { return JSON.parse(localStorage.getItem(KEY_CYCLES) || '[]'); } catch (e) { return []; } }
function saveCycles(list) { try { localStorage.setItem(KEY_CYCLES, JSON.stringify(list.slice(0, 30))); } catch (e) {} }
function loadAlertsEnabled() { try { return localStorage.getItem(KEY_ALERTS) !== '0'; } catch (e) { return true; } }
function saveAlertsEnabled(v) { try { localStorage.setItem(KEY_ALERTS, v ? '1' : '0'); } catch (e) {} }

function purgePendingTrades() {
    const trades = loadTrades();
    const cleaned = trades.filter(t => t.status !== 'PENDIENTE');
    if (cleaned.length !== trades.length) { saveTrades(cleaned); renderStatsAndPerf(); }
}
function archiveCurrentCycle(reason) {
    if (!activeCycleStartedAt) return;
    purgePendingTrades();
    const pair = document.getElementById('pairSelect').value, tf = document.getElementById('tfSelect').value;
    const cycleTrades = loadTrades().filter(t => t.cycleId === sessionId);
    let wins = 0, losses = 0, doji = 0;
    cycleTrades.forEach(t => { if (t.status === 'ACIERTO') wins++; else if (t.status === 'FALLO') losses++; else if (t.status === 'DOJI') doji++; });
    if (wins + losses + doji > 0) {
        const cycles = loadCycles();
        cycles.unshift({ cycleId: sessionId, pair, tf, wins, losses, doji, startedAt: activeCycleStartedAt, endedAt: new Date().toLocaleTimeString('es-CL', { timeZone: 'America/Santiago', hour12: false }), reason });
        saveCycles(cycles);
    }
    activeCycleStartedAt = null; renderCycles();
}
function renderCycles() {
    const cycles = loadCycles(), countEl = document.getElementById('cyclesCount'), listEl = document.getElementById('cyclesList');
    if (countEl) countEl.textContent = `${cycles.length} ciclos`;
    if (!listEl) return;
    if (!cycles.length) { listEl.innerHTML = '<div class="brand-sub">Sin ciclos archivados aún.</div>'; return; }
    listEl.innerHTML = cycles.slice(0, 15).map(c => {
        const tot = c.wins + c.losses, wr = tot > 0 ? Math.round((c.wins / tot) * 100) : 0;
        return `<div class="hist-item"><span><strong>#${c.cycleId} ${c.pair} (${c.tf})</strong> • ${c.wins}A/${c.losses}F/${c.doji}D (${wr}%)</span><span>${c.endedAt}</span></div>`;
    }).join('');
}
function setConnStatus(ok, text) {
    const ring = document.getElementById('statusRing'), sub = document.getElementById('connStatusText');
    if (ring) ring.className = 'pulse-ring' + (ok === true ? ' ok' : (ok === false ? ' err' : ''));
    if (sub) sub.textContent = text;
}
function renderBanner(id, text, type = '') {
    const el = document.getElementById(id);
    if (!el) return;
    el.className = 'conn-banner' + (type ? ` ${type}` : ''); el.textContent = text;
}
function calcEMA(values, period) {
    if (!values.length) return [];
    const k = 2 / (period + 1), out = [values[0]];
    for (let i = 1; i < values.length; i++) out.push(values[i] * k + out[i - 1] * (1 - k));
    return out;
}
function calcRSI(closes, period = 14) {
    if (closes.length <= period) return 50;
    let g = 0, l = 0;
    for (let i = 1; i <= period; i++) { const d = closes[i] - closes[i - 1]; if (d >= 0) g += d; else l -= d; }
    let ag = g / period, al = l / period;
    for (let i = period + 1; i < closes.length; i++) {
        const d = closes[i] - closes[i - 1];
        ag = (ag * (period - 1) + Math.max(0, d)) / period;
        al = (al * (period - 1) + Math.max(0, -d)) / period;
    }
    return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}
function calcATR(candles, period = 14) {
    if (candles.length < 2) return 0;
    const trs = [];
    for (let i = 1; i < candles.length; i++) {
        const c = candles[i], p = candles[i - 1];
        trs.push(Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close)));
    }
    const slice = trs.slice(-period);
    return slice.reduce((a, b) => a + b, 0) / Math.max(1, slice.length);
}
function classifyCandleColor(c) {
    const range = Math.max(1e-9, c.high - c.low), body = Math.abs(c.close - c.open);
    const noiseFloor = Math.max(1e-9, c.close * 0.000035);
    if (body / range <= 0.06 && body <= noiseFloor * 2.2) return 'DOJI';
    return c.close >= c.open ? 'VERDE' : 'ROJA';
}
function runAutonomousEngine(candles, tf) {
    const n = candles.length, closes = candles.map(c => c.close), last = candles[n - 1], prev = candles[n - 2] || last;
    const ema9 = calcEMA(closes, 9), ema21 = calcEMA(closes, 21), ema50 = calcEMA(closes, 50);
    const rsi = calcRSI(closes, 14), atr = calcATR(candles, 14);
    const emaFast = ema9[n - 1], emaMid = ema21[n - 1], emaSlow = ema50[n - 1];
    const spreadPct = Math.abs(emaFast - emaSlow) / Math.max(1e-9, last.close) * 100;
    const atrPct = (atr / Math.max(1e-9, last.close)) * 100;
    let regime = 'Lateral';
    if (atrPct > 0.16) regime = 'Movido';
    else if (spreadPct > 0.08 && emaFast > emaMid && emaMid > emaSlow) regime = 'Alcista';
    else if (spreadPct > 0.08 && emaFast < emaMid && emaMid < emaSlow) regime = 'Bajista';
    const tail = candles.slice(-12), dojiCount = tail.filter(c => classifyCandleColor(c) === 'DOJI').length, dirtyMarket = dojiCount >= 5;
    let score = 0; const reasons = [];
    if (emaFast > emaMid && emaMid > emaSlow) { score += 24; reasons.push('EMAs subiendo'); }
    else if (emaFast < emaMid && emaMid < emaSlow) { score -= 24; reasons.push('EMAs bajando'); }
    if (rsi <= 30) { score += 18; reasons.push(`RSI bajo (${rsi.toFixed(0)})`); }
    else if (rsi >= 70) { score -= 18; reasons.push(`RSI alto (${rsi.toFixed(0)})`); }
    const win = candles.slice(-Math.min(120, n)), hi = Math.max(...win.map(c => c.high)), lo = Math.min(...win.map(c => c.low));
    const pos = (last.close - lo) / Math.max(1e-9, hi - lo), range = Math.max(1e-9, last.high - last.low);
    const upperWick = last.high - Math.max(last.open, last.close), lowerWick = Math.min(last.open, last.close) - last.low;
    let intent = 'Continuidad';
    if (pos >= 0.90 && upperWick > lowerWick * 1.4) { score -= 22; intent = 'Rebote arriba'; reasons.push('Techo con mecha'); }
    else if (pos <= 0.10 && lowerWick > upperWick * 1.4) { score += 22; intent = 'Rebote abajo'; reasons.push('Piso con mecha'); }
    else {
        const lc = classifyCandleColor(last), pc = classifyCandleColor(prev);
        if (lc === 'VERDE' && pc === 'VERDE') { score += 14; intent = 'Impulso verde'; }
        else if (lc === 'ROJA' && pc === 'ROJA') { score -= 14; intent = 'Impulso rojo'; }
        else if (lowerWick > range * 0.42) { score += 12; intent = 'Compra fuerte'; }
        else if (upperWick > range * 0.42) { score -= 12; intent = 'Venta fuerte'; }
    }
    const tfFactor = ({ '1min': 0.92, '5min': 1.0, '15min': 1.06, '1h': 1.1 })[tf] || 1.0;
    const rawConf = Math.min(96, Math.max(35, Math.round((48 + Math.abs(score) * 0.72) * tfFactor)));
    let nextColor = 'ESPERAR';
    if (dirtyMarket) { nextColor = 'ESPERAR'; intent = 'Muchos Dojis'; }
    else if (score >= 16) nextColor = 'VERDE';
    else if (score <= -16) nextColor = 'ROJA';
    const quality = dirtyMarket ? 'Riesgo' : (rawConf >= 72 ? 'Alta' : 'Media');
    return { nextColor, intent, confidence: rawConf, score, regime, quality, attractiveScore: (dirtyMarket ? 0 : rawConf) + (regime === 'Alcista' || regime === 'Bajista' ? 14 : 0), reason: reasons.slice(0, 3).join(' • ') || 'Ritmo parejo' };
}
async function fetchCandles(symbol, interval, outputsize, apiKey) {
    recordApiCall();
    const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&outputsize=${encodeURIComponent(outputsize)}&apikey=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url); const text = await res.text(); let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error('Respuesta no JSON'); }
    if (!res.ok || data.status === 'error' || data.code) throw new Error(data.message || `HTTP ${res.status}`);
    if (!Array.isArray(data.values) || data.values.length < 15) throw new Error('Velas insuficientes');
    return [...data.values].reverse().map(v => ({ time: v.datetime, open: Number(v.open), high: Number(v.high), low: Number(v.low), close: Number(v.close) })).filter(c => Number.isFinite(c.close) && c.close > 0);
}
function drawChart(candles, pair, tf) {
    const canvas = document.getElementById('candlesCanvas'), meta = document.getElementById('chartMeta');
    if (!canvas) return;
    const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h); ctx.fillStyle = 'rgba(15, 23, 42, 0.9)'; ctx.fillRect(0, 0, w, h);
    if (!Array.isArray(candles) || candles.length < 3) {
        ctx.fillStyle = '#cbd5e1'; ctx.font = '13px sans-serif'; ctx.fillText('Conecta Twelve Data y pulsa Comenzar', 16, h / 2);
        if (meta) meta.textContent = 'Sin datos'; return;
    }
    const view = candles.slice(-36);
    let minP = Infinity, maxP = -Infinity;
    view.forEach(c => { if (c.low < minP) minP = c.low; if (c.high > maxP) maxP = c.high; });
    const span = Math.max(1e-9, maxP - minP), padY = 16, plotH = h - padY * 2;
    const toY = p => padY + (1 - (p - minP) / span) * plotH;
    const step = (w - 24) / view.length, bodyW = Math.max(4, step * 0.64);
    view.forEach((c, i) => {
        const x = 12 + i * step + step / 2, col = classifyCandleColor(c);
        const color = col === 'VERDE' ? '#4ade80' : (col === 'ROJA' ? '#fb7185' : '#fbbf24');
        ctx.strokeStyle = color; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(x, toY(c.high)); ctx.lineTo(x, toY(c.low)); ctx.stroke();
        const top = Math.min(toY(c.open), toY(c.close)), height = Math.max(3, Math.abs(toY(c.close) - toY(c.open)));
        ctx.fillStyle = color; ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(x - bodyW / 2, top, bodyW, height, 3); else ctx.rect(x - bodyW / 2, top, bodyW, height);
        ctx.fill();
    });
    if (meta) meta.textContent = `${pair} • ${tf} • ${formatPrice(pair, view[view.length - 1].close)}`;
}
function applyMiniCandleVisual(bodyId, wickId, candle) {
    const bodyEl = document.getElementById(bodyId), wickEl = document.getElementById(wickId);
    if (!bodyEl || !wickEl || !candle) return;
    const range = Math.max(1e-9, candle.high - candle.low), stageH = 40, padTop = 6;
    const bodyTopPrice = Math.max(candle.open, candle.close), bodyBotPrice = Math.min(candle.open, candle.close);
    wickEl.style.top = `${padTop}px`; wickEl.style.height = `${stageH}px`;
    const bodyTopPx = padTop + ((candle.high - bodyTopPrice) / range) * stageH;
    const bodyH = Math.max(5, Math.min(stageH, ((bodyTopPrice - bodyBotPrice) / range) * stageH));
    bodyEl.style.top = `${Math.min(padTop + stageH - bodyH, Math.max(padTop, bodyTopPx)).toFixed(1)}px`;
    bodyEl.style.height = `${bodyH.toFixed(1)}px`;
}
function updatePulseCandle(prev, cur, pred) {
    const card = document.getElementById('pulseCenterCard');
    const bodyEl = document.getElementById('pulseBody');
    const wickEl = document.getElementById('pulseWick');
    const ghostEl = document.getElementById('ghostCloseLine');
    const badgeEl = document.getElementById('pulseBadge');
    const needleEl = document.getElementById('magnetNeedle');
    if (!card || !bodyEl || !wickEl || !cur) return;

    const delta = cur.close - cur.open;
    const isBull = delta >= 0;
    card.className = 'pulse-center-card ' + (isBull ? 'bull' : 'bear');
    if (badgeEl) badgeEl.textContent = isBull ? 'ALZA' : 'BAJA';

    const range = Math.max(1e-9, cur.high - cur.low);
    const boxH = 54, padTop = 10;
    const topP = Math.max(cur.open, cur.close), botP = Math.min(cur.open, cur.close);
    const bodyTop = padTop + ((cur.high - topP) / range) * boxH;
    const bodyH = Math.max(8, Math.min(boxH, ((topP - botP) / range) * boxH));
    wickEl.style.top = `${padTop}px`;
    wickEl.style.height = `${boxH}px`;
    bodyEl.style.top = `${Math.min(padTop + boxH - bodyH, Math.max(padTop, bodyTop)).toFixed(1)}px`;
    bodyEl.style.height = `${bodyH.toFixed(1)}px`;

    if (ghostEl && prev) {
        const ghostPos = ((cur.high - prev.close) / range) * boxH + padTop;
        ghostEl.style.top = `${Math.min(66, Math.max(6, ghostPos)).toFixed(1)}px`;
    }

    const strength = Math.min(1, Math.abs(delta) / Math.max(1e-9, cur.close * 0.0015));
    const beatSec = (1.9 - strength * 1.25).toFixed(2);
    card.style.setProperty('--beat-dur', `${beatSec}s`);

    if (needleEl) {
        const rawScore = pred ? pred.score : 0;
        const pct = Math.max(8, Math.min(92, 50 + rawScore * 0.9));
        needleEl.style.left = `${pct.toFixed(1)}%`;
    }
}
function renderTop3Drawer() {
    const drawer = document.getElementById('top3Drawer');
    if (!drawer) return;
    if (!top3Snapshot.length) { drawer.innerHTML = ''; return; }
    drawer.innerHTML = top3Snapshot.map((r, i) => {
        const fb = r.conf < confidenceThreshold ? ' <span class="fallback-tag">Fallback</span>' : '';
        return `<div class="top3-row"><span><strong>#${i + 1} ${r.pair}</strong> • ${r.color} ${r.conf}%${fb}</span><button type="button" class="btn-mini" onclick="switchToPair('${r.pair}')">Ir</button></div>`;
    }).join('');
}
function updateOpportunityGate(pred, pair) {
    const banner = document.getElementById('opportunityGateBanner');
    const mainEl = document.getElementById('opportunityGateText');
    const subEl = document.getElementById('opportunityGateSub');
    const btnQuick = document.getElementById('btnQuickSwitch');
    const btnTop3 = document.getElementById('btnToggleTop3');
    const qualified = pred && pred.confidence >= confidenceThreshold && (pred.nextColor === 'VERDE' || pred.nextColor === 'ROJA');

    const candidates = Object.values(radarCache)
        .filter(r => r.score >= 0 && r.pair !== pair)
        .sort((a, b) => b.score - a.score);
    top3Snapshot = candidates.slice(0, 3);
    const bestAlt = candidates[0] || null;
    quickSwitchPair = bestAlt ? bestAlt.pair : null;

    if (btnTop3) btnTop3.hidden = top3Snapshot.length === 0;
    renderTop3Drawer();

    if (!banner || !mainEl || !subEl) return qualified;
    if (qualified) {
        banner.className = 'gate-banner go';
        mainEl.textContent = `✅ Oportunidad en ${pair}: ${pred.nextColor} (${pred.confidence}%)`;
        subEl.textContent = `Cumple ≥ ${confidenceThreshold}% • ${pred.intent}`;
        if (btnQuick) btnQuick.hidden = true;
    } else {
        banner.className = 'gate-banner wait';
        mainEl.textContent = `⏸️ Sin señal ≥ ${confidenceThreshold}% en ${pair}`;
        if (bestAlt) {
            const fbNote = bestAlt.conf < confidenceThreshold ? ' (Fallback)' : '';
            subEl.textContent = `Mejor alternativa: ${bestAlt.pair} (${bestAlt.color} ${bestAlt.conf}%${fbNote})`;
            if (btnQuick) {
                btnQuick.hidden = false;
                btnQuick.textContent = `Cambiar a ${bestAlt.pair}`;
            }
        } else {
            subEl.textContent = `Esperando lecturas del radar para sugerir cambio.`;
            if (btnQuick) btnQuick.hidden = true;
        }
    }
    return qualified;
}
function updateTripleCards(candles, pred, pair) {
    latestCandles = candles; latestPred = pred;
    const prev = candles[candles.length - 2] || candles[candles.length - 1], cur = candles[candles.length - 1];
    const prevCol = classifyCandleColor(prev);
    const qualified = updateOpportunityGate(pred, pair);
    const nextCol = qualified ? pred.nextColor : 'ESPERAR';
    document.getElementById('cardPrev').className = 'side-pill prev ' + prevCol.toLowerCase();
    const nextCard = document.getElementById('cardNext');
    nextCard.className = 'side-pill next ' + (qualified ? (nextCol === 'VERDE' ? 'bull' : 'bear') : 'doji gated');
    applyMiniCandleVisual('prevBody', 'prevWick', prev);
    document.getElementById('prevColor').textContent = prevCol;
    document.getElementById('prevOHLC').textContent = `C:${formatPrice(pair, prev.close)}`;
    updatePulseCandle(prev, cur, pred);
    const delta = cur.close - cur.open;
    document.getElementById('curDelta').textContent = `Δ: ${delta >= 0 ? '+' : ''}${formatPrice(pair, delta)}`;
    document.getElementById('nextColor').textContent = nextCol;
    document.getElementById('nextIntent').textContent = qualified ? `${pred.confidence}% • ${pred.intent}` : `${pred.confidence}% (<${confidenceThreshold}%)`;
    document.getElementById('regimeBadge').textContent = `Clima: ${pred.regime}`;
    document.getElementById('qualityBadge').textContent = qualified ? `Calidad: ${pred.quality}` : `Calidad: <${confidenceThreshold}%`;
    document.getElementById('engineReason').textContent = qualified ? `💡 ${pred.reason}` : `⏸️ Sin señal ≥${confidenceThreshold}% (${pred.reason}).`;
    document.getElementById('livePrice').textContent = formatPrice(pair, cur.close);
    document.getElementById('liveClosedInfo').textContent = `Cierre previo: ${formatPrice(pair, prev.close)}`;
}
function evaluateTradesFromCandles(pair, tf, candles) {
    if (!Array.isArray(candles) || candles.length < 2) return;
    const byTime = new Map(); candles.forEach((c, idx) => byTime.set(c.time, { candle: c, idx }));
    let trades = loadTrades(), changed = false, lastOutcome = null;
    trades = trades.map(t => {
        if (t.status !== 'PENDIENTE' || t.pair !== pair || t.tf !== tf) return t;
        const refEntry = byTime.get(t.refTime); if (!refEntry) return t;
        const targetIdx = refEntry.idx + 1; if (targetIdx >= candles.length - 1) return t;
        const closedTarget = candles[targetIdx], entry = Number(t.refClose || refEntry.candle.close || 0), close = Number(closedTarget.close || 0);
        if (!entry || !close) return t;
        const delta = close - entry, diffPct = Math.abs(delta / entry) * 100;
        const dojiCut = ({ '1min': 0.0025, '5min': 0.0045, '15min': 0.007, '1h': 0.012 })[tf] || 0.0045;
        let status = 'FALLO';
        if (diffPct < dojiCut) status = 'DOJI';
        else if ((t.predictedColor === 'VERDE' && close > entry) || (t.predictedColor === 'ROJA' && close < entry)) status = 'ACIERTO';
        changed = true; lastOutcome = status;
        return { ...t, status, targetTime: closedTarget.time, evalClose: close, delta };
    });
    if (changed) {
        saveTrades(trades); renderStatsAndPerf();
        if (lastOutcome === 'ACIERTO') { playGameSound('WIN'); showGameToast('🎉 ¡Acierto! Excelente lectura', 'win'); }
        else if (lastOutcome === 'FALLO') { playGameSound('LOSS'); showGameToast('😅 Falló esta vela, ¡vamos a la siguiente!', 'loss'); }
        else if (lastOutcome === 'DOJI') { playGameSound('DOJI'); showGameToast('🤝 Empate / Doji en esta vela', 'doji'); }
    }
}
function renderStatsAndPerf() {
    const trades = loadTrades(); let wins = 0, losses = 0, doji = 0; const byPair = {};
    trades.forEach(t => {
        if (!byPair[t.pair]) byPair[t.pair] = { w: 0, l: 0, d: 0 };
        if (t.status === 'ACIERTO') { wins++; byPair[t.pair].w++; }
        else if (t.status === 'FALLO') { losses++; byPair[t.pair].l++; }
        else if (t.status === 'DOJI') { doji++; byPair[t.pair].d++; }
    });
    const total = wins + losses, wr = total > 0 ? Math.round((wins / total) * 100) : 0;
    document.getElementById('statWins').textContent = String(wins);
    document.getElementById('statLosses').textContent = String(losses);
    document.getElementById('statDoji').textContent = String(doji);
    document.getElementById('statWinrate').textContent = `${wr}%`;
    const perfEntries = Object.entries(byPair).filter(([, s]) => (s.w + s.l + s.d) > 0).map(([p, s]) => ({ p, ...s, wr: (s.w + s.l) > 0 ? Math.round((s.w / (s.w + s.l)) * 100) : 0 })).sort((a, b) => b.wr - a.wr || b.w - a.w);
    const bestTag = document.getElementById('bestAssetTag'), perfList = document.getElementById('perfList');
    if (!perfEntries.length) { bestTag.textContent = 'Mejor: --'; perfList.innerHTML = '<div class="brand-sub">Sin cierres evaluados aún.</div>'; }
    else { bestTag.textContent = `Mejor: ${perfEntries[0].p} (${perfEntries[0].wr}%)`; perfList.innerHTML = perfEntries.map(e => `<div class="perf-item"><span><strong>${e.p}</strong></span><span>${e.w}A / ${e.l}F / ${e.d}D • <strong>${e.wr}%</strong></span></div>`).join(''); }
    const histList = document.getElementById('histList'); document.getElementById('histCount').textContent = `${trades.length}`;
    if (!trades.length) histList.innerHTML = '<div class="brand-sub">Sin evaluaciones registradas.</div>';
    else histList.innerHTML = trades.slice(0, 20).map(t => `<div class="hist-item"><span><strong>${t.predictedColor}</strong> [${t.status}] • ${t.pair} (${t.tf})</span><span>${t.targetTime || t.refTime || '--'}</span></div>`).join('');
}
function switchToPair(pair) {
    if (!pair || !WATCHLIST.includes(pair)) return;
    hideSuggestedSwitch();
    const tf = document.getElementById('tfSelect').value;
    stopAnalysisSession(`Cambiado a ${pair} (${tf}). Análisis anterior descartado.`);
    document.getElementById('pairSelect').value = pair;
    localStorage.setItem(KEY_PAIR, pair);
    const st = getMarketStatus(pair);
    document.getElementById('livePairName').textContent = pair;
    document.getElementById('marketStatusPill').className = `market-pill ${st.cls}`; document.getElementById('marketStatusPill').textContent = st.text;
    showGameToast(`🔄 Cambiado a ${pair}`, 'info');
    startClock(); startAnalysisSession();
}
function hideSuggestedSwitch() { suggestedSwitchTarget = null; const b = document.getElementById('suggestSwitchBanner'); if (b) b.hidden = true; }
function applySuggestedSwitch() {
    if (!suggestedSwitchTarget) return;
    const { pair } = suggestedSwitchTarget;
    switchToPair(pair);
}
function maybeShowSuggestedSwitch(candidate, currentPair, currentScore) {
    if (!candidate || candidate.pair === currentPair) return;
    const now = Date.now(); if (now - lastSuggestUpdateAt < SUGGEST_COOLDOWN_MS) return;
    lastSuggestUpdateAt = now; suggestedSwitchTarget = { pair: candidate.pair, tf: candidate.tf };
    const b = document.getElementById('suggestSwitchBanner'), body = document.getElementById('suggestBody');
    if (body) body.textContent = `⚡ ${candidate.pair} (${candidate.tf}) • ${candidate.color} ${candidate.conf}% (+${Math.round(candidate.score - currentScore)} pts)`;
    if (b) b.hidden = false;
}
async function scanWatchlistStep() {
    const key = loadKey(), radarEl = document.getElementById('radarList'), tf = document.getElementById('tfSelect').value, curPair = document.getElementById('pairSelect').value;
    const radarPool = RADAR_PRIORITY_PAIRS.includes(curPair) ? RADAR_PRIORITY_PAIRS : [curPair, ...RADAR_PRIORITY_PAIRS.slice(0, 7)];
    if (!key) { radarEl.innerHTML = radarPool.map(p => { const st = getMarketStatus(p); return `<div class="radar-item"><span><strong>${p}</strong></span><span class="tag-${st.cls}">${st.text}</span></div>`; }).join(''); return; }
    if (!canCallApi(running ? 2 : 0)) return;
    const pair = radarPool[radarCursor % radarPool.length]; radarCursor += 1; const st = getMarketStatus(pair);
    lastScanAt = Date.now();
    try {
        const candles = await fetchCandles(pair, tf, 60, key), pred = runAutonomousEngine(candles, tf);
        radarCache[pair] = { pair, tf, state: st.state, cls: st.cls, text: st.text, color: pred.nextColor, conf: pred.confidence, score: pred.attractiveScore + (st.state === 'ABIERTO' ? 18 : 0) };
    } catch (e) { radarCache[pair] = { pair, tf, state: st.state, cls: st.cls, text: st.text, color: '--', conf: 0, score: -1 }; }
    const results = radarPool.map(p => radarCache[p] || { pair: p, tf, state: getMarketStatus(p).state, cls: getMarketStatus(p).cls, text: getMarketStatus(p).text, color: '...', conf: 0, score: -2 }).sort((a, b) => b.score - a.score);
    const top = results[0], curEntry = radarCache[curPair];
    if (top && top.score >= 0) {
        if (running && curEntry && curEntry.score >= 0 && top.pair !== curPair && top.score >= curEntry.score + 12) maybeShowSuggestedSwitch(top, curPair, curEntry.score);
    }
    if (latestPred) updateOpportunityGate(latestPred, curPair);
    radarEl.innerHTML = results.map((r, idx) => {
        const isQual = r.score >= 0 && r.conf >= confidenceThreshold && (r.color === 'VERDE' || r.color === 'ROJA');
        const cls = idx === 0 && isQual ? ' best' : (!isQual && r.score >= 0 ? ' low' : '');
        const label = r.conf ? (isQual ? `${r.color} ${r.conf}%` : `Fallback (${r.conf}%)`) : '--';
        return `<div class="radar-item${cls}"><span><strong>${idx + 1}. ${r.pair}</strong> <span class="tag-${r.cls}">[${r.state}]</span></span><span>${label}</span></div>`;
    }).join('');
}
function clearSessionTimers() { if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; } }
async function runCycleForSession(mySessionId) {
    if (!running || mySessionId !== sessionId) return;
    const key = loadKey(), pair = document.getElementById('pairSelect').value, tf = document.getElementById('tfSelect').value;
    const mkt = getMarketStatus(pair), pill = document.getElementById('marketStatusPill');
    pill.className = `market-pill ${mkt.cls}`; pill.textContent = mkt.text; document.getElementById('livePairName').textContent = pair;
    if (!key) { setConnStatus(false, 'Falta API Key'); return; }
    if (!canCallApi(0)) { pollTimer = setTimeout(() => runCycleForSession(mySessionId), 8000); return; }
    try {
        const candles = await fetchCandles(pair, tf, 120, key);
        if (!running || mySessionId !== sessionId) return;
        const latestCandle = candles[candles.length - 1], isNewCandle = lastSeenCandleTime && latestCandle.time !== lastSeenCandleTime;
        lastSeenCandleTime = latestCandle.time;
        evaluateTradesFromCandles(pair, tf, candles);
        const pred = runAutonomousEngine(candles, tf);
        drawChart(candles, pair, tf); updateTripleCards(candles, pred, pair);
        setConnStatus(true, `Jugando • ${pair}`);
        if (isNewCandle) playGameSound('SHIFT');
        if (pred.confidence >= confidenceThreshold && (pred.nextColor === 'VERDE' || pred.nextColor === 'ROJA')) {
            const trades = loadTrades();
            if (!trades.some(t => t.pair === pair && t.tf === tf && t.refTime === latestCandle.time)) {
                trades.unshift({ cycleId: mySessionId, pair, tf, predictedColor: pred.nextColor, confidence: pred.confidence, refClose: latestCandle.close, refTime: latestCandle.time, targetTime: null, status: 'PENDIENTE' });
                saveTrades(trades); renderStatsAndPerf();
            }
        }
        const sec = tfSeconds(tf), remMs = (sec - (Math.floor(Date.now() / 1000) % sec)) * 1000;
        pollTimer = setTimeout(() => runCycleForSession(mySessionId), Math.min(28000, Math.max(10000, remMs)));
    } catch (err) {
        setConnStatus(false, 'Error API'); document.getElementById('sessionNote').textContent = `Error: ${err.message}`;
        pollTimer = setTimeout(() => runCycleForSession(mySessionId), 15000);
    }
}
function startAnalysisSession() {
    clearSessionTimers(); sessionId += 1; lastSeenCandleTime = null;
    activeCycleStartedAt = new Date().toLocaleTimeString('es-CL', { timeZone: 'America/Santiago', hour12: false });
    running = true; getAudioCtx();
    document.getElementById('btnStartAnalysis').disabled = true; document.getElementById('btnStopAnalysis').disabled = false;
    document.getElementById('sessionNote').textContent = `¡Analizando ${document.getElementById('pairSelect').value} (${document.getElementById('tfSelect').value})!`;
    runCycleForSession(sessionId);
}
function stopAnalysisSession(reason = 'Análisis en pausa.') {
    purgePendingTrades();
    if (running) archiveCurrentCycle(reason);
    running = false; lastSeenCandleTime = null; sessionId += 1; clearSessionTimers();
    document.getElementById('btnStartAnalysis').disabled = false; document.getElementById('btnStopAnalysis').disabled = true;
    document.getElementById('sessionNote').textContent = reason;
}
function startClock() {
    if (clockTimer) clearInterval(clockTimer);
    const tick = () => {
        const tf = document.getElementById('tfSelect').value, sec = tfSeconds(tf), elapsed = Math.floor(Date.now() / 1000) % sec, rem = sec - elapsed;
        document.getElementById('candleTimer').textContent = `${String(Math.floor(rem / 60)).padStart(2, '0')}:${String(rem % 60).padStart(2, '0')}`;
        const pBar = document.getElementById('curProgressBar'); if (pBar) pBar.style.width = `${Math.min(100, Math.round((elapsed / sec) * 100))}%`;

        const scanMeta = document.getElementById('gateScanMeta');
        if (scanMeta) {
            const sinceSec = lastScanAt ? Math.floor((Date.now() - lastScanAt) / 1000) : SCAN_INTERVAL_SEC;
            const scanRem = Math.max(0, SCAN_INTERVAL_SEC - (sinceSec % SCAN_INTERVAL_SEC));
            const mm = String(Math.floor(scanRem / 60)).padStart(2, '0');
            const ss = String(scanRem % 60).padStart(2, '0');
            scanMeta.textContent = `Scan en ${mm}:${ss} • Radar: ${RADAR_PRIORITY_PAIRS.length} pares`;
        }
        pruneApiWindow();
    };
    tick(); clockTimer = setInterval(tick, 1000);
}
function initPwa() {
    const ver = document.getElementById('versionStatusText'); if (ver) ver.textContent = `Versión instalada: ${APP_VERSION}`;
    window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstallPrompt = e; });
    document.getElementById('btnInstallApp').addEventListener('click', async () => {
        if (deferredInstallPrompt) { deferredInstallPrompt.prompt(); await deferredInstallPrompt.userChoice.catch(() => {}); deferredInstallPrompt = null; }
        else { const tip = document.getElementById('installTip'); tip.hidden = !tip.hidden; }
    });
    document.getElementById('btnCheckUpdate').addEventListener('click', async () => {
        if ('serviceWorker' in navigator) { const reg = await navigator.serviceWorker.getRegistration(); if (reg) await reg.update(); }
        ver.textContent = `Al día (${APP_VERSION})`;
    });
    document.getElementById('btnPurgeCache').addEventListener('click', async () => {
        if ('caches' in window) { const keys = await caches.keys(); await Promise.all(keys.map(k => caches.delete(k))); }
        if ('serviceWorker' in navigator) { const regs = await navigator.serviceWorker.getRegistrations(); await Promise.all(regs.map(r => r.unregister())); }
        window.location.reload();
    });
}
window.addEventListener('DOMContentLoaded', () => {
    confidenceThreshold = loadThreshold();
    syncThresholdUI();

    try {
        const p = localStorage.getItem(KEY_PAIR), t = localStorage.getItem(KEY_TF);
        if (p && WATCHLIST.includes(p)) document.getElementById('pairSelect').value = p;
        if (t && TIMEFRAMES.includes(t)) document.getElementById('tfSelect').value = t;
    } catch (e) {}
    const savedKey = loadKey(); if (savedKey) { document.getElementById('apiKeyInput').value = savedKey; setConnStatus(true, 'Clave lista'); }
    const alertsOn = loadAlertsEnabled(), alertBtn = document.getElementById('btnAlertToggle');
    alertBtn.classList.toggle('on', alertsOn); alertBtn.textContent = alertsOn ? '🔊 Sonido: ON' : '🔇 Sonido: OFF';

    startClock(); renderStatsAndPerf(); renderCycles(); scanWatchlistStep(); initPwa();
    const pair = document.getElementById('pairSelect').value, mkt = getMarketStatus(pair);
    document.getElementById('livePairName').textContent = pair;
    document.getElementById('marketStatusPill').className = `market-pill ${mkt.cls}`; document.getElementById('marketStatusPill').textContent = mkt.text;

    document.querySelectorAll('.th-chip').forEach(btn => {
        btn.addEventListener('click', () => {
            const val = Number(btn.dataset.th);
            if (!ALLOWED_THRESHOLDS.includes(val)) return;
            confidenceThreshold = val;
            saveThreshold(val);
            syncThresholdUI();
            if (latestCandles && latestPred) updateTripleCards(latestCandles, latestPred, document.getElementById('pairSelect').value);
            scanWatchlistStep();
        });
    });

    document.getElementById('btnQuickSwitch')?.addEventListener('click', () => {
        if (quickSwitchPair) switchToPair(quickSwitchPair);
    });
    document.getElementById('btnToggleTop3')?.addEventListener('click', () => {
        const drawer = document.getElementById('top3Drawer');
        if (drawer) drawer.hidden = !drawer.hidden;
    });

    document.getElementById('btnStartAnalysis').addEventListener('click', startAnalysisSession);
    document.getElementById('btnStopAnalysis').addEventListener('click', () => { hideSuggestedSwitch(); stopAnalysisSession(); });
    document.getElementById('btnConfirmSwitch')?.addEventListener('click', applySuggestedSwitch);
    document.getElementById('btnCancelSwitch')?.addEventListener('click', hideSuggestedSwitch);
    document.getElementById('btnAlertToggle').addEventListener('click', () => {
        const next = !loadAlertsEnabled(); saveAlertsEnabled(next);
        alertBtn.classList.toggle('on', next); alertBtn.textContent = next ? '🔊 Sonido: ON' : '🔇 Sonido: OFF';
        if (next) playGameSound('WIN');
    });
    document.getElementById('pairSelect').addEventListener('change', (e) => {
        stopAnalysisSession(`Listo para ${e.target.value}. Se descartó la vela pendiente anterior.`);
        localStorage.setItem(KEY_PAIR, e.target.value);
        const st = getMarketStatus(e.target.value);
        document.getElementById('livePairName').textContent = e.target.value;
        document.getElementById('marketStatusPill').className = `market-pill ${st.cls}`; document.getElementById('marketStatusPill').textContent = st.text;
        showGameToast(`🔄 Cambiado a ${e.target.value} (reinicio limpio)`, 'info'); scanWatchlistStep();
    });
    document.getElementById('tfSelect').addEventListener('change', (e) => {
        stopAnalysisSession(`Tiempo cambiado a ${e.target.value}. Se descartó la vela pendiente anterior.`);
        localStorage.setItem(KEY_TF, e.target.value); startClock();
    });
    document.getElementById('btnConnect').addEventListener('click', async () => {
        const k = (document.getElementById('apiKeyInput').value || '').trim();
        if (!k) { renderBanner('connBanner', 'Ingresa una API Key válida.', 'err'); return; }
        saveKey(k); renderBanner('connBanner', 'Conectando...', '');
        try {
            const pairNow = document.getElementById('pairSelect').value, tfNow = document.getElementById('tfSelect').value;
            const c = await fetchCandles(pairNow, tfNow, 60, k); drawChart(c, pairNow, tfNow);
            setConnStatus(true, `Conectado • ${pairNow}`);
            renderBanner('connBanner', `✅ Conectado (${pairNow} @ ${formatPrice(pairNow, c[c.length - 1].close)})`, 'ok');
            scanWatchlistStep();
        } catch (err) { setConnStatus(false, 'Error API'); renderBanner('connBanner', `❌ ${err.message}`, 'err'); }
    });
    document.getElementById('btnClearKey').addEventListener('click', () => { saveKey(''); document.getElementById('apiKeyInput').value = ''; setConnStatus(null, 'Sin conectar'); renderBanner('connBanner', 'Clave eliminada.', ''); });

    let testIdx = 0;
    const testKinds = ['WIN', 'DOJI', 'LOSS'];
    document.getElementById('btnTestArcade')?.addEventListener('click', () => {
        const k = testKinds[testIdx % testKinds.length];
        testIdx += 1;
        playGameSound(k);
        if (k === 'WIN') showGameToast('🕹️ Test Arcade: ¡You win!', 'win');
        else if (k === 'DOJI') showGameToast('🕹️ Test Arcade: Empate / Push', 'doji');
        else showGameToast('🕹️ Test Arcade: Game Over', 'loss');
    });

    document.getElementById('btnScanNow').addEventListener('click', scanWatchlistStep);
    document.getElementById('btnClearHistory').addEventListener('click', () => { saveTrades([]); renderStatsAndPerf(); });

    if (radarTimer) clearInterval(radarTimer);
    radarTimer = setInterval(scanWatchlistStep, SCAN_INTERVAL_SEC * 1000);
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
});
