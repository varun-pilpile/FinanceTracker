const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasSandbox } = require('./helpers/gas-sandbox');

test('computes Net Worth, Liquid vs Non-Liquid split, and Goal Saved vs Remaining', () => {
  const { ctx } = createGasSandbox();
  ctx.setupFinanceTracker();

  const accounts = [
    {
      AccountKey: 'HDFC-XX4321',
      Institution: 'HDFC Bank',
      AccountType: 'Savings / Bank',
      IncludeInCashBalance: true,
      LatestBalance: 150000,
      LinkedGoal: 'Emergency Fund'
    },
    {
      AccountKey: 'ICICI-CC-7744',
      Institution: 'ICICI Bank',
      AccountType: 'Credit Card',
      IncludeInCashBalance: false,
      LatestBalance: 90000, // credit limit, must NOT count in cash or net worth
      LinkedGoal: ''
    }
  ];

  const holdings = [
    {
      HoldingId: 'H1',
      Name: 'Parag Parikh Flexi Cap',
      AssetClass: 'Equity Mutual Fund',
      Liquidity: 'Liquid',
      GoalName: 'Retirement',
      InvestedAmount: 200000,
      CurrentValue: 260000
    },
    {
      HoldingId: 'H2',
      Name: 'HDFC Liquid Fund',
      AssetClass: 'Liquid Mutual Fund',
      Liquidity: 'Liquid',
      GoalName: 'Emergency Fund',
      InvestedAmount: 100000,
      CurrentValue: 110000
    },
    {
      HoldingId: 'H3',
      Name: 'PPF Account',
      AssetClass: 'PPF',
      Liquidity: 'Non-Liquid',
      GoalName: 'Retirement',
      InvestedAmount: 300000,
      CurrentValue: 380000
    }
  ];

  const goals = [
    { GoalId: 'G1', GoalName: 'Emergency Fund', TargetAmount: 300000, TargetDate: '2027-06-01', Priority: 'High' },
    { GoalId: 'G2', GoalName: 'Retirement', TargetAmount: 5000000, TargetDate: '2045-01-01', Priority: 'High' }
  ];

  const summary = ctx.computeInvestmentSummary(accounts, holdings, goals, 50000);

  // Cash 150k + Liquid Inv 370k + Non-Liquid Inv 380k - Liabilities 50k = 850k
  assert.equal(summary.cashBalance, 150000);
  assert.equal(summary.liquidInvestments, 370000);
  assert.equal(summary.nonLiquidInvestments, 380000);
  assert.equal(summary.totalLiquidAssets, 520000);
  assert.equal(summary.totalNonLiquidAssets, 380000);
  assert.equal(summary.totalNetWorth, 850000);

  const efGoal = summary.goals.find(g => g.GoalName === 'Emergency Fund');
  // 150k HDFC Savings + 110k Liquid Fund = 260k saved, 40k remaining
  assert.equal(efGoal.SavedAmount, 260000);
  assert.equal(efGoal.RemainingAmount, 40000);
  assert.equal(efGoal.ProgressPct, 86.67);

  const retGoal = summary.goals.find(g => g.GoalName === 'Retirement');
  assert.equal(retGoal.SavedAmount, 640000);
  assert.equal(retGoal.RemainingAmount, 4360000);
});

test('classifies benchmark performance with Green for Beating/Matching and Red for Underperforming', () => {
  const { ctx } = createGasSandbox();

  const beating = ctx.classifyBenchmarkPerformance(18.45, 12.10);
  assert.equal(beating.status, 'Beating');
  assert.equal(beating.highlightColor, 'green');
  assert.equal(beating.alphaPct, 6.35);

  const matching = ctx.classifyBenchmarkPerformance(12.104, 12.101);
  assert.equal(matching.status, 'Matching');
  assert.equal(matching.highlightColor, 'green');
  assert.equal(matching.alphaPct, 0);

  const lagging = ctx.classifyBenchmarkPerformance(9.20, 14.50);
  assert.equal(lagging.status, 'Underperforming');
  assert.equal(lagging.highlightColor, 'red');
  assert.equal(lagging.alphaPct, -5.3);

  const nonMarket = ctx.classifyBenchmarkPerformance('', 12.0);
  assert.equal(nonMarket.status, 'N/A');
  assert.equal(nonMarket.highlightColor, 'none');
});

test('evaluates Mutual Funds and Shares against manual benchmark using mock AMFI & Yahoo APIs', () => {
  const mockFetch = (url) => {
    if (url.includes('api.mfapi.in/mf/122639')) {
      // Parag Parikh-like winner (+25% over period)
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({
          meta: { scheme_name: 'Winner Flexi Cap Direct' },
          data: [
            { date: '27-11-2026', nav: '125.00' },
            { date: '01-06-2026', nav: '112.00' },
            { date: '27-11-2025', nav: '100.00' }
          ]
        })
      };
    }
    if (url.includes('query1.finance.yahoo.com/v8/finance/chart/LAGGARD.NS')) {
      // Share (+5% over period)
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({
          chart: {
            result: [{
              meta: { symbol: 'LAGGARD.NS', shortName: 'Laggard Industries' },
              timestamp: [
                Math.floor(new Date('2025-11-27T10:00:00+05:30').getTime() / 1000),
                Math.floor(new Date('2026-06-01T10:00:00+05:30').getTime() / 1000),
                Math.floor(new Date('2026-11-27T10:00:00+05:30').getTime() / 1000)
              ],
              indicators: { quote: [{ close: [1000, 1020, 1050] }] }
            }]
          }
        })
      };
    }
    if (url.includes('query1.finance.yahoo.com/v8/finance/chart/%5ENSEI')) {
      // Nifty 50 (+15% over period)
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({
          chart: {
            result: [{
              meta: { symbol: '^NSEI', shortName: 'Nifty 50' },
              timestamp: [
                Math.floor(new Date('2025-11-27T10:00:00+05:30').getTime() / 1000),
                Math.floor(new Date('2026-05-29T10:00:00+05:30').getTime() / 1000), // slightly offset date tests carry-forward!
                Math.floor(new Date('2026-11-27T10:00:00+05:30').getTime() / 1000)
              ],
              indicators: { quote: [{ close: [20000, 21500, 23000] }] }
            }]
          }
        })
      };
    }
    return { getResponseCode: () => 404, getContentText: () => '{}' };
  };

  const { ctx } = createGasSandbox({ fetchHandler: mockFetch });
  ctx.setupFinanceTracker();
  const key = ctx.ensureAccessKey_();

  ctx.apiSaveGoal(key, { GoalName: 'Wealth Creation', TargetAmount: 1000000 });
  ctx.apiSaveHolding(key, {
    Name: 'Winner Flexi Cap Direct',
    AssetClass: 'Equity Mutual Fund',
    DataSource: 'amfi',
    TickerOrSchemeCode: '122639',
    GoalName: 'Wealth Creation',
    Units: 1000,
    InvestedAmount: 100000
  });
  ctx.apiSaveHolding(key, {
    Name: 'Laggard Industries',
    AssetClass: 'Indian Shares (NSE/BSE)',
    DataSource: 'yahoo',
    TickerOrSchemeCode: 'LAGGARD.NS',
    GoalName: 'Wealth Creation',
    Units: 50,
    InvestedAmount: 50000
  });

  const state = ctx.apiEvaluateAllHoldingsBenchmark(key, { benchmarkId: 'NIFTY50', range: '1y' });
  const mf = state.investments.holdings.find(h => h.Name === 'Winner Flexi Cap Direct');
  const stock = state.investments.holdings.find(h => h.Name === 'Laggard Industries');

  assert.equal(mf.AssetReturnPct, 25);
  assert.equal(mf.BenchmarkReturnPct, 15);
  assert.equal(mf.AlphaPct, 10);
  assert.equal(mf.BenchmarkStatus, 'Beating');
  assert.equal(mf.HighlightColor, 'green');
  assert.equal(mf.CurrentValue, 125000); // 1000 units * 125 NAV

  assert.equal(stock.AssetReturnPct, 5);
  assert.equal(stock.BenchmarkReturnPct, 15);
  assert.equal(stock.AlphaPct, -10);
  assert.equal(stock.BenchmarkStatus, 'Underperforming');
  assert.equal(stock.HighlightColor, 'red');
  assert.equal(stock.CurrentValue, 52500); // 50 units * 1050

  // Also test Web App doGet with valid key + fixed 7% benchmark comparison
  const htmlOut = ctx.doGet({ parameter: { page: 'categorize', key } });
  assert.equal(htmlOut.authorized, true);

  const fixedCmp = ctx.compareAssetVsBenchmark({
    assetSource: 'amfi',
    assetCode: '122639',
    benchmarkId: 'FD_7_PCT',
    range: '1y',
    investedAmount: 100000
  });
  assert.equal(fixedCmp.status, 'Beating');
  assert.equal(fixedCmp.highlightColor, 'green');
  assert.equal(fixedCmp.assetSimulatedValue, 125000);
  assert.ok(fixedCmp.benchmarkEquivalentValue > 106900 && fixedCmp.benchmarkEquivalentValue < 107100);
});
