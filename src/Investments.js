/**
 * Investment net worth, Liquid vs Non-Liquid classification, Goal tracking,
 * and Benchmark performance comparison with Red/Green highlighting classification.
 */

function resolveLiquidity(holding) {
  var explicit = String(holding.Liquidity || '').trim();
  if (explicit === 'Liquid' || explicit === 'Non-Liquid') return explicit;
  return ASSET_CLASS_LIQUIDITY[holding.AssetClass] || 'Liquid';
}

/**
 * Classifies asset performance vs benchmark:
 * - Beating (assetReturnPct > benchmarkReturnPct) -> 'green'
 * - Matching (assetReturnPct === benchmarkReturnPct rounded to 2 decimals) -> 'green'
 * - Underperforming (assetReturnPct < benchmarkReturnPct) -> 'red'
 */
function classifyBenchmarkPerformance(assetReturnPct, benchmarkReturnPct) {
  if (
    assetReturnPct === null || assetReturnPct === undefined || assetReturnPct === '' ||
    benchmarkReturnPct === null || benchmarkReturnPct === undefined || benchmarkReturnPct === ''
  ) {
    return { alphaPct: null, status: 'N/A', highlightColor: 'none' };
  }
  var a = Number(assetReturnPct);
  var b = Number(benchmarkReturnPct);
  if (!isFinite(a) || !isFinite(b)) {
    return { alphaPct: null, status: 'N/A', highlightColor: 'none' };
  }

  var aRounded = round2(a);
  var bRounded = round2(b);
  var alpha = round2(aRounded - bRounded);

  if (alpha > 0) {
    return { alphaPct: alpha, status: 'Beating', highlightColor: 'green' };
  }
  if (alpha === 0) {
    return { alphaPct: 0, status: 'Matching', highlightColor: 'green' };
  }
  return { alphaPct: alpha, status: 'Underperforming', highlightColor: 'red' };
}

/**
 * Computes total net worth, Liquid vs Non-Liquid breakdown, and Goal-wise saved vs remaining.
 */
function computeInvestmentSummary(accounts, holdings, goals, liabilitiesAmount) {
  var cashBalance = 0;
  var cashByGoal = {};

  (accounts || []).forEach(function(acct) {
    var includeCash = acct.IncludeInCashBalance === true || String(acct.IncludeInCashBalance).toUpperCase() === 'TRUE';
    var bal = acct.LatestBalance !== '' && acct.LatestBalance !== null && acct.LatestBalance !== undefined
      ? parseAmountNumber(acct.LatestBalance)
      : 0;
    if (includeCash && bal > 0) {
      cashBalance += bal;
    }
    var linkedGoal = String(acct.LinkedGoal || '').trim();
    if (linkedGoal && bal > 0) {
      cashByGoal[linkedGoal] = (cashByGoal[linkedGoal] || 0) + bal;
    }
  });

  var liquidInvestments = 0;
  var nonLiquidInvestments = 0;
  var totalInvested = 0;
  var holdingsByGoal = {};

  var enrichedHoldings = (holdings || []).map(function(h) {
    var liquidity = resolveLiquidity(h);
    var units = parseAmountNumber(h.Units);
    var curPrice = parseAmountNumber(h.CurrentPrice);
    var invAmt = parseAmountNumber(h.InvestedAmount);
    var curVal = parseAmountNumber(h.CurrentValue);

    if (!(curVal > 0)) {
      curVal = units > 0 && curPrice > 0 ? round2(units * curPrice) : invAmt;
    }
    if (liquidity === 'Liquid') liquidInvestments += curVal;
    else nonLiquidInvestments += curVal;
    totalInvested += invAmt;

    var gName = String(h.GoalName || '').trim();
    if (gName) {
      holdingsByGoal[gName] = (holdingsByGoal[gName] || 0) + curVal;
    }

    var perf = classifyBenchmarkPerformance(h.AssetReturnPct, h.BenchmarkReturnPct);
    var copy = {};
    Object.keys(h).forEach(function(k) { copy[k] = h[k]; });
    copy.Liquidity = liquidity;
    copy.CurrentValue = round2(curVal);
    copy.InvestedAmount = round2(invAmt);
    copy.BenchmarkStatus = perf.status !== 'N/A' ? perf.status : (h.BenchmarkStatus || 'N/A');
    copy.HighlightColor = copy.BenchmarkStatus === 'Beating' || copy.BenchmarkStatus === 'Matching'
      ? 'green'
      : (copy.BenchmarkStatus === 'Underperforming' ? 'red' : 'none');
    return copy;
  });

  var liabilities = Math.max(0, parseAmountNumber(liabilitiesAmount));
  var totalInvestments = round2(liquidInvestments + nonLiquidInvestments);
  var totalLiquid = round2(cashBalance + liquidInvestments);
  var totalNonLiquid = round2(nonLiquidInvestments);
  var totalNetWorth = round2(cashBalance + totalInvestments - liabilities);
  var totalAssetsGross = totalLiquid + totalNonLiquid;

  var goalSummaries = (goals || []).map(function(g) {
    var name = String(g.GoalName || '').trim();
    var target = Math.max(0, parseAmountNumber(g.TargetAmount));
    var saved = round2((holdingsByGoal[name] || 0) + (cashByGoal[name] || 0));
    var remaining = round2(Math.max(0, target - saved));
    var progressPct = target > 0 ? round2((saved / target) * 100) : 0;
    var status = saved >= target && target > 0 ? 'Achieved' : 'In Progress';

    return {
      GoalId: g.GoalId,
      GoalName: name,
      TargetAmount: target,
      TargetDate: g.TargetDate || '',
      Priority: g.Priority || 'Medium',
      SavedAmount: saved,
      RemainingAmount: remaining,
      ProgressPct: progressPct,
      Status: status,
      _rowNumber: g._rowNumber
    };
  });

  return {
    cashBalance: round2(cashBalance),
    liquidInvestments: round2(liquidInvestments),
    nonLiquidInvestments: round2(nonLiquidInvestments),
    totalInvestments: totalInvestments,
    totalInvested: round2(totalInvested),
    totalLiquidAssets: totalLiquid,
    totalNonLiquidAssets: totalNonLiquid,
    liquidPct: totalAssetsGross > 0 ? round2((totalLiquid / totalAssetsGross) * 100) : 0,
    nonLiquidPct: totalAssetsGross > 0 ? round2((totalNonLiquid / totalAssetsGross) * 100) : 0,
    liabilities: round2(liabilities),
    totalNetWorth: totalNetWorth,
    holdings: enrichedHoldings,
    goals: goalSummaries
  };
}

/**
 * Aligns asset and benchmark time series on asset dates using latest benchmark close <= date,
 * computes Base-100 curves, returns, CAGR, Alpha, and Green/Red status.
 */
function alignAndCompareSeries(assetPoints, benchmarkPoints, options) {
  options = options || {};
  if (!assetPoints || assetPoints.length < 2) {
    throw new Error('Insufficient historical data points for selected asset.');
  }

  var lastDate = assetPoints[assetPoints.length - 1].date;
  var startDate = computeRangeStartDate(lastDate, options.range || '1y', options.customStartDate);

  var filteredAsset = assetPoints.filter(function(p) {
    return p.date >= startDate && p.date <= lastDate;
  });
  if (filteredAsset.length < 2) {
    filteredAsset = assetPoints;
  }

  var benchSorted = (benchmarkPoints || []).slice().sort(function(a, b) {
    return a.date.localeCompare(b.date);
  });
  if (benchSorted.length < 2) {
    throw new Error('Insufficient historical data points for selected benchmark.');
  }

  // Advance start to the first date where benchmark data also exists
  var firstBenchDate = benchSorted[0].date;
  filteredAsset = filteredAsset.filter(function(p) {
    return p.date >= firstBenchDate;
  });
  if (filteredAsset.length < 2) {
    throw new Error('No overlapping date range between asset and selected benchmark.');
  }

  var bIdx = 0;
  var aligned = [];
  for (var i = 0; i < filteredAsset.length; i++) {
    var aPt = filteredAsset[i];
    while (bIdx + 1 < benchSorted.length && benchSorted[bIdx + 1].date <= aPt.date) {
      bIdx++;
    }
    var bPt = benchSorted[bIdx];
    if (bPt && bPt.date <= aPt.date) {
      aligned.push({
        date: aPt.date,
        assetRaw: aPt.close,
        benchmarkRaw: bPt.close
      });
    }
  }

  if (aligned.length < 2) {
    throw new Error('Could not align asset and benchmark series.');
  }

  var baseAsset = aligned[0].assetRaw;
  var baseBench = aligned[0].benchmarkRaw;
  var endAsset = aligned[aligned.length - 1].assetRaw;
  var endBench = aligned[aligned.length - 1].benchmarkRaw;

  var dates = [];
  var assetSeries = [];
  var benchmarkSeries = [];
  var rawAssetSeries = [];
  var rawBenchmarkSeries = [];

  aligned.forEach(function(pt) {
    dates.push(pt.date);
    assetSeries.push(round2((pt.assetRaw / baseAsset) * 100));
    benchmarkSeries.push(round2((pt.benchmarkRaw / baseBench) * 100));
    rawAssetSeries.push(round2(pt.assetRaw));
    rawBenchmarkSeries.push(round2(pt.benchmarkRaw));
  });

  var assetReturnPct = round2(((endAsset / baseAsset) - 1) * 100);
  var benchmarkReturnPct = round2(((endBench / baseBench) - 1) * 100);
  var perf = classifyBenchmarkPerformance(assetReturnPct, benchmarkReturnPct);

  var startMs = new Date(aligned[0].date + 'T00:00:00Z').getTime();
  var endMs = new Date(aligned[aligned.length - 1].date + 'T00:00:00Z').getTime();
  var days = Math.max(1, (endMs - startMs) / 86400000);

  var assetCagrPct = days >= 365
    ? round2((Math.pow(endAsset / baseAsset, 365.25 / days) - 1) * 100)
    : null;
  var benchmarkCagrPct = days >= 365
    ? round2((Math.pow(endBench / baseBench, 365.25 / days) - 1) * 100)
    : null;

  var investedAmount = parseAmountNumber(options.investedAmount);
  var assetSimulatedValue = investedAmount > 0 ? round2(investedAmount * (1 + assetReturnPct / 100)) : null;
  var benchmarkEquivalentValue = investedAmount > 0 ? round2(investedAmount * (1 + benchmarkReturnPct / 100)) : null;

  return {
    startDate: aligned[0].date,
    endDate: aligned[aligned.length - 1].date,
    days: Math.round(days),
    dates: dates,
    assetSeries: assetSeries,
    benchmarkSeries: benchmarkSeries,
    rawAssetSeries: rawAssetSeries,
    rawBenchmarkSeries: rawBenchmarkSeries,
    assetLatestPrice: round2(endAsset),
    benchmarkLatestPrice: round2(endBench),
    assetReturnPct: assetReturnPct,
    benchmarkReturnPct: benchmarkReturnPct,
    alphaPct: perf.alphaPct,
    status: perf.status,
    highlightColor: perf.highlightColor,
    assetCagrPct: assetCagrPct,
    benchmarkCagrPct: benchmarkCagrPct,
    assetSimulatedValue: assetSimulatedValue,
    benchmarkEquivalentValue: benchmarkEquivalentValue
  };
}

/**
 * Compares a Mutual Fund or Share against a manually selected benchmark,
 * optionally persisting the chart points to BenchmarkComparison tab.
 */
function compareAssetVsBenchmark(params) {
  var assetSource = String(params.assetSource || 'amfi').toLowerCase();
  var assetCode = String(params.assetCode || '').trim();
  var range = String(params.range || '1y').toLowerCase();
  var benchDesc = resolveBenchmarkDescriptor(params.benchmarkId || params.benchmarkCode || 'NIFTY50');

  var assetData = fetchMarketSeries(assetSource, assetCode, range === 'since_buy' ? '5y' : range);
  var benchData;
  if (benchDesc.source === 'fixed') {
    var dates = (assetData.points || []).map(function(p) { return p.date; });
    benchData = buildFixedRateSeries(dates, benchDesc.ratePct, benchDesc.name);
  } else {
    benchData = fetchMarketSeries(
      benchDesc.source,
      benchDesc.symbol,
      range === 'since_buy' ? '5y' : range,
      benchDesc.fallbackAmfiCode
    );
  }

  var comparison = alignAndCompareSeries(assetData.points, benchData.points, {
    range: range,
    customStartDate: params.customStartDate,
    investedAmount: params.investedAmount
  });

  comparison.assetName = params.assetName || assetData.name || assetCode;
  comparison.benchmarkName = benchDesc.name || benchData.name;
  comparison.benchmarkId = benchDesc.id;

  if (params.writeToSheet !== false) {
    var sheetRows = comparison.dates.map(function(d, idx) {
      return {
        Date: d,
        AssetName: comparison.assetName,
        AssetNormalized: comparison.assetSeries[idx],
        BenchmarkName: comparison.benchmarkName,
        BenchmarkNormalized: comparison.benchmarkSeries[idx],
        AssetRaw: comparison.rawAssetSeries[idx],
        BenchmarkRaw: comparison.rawBenchmarkSeries[idx]
      };
    });
    replaceSheetObjects(SHEET_NAMES.BENCHMARK_COMPARISON, HEADERS.BENCHMARK_COMPARISON, sheetRows);
  }

  return comparison;
}

/**
 * Evaluates all Mutual Fund and Share holdings against the manually selected benchmark
 * (or each holding's BenchmarkCode override), updating CurrentPrice, CurrentValue,
 * returns, Alpha, and Beating/Matching/Underperforming status for green/red highlighting.
 */
function evaluateHoldingsAgainstBenchmark(selectedBenchmarkId, range) {
  var settings = getSettingsMap();
  var fallbackBenchmark = selectedBenchmarkId || settings.DEFAULT_BENCHMARK_ID || 'NIFTY50';
  var evalRange = range || settings.DEFAULT_BENCHMARK_RANGE || '1y';

  var holdings = readSheetObjects(SHEET_NAMES.HOLDINGS, HEADERS.HOLDINGS);
  var nowStr = formatIstDateTime(new Date());
  var updatedCount = 0;

  var results = holdings.map(function(h) {
    var src = String(h.DataSource || '').toLowerCase();
    var code = String(h.TickerOrSchemeCode || '').trim();
    if ((src !== 'amfi' && src !== 'yahoo') || !code) {
      h.BenchmarkStatus = 'N/A';
      h.HighlightColor = 'none';
      return h;
    }

    var targetBenchmark = String(h.BenchmarkCode || '').trim() || fallbackBenchmark;
    try {
      var cmp = compareAssetVsBenchmark({
        assetSource: src,
        assetCode: code,
        assetName: h.Name,
        benchmarkId: targetBenchmark,
        range: evalRange,
        customStartDate: h.PurchaseDate,
        investedAmount: h.InvestedAmount,
        writeToSheet: false
      });

      var units = parseAmountNumber(h.Units);
      h.CurrentPrice = cmp.assetLatestPrice;
      if (units > 0) {
        h.CurrentValue = round2(units * cmp.assetLatestPrice);
      }
      h.AssetReturnPct = cmp.assetReturnPct;
      h.BenchmarkReturnPct = cmp.benchmarkReturnPct;
      h.AlphaPct = cmp.alphaPct;
      h.BenchmarkStatus = cmp.status;
      h.BenchmarkCode = cmp.benchmarkId;
      h.LastUpdated = nowStr;
      h.HighlightColor = cmp.highlightColor;

      if (h._rowNumber) {
        updateSheetRow(SHEET_NAMES.HOLDINGS, HEADERS.HOLDINGS, h._rowNumber, h);
      }
      updatedCount++;
    } catch (err) {
      h.BenchmarkStatus = h.BenchmarkStatus || 'N/A';
      h.HighlightColor = h.BenchmarkStatus === 'Beating' || h.BenchmarkStatus === 'Matching'
        ? 'green'
        : (h.BenchmarkStatus === 'Underperforming' ? 'red' : 'none');
    }
    return h;
  });

  // Update Goal calculated columns in Goals sheet
  syncGoalsCalculatedColumns_();

  // Sync selected benchmark label on Investment Dashboard if present
  var ss = getSpreadsheet();
  var invDash = ss.getSheetByName(SHEET_NAMES.INVESTMENT_DASHBOARD);
  if (invDash) {
    invDash.getRange('B2').setValue(fallbackBenchmark);
  }

  return {
    benchmarkId: fallbackBenchmark,
    range: evalRange,
    evaluatedCount: updatedCount,
    holdings: results
  };
}

function syncGoalsCalculatedColumns_() {
  var accounts = readSheetObjects(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS);
  var holdings = readSheetObjects(SHEET_NAMES.HOLDINGS, HEADERS.HOLDINGS);
  var goals = readSheetObjects(SHEET_NAMES.GOALS, HEADERS.GOALS);
  if (goals.length === 0) return;

  var summary = computeInvestmentSummary(accounts, holdings, goals, 0);
  summary.goals.forEach(function(g) {
    if (g._rowNumber) {
      updateSheetRow(SHEET_NAMES.GOALS, HEADERS.GOALS, g._rowNumber, {
        GoalId: g.GoalId,
        GoalName: g.GoalName,
        TargetAmount: g.TargetAmount,
        TargetDate: g.TargetDate,
        Priority: g.Priority,
        SavedAmount: g.SavedAmount,
        RemainingAmount: g.RemainingAmount,
        ProgressPct: g.ProgressPct / 100,
        Status: g.Status
      });
    }
  });
}

function refreshMarketPricesAndBenchmarks() {
  var ss = getSpreadsheet();
  var invDash = ss.getSheetByName(SHEET_NAMES.INVESTMENT_DASHBOARD);
  var dashBench = invDash ? String(invDash.getRange('B2').getValue() || '').trim() : '';
  var settings = getSettingsMap();
  return evaluateHoldingsAgainstBenchmark(
    dashBench || settings.DEFAULT_BENCHMARK_ID || 'NIFTY50',
    settings.DEFAULT_BENCHMARK_RANGE || '1y'
  );
}
