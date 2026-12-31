// Silver Fast Scalp Only — 24/7 GitHub Actions Monitor (NO Zones, NO News)
// Strategy: EMA9/EMA21 Momentum + Pullback + Candlestick Confirmation (5m/15m)
// Target: +$0.16/oz (~+$5/kg in Sulaymaniyah)
// Pure free APIs: gold-api.com (fallback Swissquote) + Yahoo Finance SI=F

import fs from "fs";
import path from "path";

const KG_FACTOR = 32.1507;
const TARGET_OZ = 0.16;               // +$0.16/oz ≈ +$5/kg
const COOLDOWN_MS = 10 * 60 * 1000;   // 10 min for high frequency
const MIN_GAP_OZ = 0.06;              // min $0.06/oz distance between same-side signals
const JOURNAL_PATH = path.resolve("data/journal.json");

function getBaghdadNow() { return new Date(Date.now() + 3 * 3600 * 1000); }
function getBaghdadDateStr() { return getBaghdadNow().toISOString().slice(0, 10); }
function getBaghdadTimeStr() { return getBaghdadNow().toISOString().slice(11, 16); }
function getBaghdadHour() { return getBaghdadNow().getUTCHours(); }
function getBaghdadMinute() { return getBaghdadNow().getUTCMinutes(); }
function getBaghdadDayOfWeek() { return getBaghdadNow().getUTCDay(); }
function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

async function fetchWithTimeout(url, options = {}, timeoutMs = 4500) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(t);
  }
}

async function fetchLiveSilverPrice() {
  try {
    const r = await fetchWithTimeout("https://api.gold-api.com/price/XAG");
    if (r.ok) {
      const j = await r.json();
      if (j && Number(j.price) > 5) return +Number(j.price).toFixed(2);
    }
  } catch {}
  try {
    const r = await fetchWithTimeout("https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAG/USD");
    if (r.ok) {
      const j = await r.json();
      const p = j?.[0]?.spreadProfilePrices?.[0];
      if (p && p.bid && p.ask) return +((Number(p.bid) + Number(p.ask)) / 2).toFixed(2);
    }
  } catch {}
  throw new Error("Could not fetch live XAG/USD spot price");
}

async function fetchYahooCandles(interval, range) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/SI=F?interval=${interval}&range=${range}`;
  const r = await fetchWithTimeout(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  if (!r.ok) return [];
  const j = await r.json();
  const res = j?.chart?.result?.[0];
  const ts = res?.timestamp || [];
  const q = res?.indicators?.quote?.[0] || {};
  const out = [];
  for (let i = 0; i < ts.length; i++) {
    if (q.open?.[i] == null || q.high?.[i] == null || q.low?.[i] == null || q.close?.[i] == null) continue;
    out.push({
      t: ts[i] * 1000,
      o: +q.open[i],
      h: +q.high[i],
      l: +q.low[i],
      c: +q.close[i]
    });
  }
  return out;
}

function alignCandlesToSpot(candles, spot) {
  if (!candles || candles.length === 0) return [];
  const last = candles[candles.length - 1].c;
  const basis = spot - last;
  return candles.map(c => ({
    t: c.t,
    o: +(c.o + basis).toFixed(3),
    h: +(c.h + basis).toFixed(3),
    l: +(c.l + basis).toFixed(3),
    c: +(c.c + basis).toFixed(3)
  }));
}

function calcEMA(values, period) {
  if (!values || values.length < period) return null;
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

function calcRSI(closes, period = 14) {
  if (!closes || closes.length < period + 1) return 50;
  let gains = 0, losses = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gains += d; else losses -= d;
  }
  if (losses === 0) return 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

function calcATR(candles, period = 14) {
  if (!candles || candles.length < period + 1) return 0.12;
  let sum = 0;
  for (let i = candles.length - period; i < candles.length; i++) {
    const tr = Math.max(
      candles[i].h - candles[i].l,
      Math.abs(candles[i].h - candles[i - 1].c),
      Math.abs(candles[i].l - candles[i - 1].c)
    );
    sum += tr;
  }
  return sum / period;
}

// ---------- CANDLESTICK INTELLIGENCE ----------
function inspectCandleDetail(candles) {
  if (!candles || candles.length < 3) {
    return { nameKu: "داتا کەمە", bias: "NEUTRAL", powerKu: "دوودڵی", explanationKu: "چاوەڕێی کاندڵی نوێ بە." };
  }
  const cur = candles[candles.length - 2]; // last CLOSED candle
  const prev = candles[candles.length - 3];
  const body = Math.abs(cur.c - cur.o);
  const range = Math.max(0.001, cur.h - cur.l);
  const upperWick = cur.h - Math.max(cur.o, cur.c);
  const lowerWick = Math.min(cur.o, cur.c) - cur.l;
  const bodyPct = body / range;
  const isBull = cur.c > cur.o;
  const isBear = cur.c < cur.o;

  // Bullish Engulfing
  if (isBull && prev.c < prev.o && cur.c >= prev.o && cur.o <= prev.c && body > Math.abs(prev.c - prev.o)) {
    return {
      nameKu: "کاندڵی قووتدانی سەرەوە (Bullish Engulfing)",
      bias: "BUY",
      powerKu: "هێزی کڕیارەکان زۆر بەهێزە ↗",
      explanationKu: "کڕیارەکان تەواوی کاندڵی پێشوویان قووت داوە — ئاماژەیە بۆ بەرزبوونەوەی خێرا."
    };
  }
  // Bearish Engulfing
  if (isBear && prev.c > prev.o && cur.c <= prev.o && cur.o >= prev.c && body > Math.abs(prev.c - prev.o)) {
    return {
      nameKu: "کاندڵی قووتدانی خوارەوە (Bearish Engulfing)",
      bias: "SELL",
      powerKu: "هێزی فرۆشیارەکان زۆر بەهێزە ↘",
      explanationKu: "فرۆشیارەکان تەواوی کاندڵی پێشوویان قووت داوە — ئاماژەیە بۆ دابەزینی خێرا."
    };
  }
  // Hammer / Bullish Pin Bar
  if (lowerWick >= body * 1.8 && upperWick <= range * 0.25) {
    return {
      nameKu: "کاندڵی چەکوش / ڕەدکردنەوەی خوارەوە (Hammer)",
      bias: "BUY",
      powerKu: "فشاری کڕین لە خوارەوە هەیە ↗",
      explanationKu: "نرخ دابەزیوە بەڵام کڕیارەکان بە کلکێکی درێژ بەرزیان کردووەتەوە."
    };
  }
  // Shooting Star / Bearish Pin Bar
  if (upperWick >= body * 1.8 && lowerWick <= range * 0.25) {
    return {
      nameKu: "کاندڵی ئەستێرەی داکشاو (Shooting Star)",
      bias: "SELL",
      powerKu: "فشاری فرۆشتن لە سەرەوە هەیە ↘",
      explanationKu: "نرخ بەرزبووەتەوە بەڵام فرۆشیارەکان بە کلکێکی درێژ پاڵیان ناوەتە خوارەوە."
    };
  }
  // Strong Momentum Candle
  if (bodyPct >= 0.65) {
    if (isBull) {
      return {
        nameKu: "کاندڵی مۆمێنتۆمی سەوز (Momentum Bull)",
        bias: "BUY",
        powerKu: "کڕیارەکان کۆنتڕۆڵیان هەیە ↗",
        explanationKu: "لەشێکی گەورەی سەوز بە بێ کلکی گەورە — هێزی جوڵە بەرەو سەرەوەیە."
      };
    }
    return {
      nameKu: "کاندڵی مۆمێنتۆمی سوور (Momentum Bear)",
      bias: "SELL",
      powerKu: "فرۆشیارەکان کۆنتڕۆڵیان هەیە ↘",
      explanationKu: "لەشێکی گەورەی سوور بە بێ کلکی گەورە — هێزی جوڵە بەرەو خوارەوەیە."
    };
  }
  // Doji / Indecision
  if (bodyPct <= 0.22) {
    return {
      nameKu: "کاندڵی دۆجی / دوودڵی (Doji)",
      bias: "NEUTRAL",
      powerKu: "هاوسەنگی و دوودڵی ⚖",
      explanationKu: "کڕیار و فرۆشیار یەکسانن — چاوەڕێی کاندڵی داخراوی دواتر بە."
    };
  }
  return isBull
    ? { nameKu: "کاندڵی سەوزی ئاسایی", bias: "BUY", powerKu: "مەیلی کڕین کەمێک زیاترە ↗", explanationKu: "نرخ بە هێمنی بەرەو سەرەوە داخراوە." }
    : { nameKu: "کاندڵی سووری ئاسایی", bias: "SELL", powerKu: "مەیلی فرۆشتن کەمێک زیاترە ↘", explanationKu: "نرخ بە هێمنی بەرەو خوارەوە داخراوە." };
}

// ---------- FAST SCALP ENGINE (NO ZONES, NO NEWS) ----------
function evaluateFastScalp(spot, c5m, c15m, dayOfWeek) {
  if (dayOfWeek === 0 || dayOfWeek === 6) return { side: null, reasonKu: "کۆتایی هەفتە — بازاڕ داخراوە." };
  if (!c5m || c5m.length < 25 || !c15m || c15m.length < 22) return { side: null, reasonKu: "داتای کاندڵ کەمە." };

  const atr15 = calcATR(c15m, 14) || 0.10;
  if (atr15 < 0.03) return { side: null, reasonKu: "بازاڕ زۆر هێمن و بێ جوڵەیە." };

  const closes5 = c5m.map(x => x.c);
  const ema9_5 = calcEMA(closes5, 9) || spot;
  const ema21_5 = calcEMA(closes5, 21) || spot;
  const prevEma9_5 = calcEMA(closes5.slice(0, -1), 9) || ema9_5;
  const prevEma21_5 = calcEMA(closes5.slice(0, -1), 21) || ema21_5;
  const rsi5 = calcRSI(closes5, 14);

  const closes15 = c15m.map(x => x.c);
  const ema21_15 = calcEMA(closes15, 21) || spot;
  const rsi15 = calcRSI(closes15, 14);

  const pat5 = inspectCandleDetail(c5m);
  const pat15 = inspectCandleDetail(c15m);
  const last5 = c5m[c5m.length - 2];

  const crossUp = prevEma9_5 <= prevEma21_5 && ema9_5 > ema21_5;
  const crossDown = prevEma9_5 >= prevEma21_5 && ema9_5 < ema21_5;
  const trendUp = ema9_5 > ema21_5 && spot >= ema21_15 - 0.06;
  const trendDown = ema9_5 < ema21_5 && spot <= ema21_15 + 0.06;
  const nearEma = Math.abs(last5.c - ema9_5) <= Math.max(0.05, atr15 * 0.6);

  let side = null, pct = 0, setupKu = "";
  if (crossUp && rsi5 >= 45 && rsi5 <= 72) {
    side = "BUY"; pct = 84; setupKu = "بڕینی EMA9 بۆ سەرەوە (Cross Up)";
  } else if (crossDown && rsi5 <= 55 && rsi5 >= 28) {
    side = "SELL"; pct = 84; setupKu = "بڕینی EMA9 بۆ خوارەوە (Cross Down)";
  } else if (trendUp && pat5.bias === "BUY" && nearEma && rsi5 >= 42 && rsi5 <= 70) {
    side = "BUY"; pct = 80; setupKu = "گەڕانەوەی EMA9 + کاندڵی کڕین";
  } else if (trendDown && pat5.bias === "SELL" && nearEma && rsi5 <= 58 && rsi5 >= 30) {
    side = "SELL"; pct = 80; setupKu = "گەڕانەوەی EMA9 + کاندڵی فرۆشتن";
  } else if (pat15.bias === "BUY" && pat5.bias === "BUY" && rsi15 < 68 && spot > ema21_5) {
    side = "BUY"; pct = 78; setupKu = "هاوئاراستەیی کاندڵی 5m و 15m (BUY)";
  } else if (pat15.bias === "SELL" && pat5.bias === "SELL" && rsi15 > 32 && spot < ema21_5) {
    side = "SELL"; pct = 78; setupKu = "هاوئاراستەیی کاندڵی 5m و 15m (SELL)";
  }

  const stopBuf = +clamp(atr15 * 1.2, 0.14, 0.26).toFixed(2);
  return {
    side, pct, setupKu, stopBuf,
    rsi5: Math.round(rsi5), rsi15: Math.round(rsi15),
    atr15: +atr15.toFixed(2),
    ema9_5: +ema9_5.toFixed(2), ema21_5: +ema21_5.toFixed(2),
    pat5, pat15,
    reasonKu: side ? setupKu : "چاوەڕێی هاوئاراستەیی کاندڵ و EMA9/EMA21 بە."
  };
}

function isCoolingDown(signals, side, spot) {
  const now = Date.now();
  return signals.some(s => {
    if (s.side !== side || s.status === "CANCELLED") return false;
    const recent = (now - (s.id || 0)) < COOLDOWN_MS;
    const tooClose = Math.abs((s.entry || 0) - spot) < MIN_GAP_OZ;
    return recent && tooClose;
  });
}

function calcStats(list) {
  const total = list.length;
  const hits = list.filter(s => s.status === "HIT").length;
  const cancelled = list.filter(s => s.status === "CANCELLED").length;
  const pending = list.filter(s => s.status === "PENDING").length;
  const closed = hits + cancelled;
  const winRate = closed > 0 ? Math.round((hits / closed) * 100) : 0;
  return { total, hits, cancelled, pending, winRate };
}

async function sendTelegramAlert(text, replyToMessageId = null) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) {
    console.warn("TELEGRAM SKIPPED: missing TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID");
    return null;
  }
  const body = { chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true };
  if (replyToMessageId) body.reply_to_message_id = replyToMessageId;
  try {
    const r = await fetchWithTimeout(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }, 6000);
    const j = await r.json();
    if (!j.ok) {
      console.error("TELEGRAM API ERROR:", j.description || j.error_code);
      return null;
    }
    return j.result?.message_id || null;
  } catch (err) {
    console.error("TELEGRAM FETCH ERROR:", err.message);
    return null;
  }
}

export async function runMonitorCycle() {
  const today = getBaghdadDateStr();
  const timeStr = getBaghdadTimeStr();
  const hour = getBaghdadHour();
  const min = getBaghdadMinute();
  const dow = getBaghdadDayOfWeek();

  let state = { today, signals: [], prevArchive: [], lastReportDate: "", lastChecked: "", snapshot: {} };
  if (fs.existsSync(JOURNAL_PATH)) {
    try { state = { ...state, ...JSON.parse(fs.readFileSync(JOURNAL_PATH, "utf-8")) }; } catch {}
  }

  // Rollover daily archive — IF yesterday's report was missed (e.g. GitHub Actions ran after 00:00), SEND IT BEFORE resetting to 0!
  if (state.today !== today) {
    if (Array.isArray(state.signals) && state.signals.length > 0) {
      if (state.lastReportDate !== state.today) {
        const prevSt = calcStats(state.signals);
        await sendTelegramAlert(
          `📊 <b>ڕاپۆرتی شەوانەی شکاری خێرا (${state.today})</b>\n` +
          `سیگناڵ: <b>${prevSt.total}</b> | ✓ پێکرا: <b>${prevSt.hits}</b> | ✗ هەڵوەشاوە: <b>${prevSt.cancelled}</b> | ⏳ کراوە: <b>${prevSt.pending}</b> | Win Rate: <b>${prevSt.winRate}%</b>`
        );
        state.lastReportDate = state.today;
      }
      state.prevArchive = [{ date: state.today, signals: state.signals }, ...(state.prevArchive || [])].slice(0, 14);
    }
    state.today = today;
    state.signals = [];
  }

  const spot = await fetchLiveSilverPrice();
  const [raw5m, raw15m] = await Promise.all([
    fetchYahooCandles("5m", "2d"),
    fetchYahooCandles("15m", "5d")
  ]);
  const c5m = alignCandlesToSpot(raw5m, spot);
  const c15m = alignCandlesToSpot(raw15m, spot);
  const last15Close = c15m.length >= 2 ? c15m[c15m.length - 2].c : spot;

  const evalRes = evaluateFastScalp(spot, c5m, c15m, dow);

  // 1. Check existing PENDING signals (HIT or CANCELLED on closed 15m)
  const pendingAlerts = [];
  for (const sig of state.signals) {
    if (sig.status !== "PENDING") continue;
    const hitBuy = sig.side === "BUY" && spot >= sig.target;
    const hitSell = sig.side === "SELL" && spot <= sig.target;
    const cancelBuy = sig.side === "BUY" && last15Close <= sig.stopPrice;
    const cancelSell = sig.side === "SELL" && last15Close >= sig.stopPrice;

    if (hitBuy || hitSell) {
      sig.status = "HIT";
      sig.hitTime = timeStr;
      sig.hitPrice = spot;
      pendingAlerts.push({
        replyTo: sig.telegramMessageId || null,
        text:
          `✅ <b>تارگێت پێکرا! (شکاری خێرا)</b>\n` +
          `• بڕیار: <b>${sig.side === "BUY" ? "کڕینی خێرا BUY" : "فرۆشتنی خێرا SELL"}</b>\n` +
          `• کاتی سیگناڵ: <b>${sig.time}</b> → کاتی پێکان: <b>${timeStr}</b>\n` +
          `• ژمارەی ئۆنس: <b>$${sig.entry.toFixed(2)}</b> → ئامانج: <b>$${sig.target.toFixed(2)}</b> (+$5/kg)\n` +
          `• نرخی پێکان: <b>$${spot.toFixed(2)}</b>`
      });
    } else if (cancelBuy || cancelSell) {
      sig.status = "CANCELLED";
      sig.cancelTime = timeStr;
      sig.cancelPrice = +last15Close.toFixed(2);
      pendingAlerts.push({
        replyTo: sig.telegramMessageId || null,
        text:
          `⚠️ <b>سیگناڵ هەڵوەشایەوە (شکاری خێرا)</b>\n` +
          `• بڕیار: <b>${sig.side === "BUY" ? "کڕینی خێرا BUY" : "فرۆشتنی خێرا SELL"}</b>\n` +
          `• کاتی سیگناڵ: <b>${sig.time}</b> → کاتی هەڵوەشانەوە: <b>${timeStr}</b>\n` +
          `• داغڵبوون: <b>$${sig.entry.toFixed(2)}</b> | هەڵوەشانەوە: <b>$${sig.stopPrice.toFixed(2)}</b>\n` +
          `• داخستنی کاندڵی 15m: <b>$${last15Close.toFixed(2)}</b>`
      });
    }
  }

  // 2. Open new Fast Scalp signal
  if (evalRes.side && !isCoolingDown(state.signals, evalRes.side, spot)) {
    const target = evalRes.side === "BUY" ? +(spot + TARGET_OZ).toFixed(2) : +(spot - TARGET_OZ).toFixed(2);
    const stopPrice = evalRes.side === "BUY" ? +(spot - evalRes.stopBuf).toFixed(2) : +(spot + evalRes.stopBuf).toFixed(2);
    const sig = {
      id: Date.now(),
      time: timeStr,
      side: evalRes.side,
      pct: evalRes.pct,
      entry: spot,
      target,
      stopPrice,
      profitLabel: "+$5/kg (+$0.16/oz)",
      setupKu: evalRes.setupKu,
      candleKu: evalRes.pat5.nameKu,
      status: "PENDING",
      hitTime: null,
      cancelTime: null,
      telegramMessageId: null
    };
    state.signals.unshift(sig);
    pendingAlerts.push({
      sigRef: sig,
      text:
        `⚡️ <b>سیگناڵی مامەڵەی خێرا (${evalRes.pct}%)</b>\n` +
        `• کاتی سیگناڵ: <b>${timeStr}</b> (${today})\n` +
        `• بڕیار: <b>${sig.side === "BUY" ? "کڕینی خێرا BUY" : "فرۆشتنی خێرا SELL"}</b>\n` +
        `• ژمارەی ئۆنس: <b>$${spot.toFixed(2)}</b> ($${Math.round(spot * KG_FACTOR).toLocaleString()}/kg)\n` +
        `• ئامانجی ئۆنس: <b>$${target.toFixed(2)}</b> (+$0.16 / +$5/kg)\n` +
        `• هەڵوەشانەوە (15m): <b>$${stopPrice.toFixed(2)}</b>\n` +
        `• کاندڵ: <b>${evalRes.pat5.nameKu}</b>\n` +
        `• ${evalRes.setupKu}`
    });
  }

  // 3. Nightly Report (23:15–00:45 window so delayed GitHub Actions never miss it)
  if (hour === 23 && min >= 30 && state.lastReportDate !== today) {
    const st = calcStats(state.signals);
    await sendTelegramAlert(
      `📊 <b>ڕاپۆرتی شەوانەی شکاری خێرا (${today})</b>\n` +
      `سیگناڵ: <b>${st.total}</b> | ✓ پێکرا: <b>${st.hits}</b> | ✗ هەڵوەشاوە: <b>${st.cancelled}</b> | ⏳ کراوە: <b>${st.pending}</b> | Win Rate: <b>${st.winRate}%</b>`
    );
    state.lastReportDate = today;
  }

  for (const a of pendingAlerts) {
    const mid = await sendTelegramAlert(a.text, a.replyTo || null);
    if (a.sigRef && mid) a.sigRef.telegramMessageId = mid;
  }

  state.lastChecked = `${today} ${timeStr} (سلێمانی)`;
  state.snapshot = {
    spot,
    spotKg: Math.round(spot * KG_FACTOR),
    updatedAt: `${today} ${timeStr}`,
    pat5: evalRes.pat5,
    pat15: evalRes.pat15,
    rsi5: evalRes.rsi5,
    rsi15: evalRes.rsi15,
    atr15: evalRes.atr15,
    ema9_5: evalRes.ema9_5,
    ema21_5: evalRes.ema21_5,
    reasonKu: evalRes.reasonKu
  };

  fs.mkdirSync(path.dirname(JOURNAL_PATH), { recursive: true });
  fs.writeFileSync(JOURNAL_PATH, JSON.stringify(state, null, 2), "utf-8");
  return state;
}

runMonitorCycle()
  .then(() => { console.log("Fast Scalp cycle done."); process.exit(0); })
  .catch(err => { console.error(err); process.exit(1); });
