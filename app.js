const APP_VERSION = 'v2.7.2-B';
const KEY_API = 'td_api_key_v1';
const KEY_THRESHOLD = 'pvp_threshold_v27';
const KEY_HISTORY = 'pvp_history_t1_v272';
const WATCHLIST = ['EUR/USD', 'GBP/USD', 'USD/JPY', 'USD/CLP', 'USD/BRL', 'USD/MXN', 'EUR/JPY', 'GBP/JPY'];
const TF_SEC = { '1min': 60, '5min': 300, '15min': 900, '1h': 3600 };

let running = false;
let alertsEnabled = true;
let candles = [];
let apiTimestamps = [];
let seriesCache = new Map();
let settledTargetKeys = new Set();
let radarIndex = 0;
let radarResults = [];
let settlementHistory = [];
let suggestedSwitchTarget = null;
let suggestTick = 60;
let pollTimer = null, radarTimer = null, clockTimer = null, toastTimer = null;
let stats = { wins: 0, losses: 0, doji: 0 };
let activeBet = null;
let audioCtx = null;

function loadHistory() {
    try {
        const raw = localStorage.getItem(KEY_HISTORY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed.slice(0, 10) : [];
    } catch (e) { return []; }
}
function saveHistory(list) {
    try { localStorage.setItem(KEY_HISTORY, JSON.stringify(list.slice(0, 10))); } catch (e) {}
}
function formatCloseTimeLocal(sec) {
    try {
        const d = new Date(sec * 1000);
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
    } catch (e) { return '--:--'; }
}
function addHistoryEntry(entry) {
    settlementHistory.unshift(entry);
    if (settlementHistory.length > 10) settlementHistory = settlementHistory.slice(0, 10);
    saveHistory(settlementHistory);
    renderHistory();
}
function renderHistory() {
    const el = document.getElementById('historyList');
    const pill = document.getElementById('historyCountPill');
    if (pill) pill.textContent = `${settlementHistory.length}/10`;
    if (!el) return;
    if (!settlementHistory.length) {
        el.innerHTML = '<div class="brand-sub">Aún no hay velas t+1 liquidadas.</div>';
        return;
    }
    el.innerHTML = settlementHistory.map(h => {
        const lbl = h.outcome === 'win' ? 'ACIERTO' : (h.outcome === 'loss' ? 'FALLO' : 'DOJI');
        return `<div class="history-item ${h.outcome}">
            <div class="h-main">
                <span class="h-pair">${h.pair} • ${h.tf} <span class="h-meta">(${h.closeTime})</span></span>
                <span class="h-meta">Pred: <strong>${h.pred}</strong> (${h.confidence}%) → Real: <strong>${h.actual}</strong> • Cierre: ${h.closePrice}</span>
            </div>
            <span class="h-badge ${h.outcome}">${lbl}</span>
        </div>`;
    }).join('');
}

function loadThreshold() {
    try {
        const v = parseInt(localStorage.getItem(KEY_THRESHOLD) || '60', 10);
        return Number.isFinite(v) ? Math.min(85, Math.max(50, v)) : 60;
    } catch (e) { return 60; }
}
function saveThreshold(v) {
    const clean = Math.min(85, Math.max(50, parseInt(v, 10) || 60));
    try { localStorage.setItem(KEY_THRESHOLD, String(clean)); } catch (e) {}
    return clean;
}
function syncThresholdUI(val) {
    const clean = saveThreshold(val);
    const rng = document.getElementById('thresholdRange');
    const lbl = document.getElementById('thresholdValueLabel');
    if (rng) rng.value = String(clean);
    if (lbl) lbl.textContent = `${clean}%`;
    document.querySelectorAll('.preset-btn').forEach(b => b.classList.toggle('active', Number(b.dataset.th) === clean));
    return clean;
}

function getAudioCtx() {
    if (!audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (Ctx) audioCtx = new Ctx();
    }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
}
function playTone(freq, dur = 0.14, type = 'triangle', gainVal = 0.12) {
    if (!alertsEnabled) return;
    const ctx = getAudioCtx();
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    g.gain.setValueAtTime(gainVal, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
    osc.connect(g); g.connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + dur);
}
function playArcadeSound(kind) {
    if (kind === 'win') { playTone(523.25, 0.1, 'triangle', 0.14); setTimeout(() => playTone(659.25, 0.1, 'triangle', 0.14), 90); setTimeout(() => playTone(783.99, 0.18, 'triangle', 0.15), 180); }
    else if (kind === 'loss') { playTone(311.13, 0.16, 'sawtooth', 0.1); setTimeout(() => playTone(220, 0.24, 'sawtooth', 0.1), 150); }
    else { playTone(440, 0.12, 'sine', 0.11); }
}
function showGameToast(text, kind = 'info') {
    const el = document.getElementById('gameToast');
    if (!el) return;
    el.textContent = text;
    el.className = `game-toast ${kind}`;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

function getApiKey() {
    try { return (localStorage.getItem(KEY_API) || '').trim(); } catch (e) { return ''; }
}
function pruneApiWindow() {
    const now = Date.now();
    apiTimestamps = apiTimestamps.filter(t => now - t < 60000);
    const q = document.getElementById('quotaPill');
    if (q) q.textContent = `${apiTimestamps.length}/8 req/min`;
}
function recordApiRequest() { apiTimestamps.push(Date.now()); pruneApiWindow(); }

function parseTdDatetimeSec(dtStr) {
    if (!dtStr) return null;
    const iso = dtStr.includes('T') ? dtStr : dtStr.replace(' ', 'T') + 'Z';
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function isForexMarketOpen(pair) {
    const now = new Date();
    const day = now.getUTCDay();
    const hour = now.getUTCHours();
    if (day === 0 || day === 6) return false;
    if (day === 5 && hour >= 22) return false;
    if (pair.endsWith('/CLP') || pair.endsWith('/BRL') || pair.endsWith('/MXN') || pair.endsWith('/COP') || pair.endsWith('/PEN')) {
        return hour >= 13 && hour <= 20;
    }
    return true;
}
function formatPrice(pair, val) {
    if (!Number.isFinite(val)) return '-.-----';
    return pair.includes('JPY') || pair.includes('CLP') || pair.includes('COP') || pair.includes('VND') ? val.toFixed(2) : val.toFixed(5);
}
function candleColor(c) {
    if (!c) return 'DOJI';
    const range = Math.max(c.high - c.low, 1e-9);
    if (Math.abs(c.close - c.open) / range < 0.08) return 'DOJI';
    return c.close > c.open ? 'VERDE' : 'ROJA';
}

function predictNextCandle(list) {
    if (!list || list.length < 3) return { nextColor: 'ESPERAR', confidence: 0, intent: 'Datos', regime: 'Neutro', quality: 'Baja', reason: 'Pocos datos' };
    const last = list[list.length - 1];
    const prev = list[list.length - 2];
    const cLast = candleColor(last);
    const cPrev = candleColor(prev);
    let score = 50;
    let dir = 'VERDE';
    if (cLast === cPrev && (cLast === 'VERDE' || cLast === 'ROJA')) {
        dir = cLast; score += 18;
    } else if (cLast === 'VERDE' || cLast === 'ROJA') {
        dir = cLast === 'VERDE' ? 'ROJA' : 'VERDE'; score += 11;
    }
    const bodyRatio = Math.abs(last.close - last.open) / Math.max(last.high - last.low, 1e-9);
    score += Math.round(bodyRatio * 14);
    const conf = Math.min(84, Math.max(45, score));
    return {
        nextColor: dir, confidence: conf,
        intent: dir === 'VERDE' ? 'Continuidad alcista' : 'Presión bajista',
        regime: cLast === cPrev ? 'Tendencia' : 'Transición',
        quality: conf >= 70 ? 'Alta' : (conf >= 60 ? 'Media' : 'Baja'),
        reason: `Vela t (${cLast}) con cuerpo ${Math.round(bodyRatio * 100)}%`
    };
}

function updateWavePills(prev, pred, qualified) {
    const pills = [
        document.getElementById('prevBody'),
        document.getElementById('prevWick'),
        document.getElementById('nextBody'),
        document.getElementById('nextWick')
    ];
    if (!pills[0] || !prev) return;
    const pRatio = Math.min(1, Math.abs(prev.close - prev.open) / Math.max(prev.high - prev.low, 1e-9));
    pills[0].style.height = `${16 + Math.round(pRatio * 34)}px`;
    pills[0].style.background = candleColor(prev) === 'VERDE' ? '#4ade80' : '#fb7185';
    pills[1].style.height = `22px`;
    pills[1].style.background = 'rgba(56,189,248,0.65)';
    const confRatio = Math.min(1, Math.max(0.15, (pred ? pred.confidence : 50) / 100));
    pills[2].style.height = `${16 + Math.round(confRatio * 34)}px`;
    pills[2].style.background = qualified ? (pred.nextColor === 'VERDE' ? '#4ade80' : '#fb7185') : '#fbbf24';
    pills[3].style.height = `${14 + Math.round(confRatio * 26)}px`;
    pills[3].style.background = 'rgba(244,114,182,0.65)';
}

function updateOpportunityGate(pred, pair) {
    const th = loadThreshold();
    const banner = document.getElementById('opportunityGateBanner');
    const mainEl = document.getElementById('opportunityGateText');
    const subEl = document.getElementById('opportunityGateSub');
    const btnSwitch = document.getElementById('btnGateSwitch');
    const qualified = pred && pred.confidence >= th && (pred.nextColor === 'VERDE' || pred.nextColor === 'ROJA');
    if (!banner || !mainEl || !subEl) return qualified;

    if (activeBet && activeBet.pair === pair) {
        const remSec = Math.max(0, Math.ceil((activeBet.closeTimeMs - Date.now()) / 1000));
        const mm = String(Math.floor(remSec / 60)).padStart(2, '0');
        const ss = String(remSec % 60).padStart(2, '0');
        banner.className = 'gate-banner go';
        mainEl.textContent = `Bloqueada t+1 en ${pair}: ${activeBet.pred} (${activeBet.confidence}%)`;
        subEl.textContent = `Se compara al cierre real de la vela en ${mm}:${ss}`;
        if (btnSwitch) btnSwitch.hidden = true;
        return true;
    }

    if (suggestedSwitchTarget && suggestedSwitchTarget.pair !== pair) {
        banner.className = 'gate-banner suggest';
        mainEl.textContent = `Sugerencia: cambiar a ${suggestedSwitchTarget.pair} (${suggestedSwitchTarget.color} ${suggestedSwitchTarget.conf}%)`;
        subEl.textContent = `Supera a ${pair} • Actualiza cada 1 min (umbral ≥ ${th}%)`;
        if (btnSwitch) { btnSwitch.hidden = false; btnSwitch.textContent = 'Cambiar'; }
    } else if (qualified) {
        banner.className = 'gate-banner go';
        mainEl.textContent = `Oportunidad real en ${pair}: ${pred.nextColor} (${pred.confidence}%)`;
        subEl.textContent = `Cumple tu umbral ≥ ${th}% • ${pred.intent}`;
        if (btnSwitch) btnSwitch.hidden = true;
    } else {
        banner.className = 'gate-banner wait';
        mainEl.textContent = `Sin oportunidades reales (≥ ${th}%) en ${pair}`;
        subEl.textContent = `${pred ? pred.confidence : 0}% • Revisando cada 1 min.`;
        if (btnSwitch) btnSwitch.hidden = true;
    }
    return qualified;
}

function renderAll(pair, pred) {
    if (!candles.length) return;
    const th = loadThreshold();
    const prev = candles.length > 1 ? candles[candles.length - 2] : candles[0];
    const cur = candles[candles.length - 1];
    const prevCol = candleColor(prev);
    const curCol = candleColor(cur);
    const qualified = updateOpportunityGate(pred, pair);

    document.getElementById('livePairName').textContent = pair;
    document.getElementById('livePrice').textContent = formatPrice(pair, cur.close);
    document.getElementById('liveClosedInfo').textContent = `Cierre t: ${formatPrice(pair, prev.close)}`;
    const open = isForexMarketOpen(pair);
    const pill = document.getElementById('marketStatusPill');
    pill.textContent = open ? 'MERCADO ABIERTO' : 'OTC / FUERA DE HORA';
    pill.className = `market-pill ${open ? 'open' : 'otc'}`;

    document.getElementById('cardPrev').className = `ribbon-node prev ${prevCol.toLowerCase()}`;
    document.getElementById('prevColor').textContent = prevCol;
    document.getElementById('prevOHLC').textContent = `C:${formatPrice(pair, prev.close)}`;

    const waveDeck = document.getElementById('waveDeck');
    if (waveDeck) waveDeck.className = `wave-deck ${curCol === 'ROJA' ? 'bear' : 'bull'}`;
    const delta = cur.close - cur.open;
    document.getElementById('curDelta').textContent = `Δ: ${delta >= 0 ? '+' : ''}${formatPrice(pair, delta)}`;
    document.getElementById('radarCenterStatus').textContent = activeBet && activeBet.pair === pair ? `APOSTADO ${activeBet.pred}` : (curCol === 'VERDE' ? 'ONDA ↑' : (curCol === 'ROJA' ? 'ONDA ↓' : 'ACTIVO'));

    const shownDir = (activeBet && activeBet.pair === pair) ? activeBet.pred : (qualified ? pred.nextColor : 'ESPERAR');
    const shownConf = (activeBet && activeBet.pair === pair) ? activeBet.confidence : pred.confidence;
    const cardNext = document.getElementById('cardNext');
    cardNext.className = `ribbon-node next ${(activeBet && activeBet.pair === pair) || qualified ? (shownDir === 'VERDE' ? 'bull' : 'bear') : 'doji gated'}`;
    document.getElementById('nextColor').textContent = shownDir;
    document.getElementById('nextIntent').textContent = (activeBet && activeBet.pair === pair) ? `Bloqueada ${shownConf}%` : (qualified ? `${shownConf}%` : `${shownConf}% (<${th}%)`);

    updateWavePills(prev, pred, qualified || Boolean(activeBet));
    document.getElementById('regimeBadge').textContent = `Clima: ${pred.regime}`;
    document.getElementById('qualityBadge').textContent = qualified ? `Calidad: ${pred.quality}` : `Calidad: Baja (<${th}%)`;
    document.getElementById('engineReason').textContent = (activeBet && activeBet.pair === pair)
        ? `Esperando cierre real de vela t+1 (${activeBet.pred}) para comparar.`
        : (qualified ? `💡 ${pred.reason}` : `Sin señal ≥${th}% (${pred.reason}). Mejor esperar.`);

    drawCanvas();
}

function drawCanvas() {
    const canvas = document.getElementById('candlesCanvas');
    if (!canvas || !candles.length) return;
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const slice = candles.slice(-24);
    const minP = Math.min(...slice.map(c => c.low));
    const maxP = Math.max(...slice.map(c => c.high));
    const span = Math.max(maxP - minP, 1e-9);
    const step = w / slice.length;
    slice.forEach((c, i) => {
        const x = i * step + step * 0.5;
        const yHigh = h - 16 - ((c.high - minP) / span) * (h - 32);
        const yLow = h - 16 - ((c.low - minP) / span) * (h - 32);
        const yOpen = h - 16 - ((c.open - minP) / span) * (h - 32);
        const yClose = h - 16 - ((c.close - minP) / span) * (h - 32);
        const col = c.close >= c.open ? '#4ade80' : '#fb7185';
        ctx.strokeStyle = col; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x, yHigh); ctx.lineTo(x, yLow); ctx.stroke();
        ctx.fillStyle = col;
        const top = Math.min(yOpen, yClose);
        const bh = Math.max(3, Math.abs(yClose - yOpen));
        ctx.fillRect(x - step * 0.28, top, step * 0.56, bh);
    });
    document.getElementById('chartMeta').textContent = `${slice.length} velas`;
}

async function fetchSeries(pair, interval, force = false) {
    const key = getApiKey();
    if (!key) return null;
    const cacheKey = `${pair}|${interval}`;
    const cached = seriesCache.get(cacheKey);
    if (!force && cached && (Date.now() - cached.ts) < 25000) {
        return cached.values;
    }
    if (apiTimestamps.filter(t => Date.now() - t < 60000).length >= 7) {
        return cached ? cached.values : null;
    }
    recordApiRequest();
    const url = `https://api.twelvedata.com/time_series?symbol=${encodeURIComponent(pair)}&interval=${encodeURIComponent(interval)}&outputsize=30&apikey=${encodeURIComponent(key)}`;
    const res = await fetch(url);
    const data = await res.json();
    if (!data || data.status === 'error' || !Array.isArray(data.values)) return cached ? cached.values : null;
    const values = data.values.slice().reverse().map(v => ({
        datetime: v.datetime,
        openSec: parseTdDatetimeSec(v.datetime),
        open: parseFloat(v.open),
        high: parseFloat(v.high),
        low: parseFloat(v.low),
        close: parseFloat(v.close)
    }));
    seriesCache.set(cacheKey, { ts: Date.now(), values });
    return values;
}

function settleActiveBetIfClosed(series, tf) {
    if (!activeBet || series.length < 2) return;
    const tfSec = TF_SEC[tf] || 300;
    const nowSec = Math.floor(Date.now() / 1000);
    const settleKey = `${activeBet.pair}|${activeBet.tf}|${activeBet.targetOpenSec}`;
    if (settledTargetKeys.has(settleKey)) {
        activeBet = null;
        return;
    }

    const targetCandle = series.find(c =>
        c.openSec !== null &&
        c.openSec === activeBet.targetOpenSec &&
        (nowSec >= c.openSec + tfSec || Date.now() >= activeBet.closeTimeMs + 2000)
    );

    if (!targetCandle) return;

    const actual = candleColor(targetCandle);
    settledTargetKeys.add(settleKey);
    let outcome = 'doji';
    if (actual === 'DOJI') {
        outcome = 'doji';
        stats.doji += 1;
        playArcadeSound('doji');
        showGameToast(`Doji en cierre t+1 (${activeBet.pair})`, 'info');
    } else if (actual === activeBet.pred) {
        outcome = 'win';
        stats.wins += 1;
        playArcadeSound('win');
        showGameToast(`Acierto t+1: ${actual} (${activeBet.pair})`, 'win');
    } else {
        outcome = 'loss';
        stats.losses += 1;
        playArcadeSound('loss');
        showGameToast(`Fallo t+1: salió ${actual} vs ${activeBet.pred}`, 'loss');
    }
    addHistoryEntry({
        pair: activeBet.pair,
        tf: activeBet.tf,
        pred: activeBet.pred,
        confidence: activeBet.confidence,
        actual,
        outcome,
        closePrice: formatPrice(activeBet.pair, targetCandle.close),
        closeTime: formatCloseTimeLocal((targetCandle.openSec || activeBet.targetOpenSec) + tfSec)
    });
    updateStatsUI();
    activeBet = null;
}

async function pollCurrentPair(force = false) {
    const pair = document.getElementById('pairSelect').value;
    const tf = document.getElementById('tfSelect').value;
    const series = await fetchSeries(pair, tf, force);
    if (series && series.length >= 3) {
        if (activeBet && activeBet.pair === pair && activeBet.tf === tf) {
            settleActiveBetIfClosed(series, tf);
        }
        candles = series;
        const pred = predictNextCandle(candles);
        const th = loadThreshold();
        const tfSec = TF_SEC[tf] || 300;
        const lastCandle = candles[candles.length - 1];
        const curOpenSec = lastCandle.openSec || (Math.floor(Date.now() / 1000) - (Math.floor(Date.now() / 1000) % tfSec));
        const targetOpenSec = curOpenSec + tfSec;
        const settleKey = `${pair}|${tf}|${targetOpenSec}`;

        if (running && !activeBet && !settledTargetKeys.has(settleKey) && pred.confidence >= th && (pred.nextColor === 'VERDE' || pred.nextColor === 'ROJA')) {
            activeBet = {
                pair,
                tf,
                pred: pred.nextColor,
                confidence: pred.confidence,
                targetOpenSec,
                closeTimeMs: (targetOpenSec + tfSec) * 1000
            };
        }
        renderAll(pair, pred);
    }
}

function updateStatsUI() {
    document.getElementById('statWins').textContent = String(stats.wins);
    document.getElementById('statLosses').textContent = String(stats.losses);
    document.getElementById('statDoji').textContent = String(stats.doji);
    const total = stats.wins + stats.losses;
    document.getElementById('statWinrate').textContent = total ? `${Math.round((stats.wins / total) * 100)}%` : '0%';
}

async function scanWatchlistStep() {
    const pair = WATCHLIST[radarIndex % WATCHLIST.length];
    radarIndex += 1;
    const tf = document.getElementById('tfSelect').value;
    const series = await fetchSeries(pair, tf, false);
    if (series && series.length >= 3) {
        const pred = predictNextCandle(series);
        const open = isForexMarketOpen(pair);
        const existingIdx = radarResults.findIndex(r => r.pair === pair);
        const item = { pair, conf: pred.confidence, color: pred.nextColor, state: open ? 'ABIERTO' : 'OTC', cls: open ? 'open' : 'otc' };
        if (existingIdx >= 0) radarResults[existingIdx] = item;
        else radarResults.push(item);
        radarResults.sort((a, b) => b.conf - a.conf);
        renderRadar();
    }
}

function renderRadar() {
    const el = document.getElementById('radarList');
    const curPair = document.getElementById('pairSelect').value;
    const th = loadThreshold();
    if (!radarResults.length) return;
    const qualified = radarResults.filter(r => r.conf >= th && (r.color === 'VERDE' || r.color === 'ROJA'));
    const top = qualified[0];
    document.getElementById('suggestionBadge').textContent = top ? `Top radar: ${top.pair} ${top.conf}%` : 'Top radar: --';
    if (top && top.pair !== curPair && !activeBet) {
        suggestedSwitchTarget = { pair: top.pair, color: top.color, conf: top.conf };
    } else {
        suggestedSwitchTarget = null;
    }
    el.innerHTML = radarResults.map((r, i) => {
        const isQual = r.conf >= th && (r.color === 'VERDE' || r.color === 'ROJA');
        const cls = i === 0 && isQual ? ' best' : (!isQual ? ' low' : '');
        return `<div class="radar-item${cls}"><span><strong>${i + 1}. ${r.pair}</strong> <span class="tag-${r.cls}">[${r.state}]</span></span><span>${isQual ? `${r.color} ${r.conf}%` : `Esperar (${r.conf}%)`}</span></div>`;
    }).join('');
    updateOpportunityGate(candles.length >= 3 ? predictNextCandle(candles) : null, curPair);
}

function applySuggestedSwitch() {
    if (!suggestedSwitchTarget || activeBet) return;
    const sel = document.getElementById('pairSelect');
    sel.value = suggestedSwitchTarget.pair;
    suggestedSwitchTarget = null;
    showGameToast(`Cambiado a ${sel.value}`, 'info');
    pollCurrentPair(true);
}

function startClock() {
    clearInterval(clockTimer);
    clockTimer = setInterval(() => {
        const tf = document.getElementById('tfSelect').value;
        const sec = TF_SEC[tf] || 300;
        const nowSec = Math.floor(Date.now() / 1000);
        const elapsed = nowSec % sec;
        const rem = sec - elapsed;
        const mm = String(Math.floor(rem / 60)).padStart(2, '0');
        const ss = String(rem % 60).padStart(2, '0');
        document.getElementById('candleTimer').textContent = `${mm}:${ss}`;
        const pct = Math.min(100, Math.round((elapsed / sec) * 100));
        document.getElementById('curProgressBar').style.width = `${pct}%`;
        document.getElementById('curProgressPct').textContent = `${pct}%`;
        suggestTick = suggestTick <= 1 ? 60 : suggestTick - 1;
        document.getElementById('suggestCountdown').textContent = `${suggestTick}s`;
        pruneApiWindow();

        if (activeBet && Date.now() >= activeBet.closeTimeMs + 1500) {
            pollCurrentPair(true);
        }
    }, 1000);
}

document.addEventListener('DOMContentLoaded', () => {
    const savedKey = getApiKey();
    if (savedKey) {
        document.getElementById('apiKeyInput').value = savedKey;
        document.getElementById('connBanner').textContent = 'API Key cargada.';
        document.getElementById('connBanner').className = 'conn-banner ok';
        document.getElementById('statusRing').className = 'pulse-ring ok';
        document.getElementById('connStatusText').textContent = 'Conectado';
    }
    settlementHistory = loadHistory();
    renderHistory();
    document.getElementById('btnClearHistory')?.addEventListener('click', () => {
        settlementHistory = [];
        saveHistory(settlementHistory);
        renderHistory();
        showGameToast('Historial limpiado', 'info');
    });
    syncThresholdUI(loadThreshold());
    document.getElementById('thresholdRange')?.addEventListener('input', (e) => {
        const v = syncThresholdUI(e.target.value);
        showGameToast(`Umbral actualizado a ${v}%`, 'info');
        renderRadar();
    });
    document.querySelectorAll('.preset-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const v = syncThresholdUI(btn.dataset.th);
            showGameToast(`Umbral actualizado a ${v}%`, 'info');
            renderRadar();
        });
    });
    document.getElementById('btnGateSwitch')?.addEventListener('click', applySuggestedSwitch);
    document.getElementById('btnConnect')?.addEventListener('click', () => {
        const k = document.getElementById('apiKeyInput').value.trim();
        if (!k) return;
        localStorage.setItem(KEY_API, k);
        document.getElementById('connBanner').textContent = 'API Key guardada.';
        document.getElementById('connBanner').className = 'conn-banner ok';
        document.getElementById('statusRing').className = 'pulse-ring ok';
        document.getElementById('connStatusText').textContent = 'Conectado';
        pollCurrentPair(true);
        scanWatchlistStep();
    });
    document.getElementById('btnClearKey')?.addEventListener('click', () => {
        localStorage.removeItem(KEY_API);
        document.getElementById('apiKeyInput').value = '';
        document.getElementById('connBanner').textContent = 'API Key borrada.';
        document.getElementById('connBanner').className = 'conn-banner err';
    });
    document.getElementById('btnStartAnalysis')?.addEventListener('click', () => {
        running = true;
        document.getElementById('btnStartAnalysis').disabled = true;
        document.getElementById('btnStopAnalysis').disabled = false;
        pollCurrentPair(true);
        clearInterval(pollTimer);
        pollTimer = setInterval(() => pollCurrentPair(false), 30000);
    });
    document.getElementById('btnStopAnalysis')?.addEventListener('click', () => {
        running = false; activeBet = null;
        clearInterval(pollTimer);
        document.getElementById('btnStartAnalysis').disabled = false;
        document.getElementById('btnStopAnalysis').disabled = true;
    });
    document.getElementById('btnAlertToggle')?.addEventListener('click', (e) => {
        alertsEnabled = !alertsEnabled;
        e.target.textContent = alertsEnabled ? 'Sonido: ON' : 'Sonido: OFF';
        e.target.classList.toggle('on', alertsEnabled);
    });
    document.getElementById('btnTestArcade')?.addEventListener('click', () => {
        playArcadeSound('win');
        showGameToast('Sonido arcade OK', 'win');
    });
    document.getElementById('btnScanNow')?.addEventListener('click', () => {
        suggestTick = 60;
        scanWatchlistStep();
    });
    document.getElementById('pairSelect')?.addEventListener('change', () => {
        activeBet = null;
        pollCurrentPair(true);
    });
    document.getElementById('tfSelect')?.addEventListener('change', () => {
        activeBet = null;
        pollCurrentPair(true);
    });
    startClock();
    if (savedKey) {
        pollCurrentPair(true);
        scanWatchlistStep();
    }
    radarTimer = setInterval(() => { suggestTick = 60; scanWatchlistStep(); }, 60000);
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
});
