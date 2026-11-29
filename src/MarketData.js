/**
 * Free market data connectors for Indian Mutual Funds (AMFI via api.mfapi.in),
 * NSE/BSE Shares & Indices (Yahoo Finance Chart API), and fixed-rate benchmarks.
 */

function parseAmfiDateToIso(ddmmyyyy) {
  var parts = String(ddmmyyyy || '').split('-');
  if (parts.length !== 3) return '';
  return parts[2] + '-' + parts[1] + '-' + parts[0];
}

function getCacheValueSafe(key) {
  try {
    var cache = CacheService.getScriptCache();
    var raw = cache.get(key);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    return null;
  }
}

function setCacheValueSafe(key, obj, ttlSeconds) {
  try {
    var raw = JSON.stringify(obj);
    if (raw.length < 95000) {
      CacheService.getScriptCache().put(key, raw, ttlSeconds || 21600);
    }
  } catch (err) {
    // Ignore cache overflow silently
  }
}

function searchMutualFunds(query) {
  var q = String(query || '').trim();
  if (q.length < 2) return [];
  var url = 'https://api.mfapi.in/mf/search?q=' + encodeURIComponent(q);
  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (res.getResponseCode() < 200 || res.getResponseCode() >= 300) {
    return [];
  }
  var data = JSON.parse(res.getContentText() || '[]');
  return (Array.isArray(data) ? data : []).slice(0, 20).map(function(item) {
    return {
      schemeCode: String(item.schemeCode),
      schemeName: String(item.schemeName || '')
    };
  });
}

function fetchMutualFundHistory(schemeCode) {
  var code = String(schemeCode || '').trim();
  if (!code) return { name: '', points: [] };

  var cacheKey = 'amfi_' + code;
  var cached = getCacheValueSafe(cacheKey);
  if (cached && cached.points && cached.points.length > 0) {
    return cached;
  }

  var url = 'https://api.mfapi.in/mf/' + encodeURIComponent(code);
  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (res.getResponseCode() < 200 || res.getResponseCode() >= 300) {
    throw new Error('Failed to fetch AMFI data for scheme ' + code);
  }
  var json = JSON.parse(res.getContentText() || '{}');
  var rows = Array.isArray(json.data) ? json.data : [];

  var points = [];
  for (var i = 0; i < rows.length; i++) {
    var iso = parseAmfiDateToIso(rows[i].date);
    var nav = parseFloat(rows[i].nav);
    if (iso && isFinite(nav) && nav > 0) {
      points.push({ date: iso, close: nav });
    }
  }
  points.sort(function(a, b) {
    return a.date.localeCompare(b.date);
  });

  // Trim to last ~2000 trading days (~8 years) to stay well within CacheService 100KB limit
  if (points.length > 2000) {
    points = points.slice(points.length - 2000);
  }

  var result = {
    name: json.meta && json.meta.scheme_name ? json.meta.scheme_name : 'MF ' + code,
    points: points
  };
  setCacheValueSafe(cacheKey, result, 21600);
  return result;
}

function fetchYahooHistory(symbol, range) {
  var sym = String(symbol || '').trim();
  if (!sym) return { name: '', points: [] };
  var rng = String(range || '5y').toLowerCase();
  if (rng === 'since_buy') rng = '5y';
  if (['1m', '3m', '6m', '1y', '3y', '5y', 'max'].indexOf(rng) === -1) {
    rng = '5y';
  }
  var yahooRangeMap = {
    '1m': '1mo',
    '3m': '3mo',
    '6m': '6mo',
    '1y': '1y',
    '3y': '3y',
    '5y': '5y',
    'max': '10y'
  };
  var yRange = yahooRangeMap[rng] || '5y';

  var cacheKey = 'yf_' + sym + '_' + yRange;
  var cached = getCacheValueSafe(cacheKey);
  if (cached && cached.points && cached.points.length > 0) {
    return cached;
  }

  var url = 'https://query1.finance.yahoo.com/v8/finance/chart/' +
    encodeURIComponent(sym) + '?range=' + encodeURIComponent(yRange) + '&interval=1d';
  var res = UrlFetchApp.fetch(url, {
    muteHttpExceptions: true,
    headers: { 'User-Agent': 'Mozilla/5.0' }
  });
  if (res.getResponseCode() < 200 || res.getResponseCode() >= 300) {
    throw new Error('Failed to fetch Yahoo Finance data for ' + sym + ' (' + res.getResponseCode() + ')');
  }

  var json = JSON.parse(res.getContentText() || '{}');
  var chartRes = json.chart && json.chart.result && json.chart.result[0];
  if (!chartRes || !Array.isArray(chartRes.timestamp)) {
    return { name: sym, points: [] };
  }

  var timestamps = chartRes.timestamp;
  var quote = chartRes.indicators && chartRes.indicators.quote && chartRes.indicators.quote[0] ? chartRes.indicators.quote[0] : {};
  var adj = chartRes.indicators && chartRes.indicators.adjclose && chartRes.indicators.adjclose[0] ? chartRes.indicators.adjclose[0].adjclose : null;
  var closes = adj && adj.length === timestamps.length ? adj : (quote.close || []);

  var byDate = {};
  for (var i = 0; i < timestamps.length; i++) {
    var val = Number(closes[i]);
    if (!isFinite(val) || val <= 0) continue;
    var isoDate = formatIstDate(new Date(timestamps[i] * 1000));
    byDate[isoDate] = val;
  }

  var points = Object.keys(byDate).sort().map(function(d) {
    return { date: d, close: byDate[d] };
  });

  var meta = chartRes.meta || {};
  var result = {
    name: meta.shortName || meta.symbol || sym,
    points: points
  };
  setCacheValueSafe(cacheKey, result, 14400);
  return result;
}

function buildFixedRateSeries(dates, annualRatePct, name) {
  if (!dates || dates.length === 0) return { name: name || 'Fixed Rate', points: [] };
  var startMs = new Date(dates[0] + 'T00:00:00Z').getTime();
  var rate = Number(annualRatePct) || 7.0;
  var points = dates.map(function(d) {
    var ms = new Date(d + 'T00:00:00Z').getTime();
    var days = Math.max(0, (ms - startMs) / 86400000);
    var val = 100 * Math.pow(1 + rate / 100, days / 365.25);
    return { date: d, close: val };
  });
  return { name: name || (rate.toFixed(1) + '% p.a.'), points: points };
}

/**
 * Resolves either a built-in BENCHMARK_CATALOG ID or a manual/custom input
 * (e.g., "amfi:120716", "yahoo:^CNXIT", "fixed:8.5", "120716", "NIFTYBEES.NS").
 */
function resolveBenchmarkDescriptor(benchmarkInput) {
  var raw = String(benchmarkInput || 'NIFTY50').trim();
  var upper = raw.toUpperCase();

  for (var i = 0; i < BENCHMARK_CATALOG.length; i++) {
    if (BENCHMARK_CATALOG[i].id === upper || BENCHMARK_CATALOG[i].name.toUpperCase() === upper) {
      return BENCHMARK_CATALOG[i];
    }
  }

  if (/^amfi:/i.test(raw)) {
    var code = raw.slice(5).trim();
    return { id: raw, name: 'AMFI ' + code, source: 'amfi', symbol: code };
  }
  if (/^yahoo:/i.test(raw)) {
    var sym = raw.slice(6).trim();
    return { id: raw, name: sym, source: 'yahoo', symbol: sym };
  }
  if (/^fixed:/i.test(raw)) {
    var pct = parseFloat(raw.slice(6).trim()) || 7.0;
    return { id: raw, name: 'Fixed ' + pct + '% p.a.', source: 'fixed', ratePct: pct };
  }
  if (/^\d{5,7}$/.test(raw)) {
    return { id: raw, name: 'AMFI ' + raw, source: 'amfi', symbol: raw };
  }
  return { id: raw, name: raw, source: 'yahoo', symbol: raw };
}

function fetchMarketSeries(source, code, range, fallbackAmfiCode) {
  var src = String(source || '').toLowerCase();
  if (src === 'amfi') {
    return fetchMutualFundHistory(code);
  }
  if (src === 'yahoo') {
    try {
      var res = fetchYahooHistory(code, range);
      if (res && res.points && res.points.length >= 2) {
        return res;
      }
    } catch (err) {
      if (!fallbackAmfiCode) throw err;
    }
    if (fallbackAmfiCode) {
      return fetchMutualFundHistory(fallbackAmfiCode);
    }
  }
  return { name: code, points: [] };
}

function computeRangeStartDate(endDateIso, range, customStartDate) {
  var r = String(range || '1y').toLowerCase();
  if (r === 'since_buy' && customStartDate) {
    return String(customStartDate).slice(0, 10);
  }
  if (r === 'max') return '1900-01-01';

  var end = new Date(endDateIso + 'T00:00:00Z');
  if (isNaN(end.getTime())) end = new Date();

  if (r === '1m') end.setUTCMonth(end.getUTCMonth() - 1);
  else if (r === '3m') end.setUTCMonth(end.getUTCMonth() - 3);
  else if (r === '6m') end.setUTCMonth(end.getUTCMonth() - 6);
  else if (r === '1y') end.setUTCFullYear(end.getUTCFullYear() - 1);
  else if (r === '3y') end.setUTCFullYear(end.getUTCFullYear() - 3);
  else if (r === '5y') end.setUTCFullYear(end.getUTCFullYear() - 5);
  else end.setUTCFullYear(end.getUTCFullYear() - 1);

  return end.toISOString().slice(0, 10);
}
