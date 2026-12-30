const APP_VERSION = 'v2.2.0';
const KEY_TD = 'pvp_td_key_v2';
const KEY_PAIR = 'pvp_pair_v2';
const KEY_TF = 'pvp_tf_v2';
const KEY_TRADES = 'pvp_trades_v2';
const KEY_CYCLES = 'pvp_cycles_v2';
const KEY_ALERTS = 'pvp_alerts_v2';

// Límite seguro para plan gratuito de Twelve Data (8 req/min)
const MAX_REQ_PER_MIN = 8;
let apiRequestTimestamps = [];

// Sugerencia manual: actualizar como máximo cada 60 segundos (1 min)
const SUGGEST_COOLDOWN_MS = 60000;
let lastSuggestUpdateAt = 0;

const WATCHLIST = [
    'USD/ARS', 'USD/ZAR', 'USD/BOB', 'USD/MXN',
    'USD/TRY', 'USD/BDT', 'USD/VND', 'EUR/USD'
];

const TIMEFRAMES = ['1min', '5min', '15min', '1h'];

const PAIR_MARKET_META = {
    'EUR/USD': { label: 'FX Global', localBankStart: 0, localBankEnd: 24, alwaysFx: true },
    'USD/MXN': { label: 'México', localBankStart: 10, localBankEnd: 17, alwaysFx: false },
    'USD/ZAR': { label: 'Sudáfrica', localBankStart: 4, localBankEnd: 12, alwaysFx: false },
    'USD/TRY': { label: 'Turquía', localBankStart: 4, localBankEnd: 11, alwaysFx: false },
    'USD/ARS': { label: 'Argentina', localBankStart: 10, localBankEnd: 15, alwaysFx: false },
    'USD/BOB': { label: 'Bolivia', localBankStart: 9, localBankEnd: 16, alwaysFx: false },
    'USD/BDT': { label: 'Bangladesh', localBankStart: 22, localBankEnd: 5, alwaysFx: false },
    'USD/VND': { label: 'Vietnam', localBankStart: 21, localBankEnd: 4, alwaysFx: false }
};

let running = false;
let sessionId = 0;
let activeCycleStartedAt = null;
let pollTimer = null;
let radarTimer = null;
let clockTimer = null;
let confirmTimer = null;
let nextConfirmTimer = null;
let deferredInstallPrompt = null;
let audioCtx = null;
let suggestedSwitchTarget = null;
let radarCursor = 0;
const radarCache = {};

function tfSeconds(tf) {
    return ({ '1min': 60, '5min': 300, '15min': 900, '1h': 3600 })[tf] || 300;
}

function pruneApiWindow() {
    const cutoff = Date.now() - 60000;
    apiRequestTimestamps = apiRequestTimestamps.filter(ts => ts > cutoff);
    const pill = document.getElementById('quotaPill');
    if (pill) pill.textContent = `${apiRequestTimestamps.length}/${MAX_REQ_PER_MIN} req/min`;
}

function canCallApi(reserve = 0) {
    pruneApiWindow();
    return (apiRequestTimestamps.length + reserve) < MAX_REQ_PER_MIN;
}

function recordApiCall() {
    apiRequestTimestamps.push(Date.now());
    pruneApiWindow();
}

function getChileHourInfo() {
    try {
        const now = new Date();
        const parts = new Intl.DateTimeFormat('en-US', {
            timeZone: 'America/Santiago',
            weekday: 'short',
            hour: '2-digit',
            hour12: false
        }).formatToParts(now);
        const wd = parts.find(p => p.type === 'weekday')?.value || 'Mon';
        const hr = parseInt(parts.find(p => p.type === 'hour')?.value || '12', 10);
        return { isWeekend: (wd === 'Sat' || wd === 'Sun'), hr };
    } catch (e) {
        const now = new Date();
        return { isWeekend: now.getDay() === 0 || now.getDay() === 6, hr: now.getHours() };
    }
}

function getMarketStatus(pair) {
    const meta = PAIR_MARKET_META[pair] || { label: 'FX', localBankStart: 0, localBankEnd: 24, alwaysFx: true };
    const { isWeekend, hr } = getChileHourInfo();
    if (isWeekend) return { state: 'OTC', cls: 'otc', text: `OTC (Fin de semana • ${meta.label})` };
    if (meta.alwaysFx) return { state: 'ABIERTO', cls: 'open', text: `ABIERTO (FX 24/5)` };
    const inBank = meta.localBankStart < meta.localBankEnd
        ? (hr >= meta.localBankStart && hr < meta.localBankEnd)
        : (hr >= meta.localBankStart || hr < meta.localBankEnd);
    return inBank
        ? { state: 'ABIERTO', cls: 'open', text: `ABIERTO (Banca ${meta.label})` }
        : { state: 'OTC', cls: 'otc', text: `OTC / Fuera banca ${meta.label}` };
}

function loadKey() { try { return (localStorage.getItem(KEY_TD) || '').trim(); } catch (e) { return ''; } }
function saveKey(k) { try { k ? localStorage.setItem(KEY_TD, k.trim()) : localStorage.removeItem(KEY_TD); } catch (e) {} }
function loadTrades() { try { return JSON.parse(localStorage.getItem(KEY_TRADES) || '[]'); } catch (e) { return []; } }
function saveTrades(list) { try { localStorage.setItem(KEY_TRADES, JSON.stringify(list.slice(0, 200))); } catch (e) {} }
function loadCycles() { try { return JSON.parse(localStorage.getItem(KEY_CYCLES) || '[]'); } catch (e) { return []; } }
function saveCycles(list) { try { localStorage.setItem(KEY_CYCLES, JSON.stringify(list.slice(0, 30))); } catch (e) {} }
function loadAlertsEnabled() { try { return localStorage.getItem(KEY_ALERTS) !== '0'; } catch (e) { return true; } }
function saveAlertsEnabled(v) { try { localStorage.setItem(KEY_ALERTS, v ? '1' : '0'); } catch (e) {} }

function archiveCurrentCycle(reason) {
    if (!activeCycleStartedAt) return;
    const pair = document.getElementById('pairSelect').value;
    const tf = document.getElementById('tfSelect').value;
    const cycleTrades = loadTrades().filter(t => t.cycleId === sessionId);
    let wins = 0, losses = 0, doji = 0, pending = 0;
    cycleTrades.forEach(t => {
        if (t.status === 'ACIERTO') wins++;
        else if (t.status === 'FALLO') losses++;
        else if (t.status === 'DOJI') doji++;
        else pending++;
    });
    const cycles = loadCycles();
    cycles.unshift({
        cycleId: sessionId, pair, tf, wins, losses, doji, pending,
        startedAt: activeCycleStartedAt,
        endedAt: new Date().toLocaleTimeString('es-CL', { timeZone: 'America/Santiago', hour12: false }),
        reason
    });
    saveCycles(cycles);
    activeCycleStartedAt = null;
    renderCycles();
}

function renderCycles() {
    const cycles = loadCycles();
    const countEl = document.getElementById('cyclesCount');
    const listEl = document.getElementById('cyclesList');
    if (countEl) countEl.textContent = `${cycles.length} ciclos`;
    if (!listEl) return;
    if (!cycles.length) {
        listEl.innerHTML = '<div class="brand-sub">Al cambiar de activo o temporalidad se guarda aquí el resumen aislado del ciclo.</div>';
        return;
    }
    listEl.innerHTML = cycles.slice(0, 15).map(c => {
        const tot = c.wins + c.losses;
        const wr = tot > 0 ? Math.round((c.wins / tot) * 100) : 0;
        return `<div class="hist-item"><span><strong>#${c.cycleId} ${c.pair} (${c.tf})</strong> • ${c.wins}A/${c.losses}F/${c.doji}D (${wr}%)</span><span>${c.endedAt}</span></div>`;
    }).join('');
}

function playDiscreteAlert(color) {
    if (!loadAlertsEnabled()) return;
    try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        if (!audioCtx) audioCtx = new AC();
        if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(color === 'VERDE' ? 740 : 420, audioCtx.currentTime);
        gain.gain.setValueAtTime(0.001, audioCtx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.08, audioCtx.currentTime + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.16);
        osc.connect(gain); gain.connect(audioCtx.destination);
        osc.start(); osc.stop(audioCtx.currentTime + 0.18);
    } catch (e) {}
    if (navigator.vibrate) { try { navigator.vibrate(60); } catch (e) {} }
}

function setConnStatus(ok, text) {
    const ring = document.getElementById('statusRing');
    const sub = document.getElementById('connStatusText');
    if (ring) ring.className = 'pulse-ring' + (ok === true ? ' ok' : (ok === false ? ' err' : ''));
    if (sub) sub.textContent = text;
}

function renderBanner(id, text, type = '') {
    const el = document.getElementById(id);
    if (!el) return;
    el.className = 'conn-banner' + (type ? ` ${type}` : '');
    el.textContent = text;
}

function calcEMA(values, period) {
    if (!values.length) return [];
    const k = 2 / (period + 1);
    const out = [values[0]];
    for (let i = 1; i < values.length; i++) out.push(values[i] * k + out[i - 1] * (1 - k));
    return out;
}

function calcRSI(closes, period = 14) {
    if (closes.length <= period) return 50;
    let g = 0, l = 0;
    for (let i = 1; i <= period; i++) {
        const d = closes[i] - closes[i - 1];
        if (d >= 0) g += d; else l -= d;
    }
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
    const range = Math.max(1e-9, c.high - c.low);
    const body = Math.abs(c.close - c.open);
    const noiseFloor = Math.max(1e-9, c.close * 0.000035);
    if (body / range <= 0.06 && body <= noiseFloor * 2.2) return 'DOJI';
    return c.close >= c.open ? 'VERDE' : 'ROJA';
}

function runAutonomousEngine(candles, tf) {
    const n = candles.length;
    const closes = candles.map(c => c.close);
    const last = candles[n - 1];
    const prev = candles[n - 2] || last;

    const ema9 = calcEMA(closes, 9);
    const ema21 = calcEMA(closes, 21);
    const ema50 = calcEMA(closes, 50);
    const rsi = calcRSI(closes, 14);
    const atr = calcATR(candles, 14);

    const emaFast = ema9[n - 1], emaMid = ema21[n - 1], emaSlow = ema50[n - 1];
    const spreadPct = Math.abs(emaFast - emaSlow) / Math.max(1e-9, last.close) * 100;
    const atrPct = (atr / Math.max(1e-9, last.close)) * 100;

    let regime = 'Rango lateral';
    if (atrPct > 0.16) regime = 'Alta volatilidad';
    else if (spreadPct > 0.08 && emaFast > emaMid && emaMid > emaSlow) regime = 'Tendencia alcista';
    else if (spreadPct > 0.08 && emaFast < emaMid && emaMid < emaSlow) regime = 'Tendencia bajista';

    const tail = candles.slice(-12);
    const dojiCount = tail.filter(c => classifyCandleColor(c) === 'DOJI').length;
    const dirtyMarket = dojiCount >= 5;

    let score = 0;
    const reasons = [];

    if (emaFast > emaMid && emaMid > emaSlow) { score += 24; reasons.push('EMA 9/21/50 alcistas'); }
    else if (emaFast < emaMid && emaMid < emaSlow) { score -= 24; reasons.push('EMA 9/21/50 bajistas'); }

    if (rsi <= 30) { score += 18; reasons.push(`RSI ${rsi.toFixed(1)} sobreventa`); }
    else if (rsi >= 70) { score -= 18; reasons.push(`RSI ${rsi.toFixed(1)} sobrecompra`); }
    else if (rsi > 55) score += 7;
    else if (rsi < 45) score -= 7;

    const win = candles.slice(-Math.min(120, n));
    const hi = Math.max(...win.map(c => c.high));
    const lo = Math.min(...win.map(c => c.low));
    const pos = (last.close - lo) / Math.max(1e-9, hi - lo);
    const range = Math.max(1e-9, last.high - last.low);
    const upperWick = last.high - Math.max(last.open, last.close);
    const lowerWick = Math.min(last.open, last.close) - last.low;

    let intent = 'Continuidad';
    if (pos >= 0.90 && upperWick > lowerWick * 1.4) {
        score -= 22; intent = 'Rechazo en resistencia'; reasons.push('Mecha superior en techo');
    } else if (pos <= 0.10 && lowerWick > upperWick * 1.4) {
        score += 22; intent = 'Rechazo en soporte'; reasons.push('Mecha inferior en piso');
    } else {
        const lastColor = classifyCandleColor(last);
        const prevColor = classifyCandleColor(prev);
        if (lastColor === 'VERDE' && prevColor === 'VERDE') { score += 14; intent = 'Continuidad alcista'; }
        else if (lastColor === 'ROJA' && prevColor === 'ROJA') { score -= 14; intent = 'Continuidad bajista'; }
        else if (lowerWick > range * 0.42) { score += 12; intent = 'Rechazo comprador'; }
        else if (upperWick > range * 0.42) { score -= 12; intent = 'Rechazo vendedor'; }
    }

    const tfFactor = ({ '1min': 0.92, '5min': 1.0, '15min': 1.06, '1h': 1.1 })[tf] || 1.0;
    const rawConf = Math.min(96, Math.max(35, Math.round((48 + Math.abs(score) * 0.72) * tfFactor)));

    let nextColor = 'ESPERAR';
    if (dirtyMarket) {
        nextColor = 'ESPERAR'; intent = 'Mercado sucio / Dojis'; reasons.push(`${dojiCount} Dojis en 12 velas`);
    } else if (score >= 16) nextColor = 'VERDE';
    else if (score <= -16) nextColor = 'ROJA';
    else { nextColor = 'ESPERAR'; intent = 'Compresión / Pausa'; }

    const quality = dirtyMarket ? 'Riesgo alto' : (rawConf >= 72 ? 'Alta' : 'Moderada');
    const scoreAttractive = (dirtyMarket ? 0 : rawConf) + (regime.includes('Tendencia') ? 14 : 0) + (intent.includes('Rechazo') ? 8 : 0);

    return {
        nextColor, intent, confidence: rawConf, regime, quality,
        attractiveScore: scoreAttractive,
        reason: reasons.slice(0, 3).join(' • ') || 'Lectura equilibrada'
    };
}

async function fetchCandles(symbol, interval, outputsize, apiKey) {
    recordApiCall();
    const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&outputsize=${encodeURIComponent(outputsize)}&apikey=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url);
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error('Respuesta no JSON'); }
    if (!res.ok || data.status === 'error' || data.code) throw new Error(data.message || `HTTP ${res.status}`);
    if (!Array.isArray(data.values) || data.values.length < 15) throw new Error('Velas insuficientes');
    return [...data.values].reverse().map(v => ({
        time: v.datetime,
        open: Number(v.open),
        high: Number(v.high),
        low: Number(v.low),
        close: Number(v.close)
    })).filter(c => Number.isFinite(c.close) && c.close > 0);
}

function drawChart(candles, pair, tf) {
    const canvas = document.getElementById('candlesCanvas');
    const meta = document.getElementById('chartMeta');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#090614';
    ctx.fillRect(0, 0, w, h);

    if (!Array.isArray(candles) || candles.length < 3) {
        ctx.fillStyle = '#b4a7d6';
        ctx.font = '13px sans-serif';
        ctx.fillText('Conecta Twelve Data y pulsa Comenzar análisis', 14, h / 2);
        if (meta) meta.textContent = 'Sin datos';
        return;
    }

    const view = candles.slice(-40);
    let minP = Infinity, maxP = -Infinity;
    view.forEach(c => { if (c.low < minP) minP = c.low; if (c.high > maxP) maxP = c.high; });
    const span = Math.max(1e-9, maxP - minP);
    const padY = 16, plotH = h - padY * 2;
    const toY = p => padY + (1 - (p - minP) / span) * plotH;

    const plotW = w - 62;
    const step = plotW / view.length;
    const bodyW = Math.max(3, step * 0.62);

    view.forEach((c, i) => {
        const x = 8 + i * step + step / 2;
        const col = classifyCandleColor(c);
        const color = col === 'VERDE' ? '#2dd4bf' : (col === 'ROJA' ? '#fb7185' : '#fbbf24');
        ctx.strokeStyle = color; ctx.lineWidth = 1.3;
        ctx.beginPath(); ctx.moveTo(x, toY(c.high)); ctx.lineTo(x, toY(c.low)); ctx.stroke();
        const top = Math.min(toY(c.open), toY(c.close));
        const height = Math.max(2, Math.abs(toY(c.close) - toY(c.open)));
        ctx.fillStyle = color;
        ctx.fillRect(x - bodyW / 2, top, bodyW, height);
    });

    const last = view[view.length - 1];
    const dec = last.close < 10 ? 5 : 2;
    if (meta) meta.textContent = `${pair} • ${tf} • ${last.close.toFixed(dec)}`;
}

// Dibuja la proporción real del cuerpo y mecha dentro del mini-recuadro visual
function applyMiniCandleVisual(bodyId, wickId, candle) {
    const bodyEl = document.getElementById(bodyId);
    const wickEl = document.getElementById(wickId);
    if (!bodyEl || !wickEl || !candle) return;
    const range = Math.max(1e-9, candle.high - candle.low);
    const stageH = 42; // px útiles dentro del recuadro de 52px
    const padTop = 5;

    const bodyTopPrice = Math.max(candle.open, candle.close);
    const bodyBotPrice = Math.min(candle.open, candle.close);

    const wickTopPx = padTop;
    const wickH = stageH;
    const bodyTopPx = padTop + ((candle.high - bodyTopPrice) / range) * stageH;
    const rawBodyH = ((bodyTopPrice - bodyBotPrice) / range) * stageH;
    const bodyH = Math.max(4, Math.min(stageH, rawBodyH));

    wickEl.style.top = `${wickTopPx.toFixed(1)}px`;
    wickEl.style.height = `${wickH.toFixed(1)}px`;
    bodyEl.style.top = `${Math.min(padTop + stageH - bodyH, Math.max(padTop, bodyTopPx)).toFixed(1)}px`;
    bodyEl.style.height = `${bodyH.toFixed(1)}px`;
}

function updateTripleCards(candles, pred) {
    const prev = candles[candles.length - 2] || candles[candles.length - 1];
    const cur = candles[candles.length - 1];
    const dec = cur.close < 10 ? 5 : 2;

    const prevCol = classifyCandleColor(prev);
    const curCol = classifyCandleColor(cur);
    const nextCol = pred.nextColor;

    document.getElementById('cardPrev').className = 'candle-card prev ' + prevCol.toLowerCase();
    document.getElementById('cardCur').className = 'candle-card cur ' + curCol.toLowerCase();
    document.getElementById('cardNext').className = 'candle-card next ' + (nextCol === 'VERDE' ? 'bull' : (nextCol === 'ROJA' ? 'bear' : 'doji'));

    applyMiniCandleVisual('prevBody', 'prevWick', prev);
    applyMiniCandleVisual('curBody', 'curWick', cur);

    // Tamaño proyectado visual para la vela siguiente según confianza
    const nBody = document.getElementById('nextBody');
    const nWick = document.getElementById('nextWick');
    if (nBody && nWick) {
        const h = Math.max(12, Math.min(34, Math.round((pred.confidence / 100) * 34)));
        nBody.style.height = `${h}px`;
        nBody.style.top = `${Math.round((52 - h) / 2)}px`;
    }

    document.getElementById('prevColor').textContent = prevCol;
    document.getElementById('prevOHLC').textContent = `O:${prev.open.toFixed(dec)} C:${prev.close.toFixed(dec)}`;

    const delta = cur.close - cur.open;
    document.getElementById('curColor').textContent = curCol;
    document.getElementById('curDelta').textContent = `Δ: ${delta >= 0 ? '+' : ''}${delta.toFixed(dec)}`;

    document.getElementById('nextColor').textContent = nextCol;
    document.getElementById('nextIntent').textContent = `${pred.confidence}% • ${pred.intent}`;

    document.getElementById('regimeBadge').textContent = `Régimen: ${pred.regime}`;
    document.getElementById('qualityBadge').textContent = `Calidad: ${pred.quality}`;
    document.getElementById('engineReason').textContent = `Auto-AI Quant: ${pred.reason}`;

    document.getElementById('livePrice').textContent = cur.close.toFixed(dec);
    document.getElementById('liveClosedInfo').textContent = `Último cierre real (t): ${prev.close.toFixed(dec)} (${prev.time || '--'})`;
}

// CORRECCIÓN: evalúa todas las operaciones pendientes cuya vela de referencia (refTime) ya quedó atrás
function evaluateTradesFromCandles(pair, tf, candles) {
    if (!Array.isArray(candles) || candles.length < 2) return;
    const byTime = new Map();
    candles.forEach((c, idx) => byTime.set(c.time, { candle: c, idx }));

    let trades = loadTrades();
    let changed = false;

    trades = trades.map(t => {
        if (t.status !== 'PENDIENTE') return t;
        if (t.pair !== pair || t.tf !== tf) return t;

        const refEntry = byTime.get(t.refTime);
        if (!refEntry) return t;

        // Si ya existe al menos 1 vela después de refTime, evaluamos contra la siguiente vela cerrada
        const targetIdx = refEntry.idx + 1;
        if (targetIdx >= candles.length - 1) {
            // La vela objetivo todavía se está formando (es la última del arreglo)
            return t;
        }

        const closedTarget = candles[targetIdx];
        const entry = Number(t.refClose || refEntry.candle.close || 0);
        const close = Number(closedTarget.close || 0);
        if (!entry || !close) return t;

        const delta = close - entry;
        const diffPct = Math.abs(delta / entry) * 100;
        const dojiCut = ({ '1min': 0.0025, '5min': 0.0045, '15min': 0.007, '1h': 0.012 })[tf] || 0.0045;

        let status = 'FALLO';
        if (diffPct < dojiCut) status = 'DOJI';
        else if (t.predictedColor === 'VERDE' && close > entry) status = 'ACIERTO';
        else if (t.predictedColor === 'ROJA' && close < entry) status = 'ACIERTO';

        changed = true;
        return { ...t, status, targetTime: closedTarget.time, evalClose: close, delta };
    });

    if (changed) {
        saveTrades(trades);
        renderStatsAndPerf();
    }
}

function renderStatsAndPerf() {
    const trades = loadTrades();
    let wins = 0, losses = 0, doji = 0;
    const byPair = {};

    trades.forEach(t => {
        if (!byPair[t.pair]) byPair[t.pair] = { w: 0, l: 0, d: 0 };
        if (t.status === 'ACIERTO') { wins++; byPair[t.pair].w++; }
        else if (t.status === 'FALLO') { losses++; byPair[t.pair].l++; }
        else if (t.status === 'DOJI') { doji++; byPair[t.pair].d++; }
    });

    const total = wins + losses;
    const wr = total > 0 ? Math.round((wins / total) * 100) : 0;
    document.getElementById('statWins').textContent = String(wins);
    document.getElementById('statLosses').textContent = String(losses);
    document.getElementById('statDoji').textContent = String(doji);
    document.getElementById('statWinrate').textContent = `${wr}%`;

    const perfEntries = Object.entries(byPair)
        .map(([p, s]) => ({ p, ...s, wr: (s.w + s.l) > 0 ? Math.round((s.w / (s.w + s.l)) * 100) : 0 }))
        .sort((a, b) => b.wr - a.wr || b.w - a.w);

    const bestTag = document.getElementById('bestAssetTag');
    const perfList = document.getElementById('perfList');
    if (!perfEntries.length) {
        bestTag.textContent = 'Mejor: --';
        perfList.innerHTML = '<div class="brand-sub">Sin cierres evaluados aún.</div>';
    } else {
        bestTag.textContent = `Mejor: ${perfEntries[0].p} (${perfEntries[0].wr}%)`;
        perfList.innerHTML = perfEntries.map(e =>
            `<div class="perf-item"><span><strong>${e.p}</strong></span><span>${e.w}A / ${e.l}F / ${e.d}D • <strong>${e.wr}%</strong></span></div>`
        ).join('');
    }

    const histList = document.getElementById('histList');
    document.getElementById('histCount').textContent = `${trades.length} registros`;
    if (!trades.length) {
        histList.innerHTML = '<div class="brand-sub">Sin evaluaciones registradas.</div>';
    } else {
        histList.innerHTML = trades.slice(0, 20).map(t => {
            const dec = Number(t.refClose || 0) < 10 ? 5 : 2;
            const dTxt = typeof t.delta === 'number' ? ` (${t.delta >= 0 ? '+' : ''}${t.delta.toFixed(dec)})` : '';
            return `<div class="hist-item"><span><strong>${t.predictedColor}</strong> [${t.status}] • ${t.pair} (${t.tf})${dTxt}</span><span>${t.targetTime || t.refTime || '--'}</span></div>`;
        }).join('');
    }
}

function hideSuggestedSwitch() {
    suggestedSwitchTarget = null;
    const banner = document.getElementById('suggestSwitchBanner');
    if (banner) banner.hidden = true;
}

function applySuggestedSwitch() {
    if (!suggestedSwitchTarget) return;
    const { pair, tf } = suggestedSwitchTarget;
    hideSuggestedSwitch();

    stopAnalysisSession(`Ciclo anterior archivado y aislado. Cambiado a ${pair} (${tf}).`);

    document.getElementById('pairSelect').value = pair;
    document.getElementById('tfSelect').value = tf;
    localStorage.setItem(KEY_PAIR, pair);
    localStorage.setItem(KEY_TF, tf);

    const st = getMarketStatus(pair);
    document.getElementById('livePairName').textContent = pair;
    document.getElementById('marketStatusPill').className = `market-pill ${st.cls}`;
    document.getElementById('marketStatusPill').textContent = st.text;
    startClock();
    startAnalysisSession();
}

// Sugerencia MANUAL y NO invasiva: sin cuenta regresiva, y solo se actualiza cada 1 minuto
function maybeShowSuggestedSwitch(candidate, currentPair, currentScore) {
    if (!candidate || candidate.pair === currentPair) return;
    const now = Date.now();
    if (now - lastSuggestUpdateAt < SUGGEST_COOLDOWN_MS) return;

    lastSuggestUpdateAt = now;
    suggestedSwitchTarget = { pair: candidate.pair, tf: candidate.tf };

    const banner = document.getElementById('suggestSwitchBanner');
    const body = document.getElementById('suggestBody');
    if (body) {
        body.textContent = `⚡ ${candidate.pair} (${candidate.tf}) • ${candidate.color} ${candidate.conf}% (+${Math.round(candidate.score - currentScore)} pts vs ${currentPair})`;
    }
    if (banner) banner.hidden = false;
}

async function scanWatchlistStep() {
    const key = loadKey();
    const radarEl = document.getElementById('radarList');
    const tf = document.getElementById('tfSelect').value;

    if (!key) {
        radarEl.innerHTML = WATCHLIST.map(p => {
            const st = getMarketStatus(p);
            return `<div class="radar-item"><span><strong>${p}</strong></span><span class="tag-${st.cls}">${st.text}</span></div>`;
        }).join('');
        return;
    }

    if (!canCallApi(running ? 2 : 0)) return;

    const pair = WATCHLIST[radarCursor % WATCHLIST.length];
    radarCursor += 1;
    const st = getMarketStatus(pair);

    try {
        const candles = await fetchCandles(pair, tf, 60, key);
        const pred = runAutonomousEngine(candles, tf);
        radarCache[pair] = {
            pair, tf, state: st.state, cls: st.cls, text: st.text,
            color: pred.nextColor, conf: pred.confidence,
            score: pred.attractiveScore + (st.state === 'ABIERTO' ? 18 : 0)
        };
    } catch (e) {
        radarCache[pair] = {
            pair, tf, state: st.state, cls: st.cls, text: st.text,
            color: '--', conf: 0, score: -1
        };
    }

    const results = WATCHLIST.map(p => radarCache[p] || {
        pair: p, tf, state: getMarketStatus(p).state, cls: getMarketStatus(p).cls,
        text: getMarketStatus(p).text, color: '...', conf: 0, score: -2
    }).sort((a, b) => b.score - a.score);

    const top = results[0];
    const curPair = document.getElementById('pairSelect').value;
    const curEntry = radarCache[curPair];

    if (top && top.score >= 0) {
        document.getElementById('suggestionBadge').textContent = `Mejor radar: ${top.pair} (${top.tf})`;
        if (running && curEntry && curEntry.score >= 0 && top.pair !== curPair && top.score >= curEntry.score + 12) {
            maybeShowSuggestedSwitch(top, curPair, curEntry.score);
        }
    }

    radarEl.innerHTML = results.map((r, idx) =>
        `<div class="radar-item${idx === 0 && r.score >= 0 ? ' best' : ''}">` +
        `<span><strong>${idx + 1}. ${r.pair}</strong> • ${r.tf} <span class="tag-${r.cls}">[${r.state}]</span></span>` +
        `<span>${r.color} ${r.conf ? r.conf + '%' : ''}</span></div>`
    ).join('');
}

function clearSessionTimers() {
    if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
    if (confirmTimer) { clearTimeout(confirmTimer); confirmTimer = null; }
    if (nextConfirmTimer) { clearTimeout(nextConfirmTimer); nextConfirmTimer = null; }
}

async function runCycleForSession(mySessionId) {
    if (!running || mySessionId !== sessionId) return;
    const key = loadKey();
    const pair = document.getElementById('pairSelect').value;
    const tf = document.getElementById('tfSelect').value;

    const mkt = getMarketStatus(pair);
    const pill = document.getElementById('marketStatusPill');
    pill.className = `market-pill ${mkt.cls}`;
    pill.textContent = mkt.text;
    document.getElementById('livePairName').textContent = pair;

    if (!key) {
        setConnStatus(false, 'Falta API Key');
        document.getElementById('sessionNote').textContent = 'Conecta tu API Key de Twelve Data en el panel inferior.';
        return;
    }

    if (!canCallApi(0)) {
        document.getElementById('sessionNote').textContent = 'Esperando ventana de cuota Twelve Data (8 req/min)...';
        pollTimer = setTimeout(() => runCycleForSession(mySessionId), 8000);
        return;
    }

    try {
        const candles = await fetchCandles(pair, tf, 120, key);
        if (!running || mySessionId !== sessionId) return;

        // Evaluamos primero cualquier predicción pendiente con las velas reales ya cerradas
        evaluateTradesFromCandles(pair, tf, candles);

        const pred = runAutonomousEngine(candles, tf);
        drawChart(candles, pair, tf);
        updateTripleCards(candles, pred);
        setConnStatus(true, `Activo • ${pair} (${tf})`);

        radarCache[pair] = {
            pair, tf, state: mkt.state, cls: mkt.cls, text: mkt.text,
            color: pred.nextColor, conf: pred.confidence,
            score: pred.attractiveScore + (mkt.state === 'ABIERTO' ? 18 : 0)
        };

        const last = candles[candles.length - 1];
        if (pred.nextColor === 'VERDE' || pred.nextColor === 'ROJA') {
            if (pred.confidence >= 75) playDiscreteAlert(pred.nextColor);
            const trades = loadTrades();
            const exists = trades.some(t => t.pair === pair && t.tf === tf && t.refTime === last.time);
            if (!exists) {
                trades.unshift({
                    cycleId: mySessionId,
                    pair, tf,
                    predictedColor: pred.nextColor,
                    confidence: pred.confidence,
                    refClose: last.close,
                    refTime: last.time,
                    targetTime: null,
                    status: 'PENDIENTE'
                });
                saveTrades(trades);
                renderStatsAndPerf();
            }
        }

        const sec = tfSeconds(tf);
        const remMs = (sec - (Math.floor(Date.now() / 1000) % sec)) * 1000;
        const nextDelay = Math.min(28000, Math.max(10000, remMs));
        pollTimer = setTimeout(() => runCycleForSession(mySessionId), nextDelay);
    } catch (err) {
        setConnStatus(false, 'Error API');
        document.getElementById('sessionNote').textContent = `Error: ${err.message}`;
        pollTimer = setTimeout(() => runCycleForSession(mySessionId), 15000);
    }
}

function startAnalysisSession() {
    clearSessionTimers();
    sessionId += 1;
    activeCycleStartedAt = new Date().toLocaleTimeString('es-CL', { timeZone: 'America/Santiago', hour12: false });
    running = true;
    document.getElementById('btnStartAnalysis').disabled = true;
    document.getElementById('btnStopAnalysis').disabled = false;
    document.getElementById('sessionNote').textContent = `Análisis aislado iniciado (#${sessionId} • ${document.getElementById('pairSelect').value} • ${document.getElementById('tfSelect').value}).`;
    runCycleForSession(sessionId);
}

function stopAnalysisSession(reason = 'Análisis detenido por el usuario.') {
    if (running) archiveCurrentCycle(reason);
    running = false;
    sessionId += 1;
    clearSessionTimers();
    document.getElementById('btnStartAnalysis').disabled = false;
    document.getElementById('btnStopAnalysis').disabled = true;
    document.getElementById('sessionNote').textContent = reason;
}

function startClock() {
    if (clockTimer) clearInterval(clockTimer);
    const tick = () => {
        const tf = document.getElementById('tfSelect').value;
        const sec = tfSeconds(tf);
        const elapsed = Math.floor(Date.now() / 1000) % sec;
        const rem = sec - elapsed;
        document.getElementById('candleTimer').textContent =
            `${String(Math.floor(rem / 60)).padStart(2, '0')}:${String(rem % 60).padStart(2, '0')}`;

        // Actualiza barra visual de progreso de la vela en formación
        const pBar = document.getElementById('curProgressBar');
        if (pBar) pBar.style.width = `${Math.min(100, Math.round((elapsed / sec) * 100))}%`;

        pruneApiWindow();
    };
    tick();
    clockTimer = setInterval(tick, 1000);
}

function initPwa() {
    const ver = document.getElementById('versionStatusText');
    if (ver) ver.textContent = `Versión instalada: ${APP_VERSION}`;
    window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredInstallPrompt = e;
    });
    document.getElementById('btnInstallApp').addEventListener('click', async () => {
        if (deferredInstallPrompt) {
            deferredInstallPrompt.prompt();
            await deferredInstallPrompt.userChoice.catch(() => {});
            deferredInstallPrompt = null;
        } else {
            const tip = document.getElementById('installTip');
            tip.hidden = !tip.hidden;
        }
    });
    document.getElementById('btnCheckUpdate').addEventListener('click', async () => {
        if ('serviceWorker' in navigator) {
            const reg = await navigator.serviceWorker.getRegistration();
            if (reg) await reg.update();
        }
        ver.textContent = `Verificado • Al día (${APP_VERSION})`;
    });
    document.getElementById('btnPurgeCache').addEventListener('click', async () => {
        if ('caches' in window) {
            const keys = await caches.keys();
            await Promise.all(keys.map(k => caches.delete(k)));
        }
        if ('serviceWorker' in navigator) {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map(r => r.unregister()));
        }
        window.location.reload();
    });
}

window.addEventListener('DOMContentLoaded', () => {
    try {
        const p = localStorage.getItem(KEY_PAIR);
        const t = localStorage.getItem(KEY_TF);
        if (p && WATCHLIST.includes(p)) document.getElementById('pairSelect').value = p;
        if (t && TIMEFRAMES.includes(t)) document.getElementById('tfSelect').value = t;
    } catch (e) {}

    const savedKey = loadKey();
    if (savedKey) {
        document.getElementById('apiKeyInput').value = savedKey;
        setConnStatus(true, 'Clave guardada');
    }

    const alertsOn = loadAlertsEnabled();
    const alertBtn = document.getElementById('btnAlertToggle');
    alertBtn.classList.toggle('on', alertsOn);
    alertBtn.textContent = alertsOn ? '🔔 Alertas: ON' : '🔕 Alertas: OFF';

    startClock();
    renderStatsAndPerf();
    renderCycles();
    scanWatchlistStep();
    initPwa();

    const pair = document.getElementById('pairSelect').value;
    const mkt = getMarketStatus(pair);
    document.getElementById('livePairName').textContent = pair;
    document.getElementById('marketStatusPill').className = `market-pill ${mkt.cls}`;
    document.getElementById('marketStatusPill').textContent = mkt.text;

    document.getElementById('btnStartAnalysis').addEventListener('click', startAnalysisSession);
    document.getElementById('btnStopAnalysis').addEventListener('click', () => {
        hideSuggestedSwitch();
        stopAnalysisSession();
    });
    document.getElementById('btnConfirmSwitch')?.addEventListener('click', applySuggestedSwitch);
    document.getElementById('btnCancelSwitch')?.addEventListener('click', hideSuggestedSwitch);

    document.getElementById('btnAlertToggle').addEventListener('click', () => {
        const next = !loadAlertsEnabled();
        saveAlertsEnabled(next);
        alertBtn.classList.toggle('on', next);
        alertBtn.textContent = next ? '🔔 Alertas: ON' : '🔕 Alertas: OFF';
    });

    document.getElementById('pairSelect').addEventListener('change', (e) => {
        if (running) stopAnalysisSession('Ciclo anterior archivado por cambio de activo. Pulsa Comenzar análisis.');
        else document.getElementById('sessionNote').textContent = `Activo cambiado a ${e.target.value}. Ciclo previo aislado.`;
        localStorage.setItem(KEY_PAIR, e.target.value);
        const st = getMarketStatus(e.target.value);
        document.getElementById('livePairName').textContent = e.target.value;
        document.getElementById('marketStatusPill').className = `market-pill ${st.cls}`;
        document.getElementById('marketStatusPill').textContent = st.text;
    });

    document.getElementById('tfSelect').addEventListener('change', (e) => {
        if (running) stopAnalysisSession('Ciclo anterior archivado por cambio de temporalidad. Pulsa Comenzar análisis.');
        else document.getElementById('sessionNote').textContent = `Temporalidad cambiada a ${e.target.value}. Ciclo previo aislado.`;
        localStorage.setItem(KEY_TF, e.target.value);
        startClock();
    });

    document.getElementById('btnConnect').addEventListener('click', async () => {
        const k = (document.getElementById('apiKeyInput').value || '').trim();
        if (!k) { renderBanner('connBanner', 'Ingresa una API Key válida.', 'err'); return; }
        saveKey(k);
        renderBanner('connBanner', 'Probando conexión y activando radar rotativo...', '');
        try {
            const pairNow = document.getElementById('pairSelect').value;
            const tfNow = document.getElementById('tfSelect').value;
            const c = await fetchCandles(pairNow, tfNow, 60, k);
            drawChart(c, pairNow, tfNow);
            setConnStatus(true, `Conectado • ${pairNow}`);
            renderBanner('connBanner', `✅ Conectado a Twelve Data (${pairNow} @ ${c[c.length - 1].close}).`, 'ok');
            scanWatchlistStep();
        } catch (err) {
            setConnStatus(false, 'Error API');
            renderBanner('connBanner', `❌ ${err.message}`, 'err');
        }
    });

    document.getElementById('btnClearKey').addEventListener('click', () => {
        saveKey('');
        document.getElementById('apiKeyInput').value = '';
        setConnStatus(null, 'Sin conectar');
        renderBanner('connBanner', 'Clave eliminada.', '');
    });

    document.getElementById('btnScanNow').addEventListener('click', scanWatchlistStep);

    document.getElementById('btnClearHistory').addEventListener('click', () => {
        saveTrades([]);
        renderStatsAndPerf();
    });

    if (radarTimer) clearInterval(radarTimer);
    radarTimer = setInterval(scanWatchlistStep, 20000);

    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
});
