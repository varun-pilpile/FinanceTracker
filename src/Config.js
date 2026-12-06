/**
 * Central configuration, constants, and shared formatting utilities for Finance Tracker.
 */

var APP_TIMEZONE = 'Asia/Kolkata';
var PROCESSED_GMAIL_LABEL = 'FinanceTracker/Processed';

var SHEET_NAMES = {
  OVERVIEW: 'Overview',
  SPENDING_DASHBOARD: 'Spending Dashboard',
  INVESTMENT_DASHBOARD: 'Investment Dashboard',
  TRANSACTIONS: 'Transactions',
  ACCOUNTS: 'Accounts',
  CATEGORY_RULES: 'CategoryRules',
  HOLDINGS: 'Holdings',
  GOALS: 'Goals',
  BENCHMARK_COMPARISON: 'BenchmarkComparison',
  BENCHMARK_CACHE: 'BenchmarkCache',
  SETTINGS: 'Settings'
};

var HEADERS = {
  TRANSACTIONS: [
    'TxId', 'TxDate', 'MonthKey', 'Amount', 'TxType', 'PaymentMode',
    'AccountKey', 'Merchant', 'Description', 'Category', 'Status',
    'MatchedRule', 'Note', 'GmailMessageId', 'DedupSignature',
    'CategorizedAt', 'NotifiedAt'
  ],
  ACCOUNTS: [
    'AccountKey', 'Institution', 'AccountType', 'IncludeInCashBalance',
    'LatestBalance', 'BalanceUpdatedAt', 'BalanceSourceSubject', 'LinkedGoal',
    'BalanceMode', 'ManualAnchorAt', 'TotalLimit'
  ],
  CATEGORY_RULES: [
    'RuleId', 'Pattern', 'MatchType', 'Category', 'TxTypeOverride',
    'Priority', 'CreatedFrom', 'HitCount', 'Active'
  ],
  HOLDINGS: [
    'HoldingId', 'Name', 'AssetClass', 'Liquidity', 'TickerOrSchemeCode',
    'DataSource', 'GoalName', 'Units', 'AvgCostPerUnit', 'InvestedAmount',
    'CurrentPrice', 'CurrentValue', 'PurchaseDate', 'BenchmarkCode',
    'AssetReturnPct', 'BenchmarkReturnPct', 'AlphaPct', 'BenchmarkStatus',
    'LastUpdated', 'Notes'
  ],
  GOALS: [
    'GoalId', 'GoalName', 'TargetAmount', 'TargetDate', 'Priority',
    'SavedAmount', 'RemainingAmount', 'ProgressPct', 'Status'
  ],
  BENCHMARK_COMPARISON: [
    'Date', 'AssetName', 'AssetNormalized', 'BenchmarkName',
    'BenchmarkNormalized', 'AssetRaw', 'BenchmarkRaw'
  ],
  BENCHMARK_CACHE: [
    'CacheKey', 'FetchedAt', 'SeriesJson'
  ],
  SETTINGS: [
    'SettingKey', 'SettingValue', 'Description'
  ]
};

var TX_STATUS = {
  PENDING: 'Pending Categorization',
  AUTO: 'Auto-Categorized',
  CATEGORIZED: 'Categorized'
};

var TX_TYPES = ['Debit', 'Credit', 'Transfer'];

var PAYMENT_MODES = ['UPI', 'Cash', 'Credit Card', 'Debit Card', 'NetBanking', 'ATM', 'Other'];

var DEFAULT_CATEGORIES = [
  'Food & Dining',
  'Groceries',
  'Transport & Fuel',
  'Shopping',
  'Bills & Utilities',
  'Rent & Housing',
  'Health & Medical',
  'Entertainment',
  'Travel',
  'Subscriptions',
  'Education',
  'Personal Care',
  'Gifts & Donations',
  'Transfer / CC Bill',
  'Investment Outflow',
  'Income',
  'Other'
];

var ASSET_CLASS_LIQUIDITY = {
  'Savings / Bank': 'Liquid',
  'Liquid Mutual Fund': 'Liquid',
  'Equity Mutual Fund': 'Liquid',
  'Indian Shares (NSE/BSE)': 'Liquid',
  'Debt Mutual Fund': 'Liquid',
  'Gold ETF / Sovereign Gold': 'Liquid',
  'Arbitrage Fund': 'Liquid',
  'Fixed Deposit (Liquid / Sweep)': 'Liquid',
  'PPF': 'Non-Liquid',
  'EPF': 'Non-Liquid',
  'NPS': 'Non-Liquid',
  'Fixed Deposit (Tax Saver / Locked)': 'Non-Liquid',
  'Real Estate': 'Non-Liquid',
  'Private Equity / ESOPs': 'Non-Liquid',
  'ULIP / Endowment': 'Non-Liquid'
};

var ASSET_CLASSES = Object.keys(ASSET_CLASS_LIQUIDITY);

var BENCHMARK_CATALOG = [
  { id: 'NIFTY50', name: 'Nifty 50', source: 'yahoo', symbol: '^NSEI', fallbackAmfiCode: '120716' },
  { id: 'SENSEX', name: 'BSE Sensex', source: 'yahoo', symbol: '^BSESN', fallbackAmfiCode: '119065' },
  { id: 'NIFTY_NEXT_50', name: 'Nifty Next 50', source: 'yahoo', symbol: '^NSMIDCP', fallbackAmfiCode: '120684' },
  { id: 'NIFTY_MIDCAP_150', name: 'Nifty Midcap 150 (Index Fund)', source: 'amfi', symbol: '147622' },
  { id: 'GOLD_ETF', name: 'Gold ETF (GOLDBEES)', source: 'yahoo', symbol: 'GOLDBEES.NS' },
  { id: 'FD_7_PCT', name: 'Fixed Deposit (7.0% p.a.)', source: 'fixed', ratePct: 7.0 },
  { id: 'TARGET_12_PCT', name: 'Target Hurdle (12.0% p.a.)', source: 'fixed', ratePct: 12.0 }
];

var SCRIPT_PROP_KEYS = {
  TELEGRAM_BOT_TOKEN: 'TELEGRAM_BOT_TOKEN',
  TELEGRAM_CHAT_ID: 'TELEGRAM_CHAT_ID',
  WEB_APP_URL: 'WEB_APP_URL',
  LAST_SYNC_AT: 'LAST_SYNC_AT',
  ACCESS_KEY: 'ACCESS_KEY'
};

var DEFAULT_SETTINGS = [
  {
    SettingKey: 'GMAIL_SEARCH_QUERY',
    SettingValue: '(debited OR debit OR credited OR spent OR paid OR withdrawn OR "UPI" OR "credit card" OR "debit card" OR "Avl Bal" OR "Available Balance") -in:spam -in:trash',
    Description: 'Gmail search query used to find bank, UPI, and card alert emails'
  },
  {
    SettingKey: 'INITIAL_LOOKBACK_DAYS',
    SettingValue: '30',
    Description: 'How many days back to search on initial sync'
  },
  {
    SettingKey: 'DEFAULT_BENCHMARK_ID',
    SettingValue: 'NIFTY50',
    Description: 'Default benchmark ID used for evaluating Mutual Funds and Shares'
  },
  {
    SettingKey: 'DEFAULT_BENCHMARK_RANGE',
    SettingValue: '1y',
    Description: 'Default timeframe (1m, 3m, 6m, 1y, 3y, 5y, max) for benchmark comparisons'
  },
  {
    SettingKey: 'LIABILITIES_AMOUNT',
    SettingValue: '0',
    Description: 'Optional total liabilities (loans / pending dues) subtracted from Net Worth'
  },
  {
    SettingKey: 'NOTIFY_WHEN_ZERO',
    SettingValue: 'false',
    Description: 'Send a Telegram confirmation even when 0 spendings need categorization'
  }
];

var DEFAULT_STARTER_RULES = [
  { RuleId: 'R001', Pattern: 'swiggy', MatchType: 'contains', Category: 'Food & Dining', TxTypeOverride: '', Priority: 90, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R002', Pattern: 'zomato', MatchType: 'contains', Category: 'Food & Dining', TxTypeOverride: '', Priority: 90, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R003', Pattern: 'starbucks', MatchType: 'contains', Category: 'Food & Dining', TxTypeOverride: '', Priority: 85, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R004', Pattern: 'blinkit', MatchType: 'contains', Category: 'Groceries', TxTypeOverride: '', Priority: 90, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R005', Pattern: 'zepto', MatchType: 'contains', Category: 'Groceries', TxTypeOverride: '', Priority: 90, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R006', Pattern: 'bigbasket', MatchType: 'contains', Category: 'Groceries', TxTypeOverride: '', Priority: 90, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R007', Pattern: 'dmart', MatchType: 'contains', Category: 'Groceries', TxTypeOverride: '', Priority: 90, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R008', Pattern: 'uber', MatchType: 'contains', Category: 'Transport & Fuel', TxTypeOverride: '', Priority: 85, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R009', Pattern: 'ola', MatchType: 'contains', Category: 'Transport & Fuel', TxTypeOverride: '', Priority: 80, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R010', Pattern: 'rapido', MatchType: 'contains', Category: 'Transport & Fuel', TxTypeOverride: '', Priority: 85, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R011', Pattern: 'irctc', MatchType: 'contains', Category: 'Travel', TxTypeOverride: '', Priority: 85, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R012', Pattern: 'indigo', MatchType: 'contains', Category: 'Travel', TxTypeOverride: '', Priority: 80, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R013', Pattern: 'amazon', MatchType: 'contains', Category: 'Shopping', TxTypeOverride: '', Priority: 80, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R014', Pattern: 'flipkart', MatchType: 'contains', Category: 'Shopping', TxTypeOverride: '', Priority: 80, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R015', Pattern: 'myntra', MatchType: 'contains', Category: 'Shopping', TxTypeOverride: '', Priority: 85, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R016', Pattern: 'airtel', MatchType: 'contains', Category: 'Bills & Utilities', TxTypeOverride: '', Priority: 85, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R017', Pattern: 'jio', MatchType: 'contains', Category: 'Bills & Utilities', TxTypeOverride: '', Priority: 85, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R018', Pattern: 'bescom', MatchType: 'contains', Category: 'Bills & Utilities', TxTypeOverride: '', Priority: 90, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R019', Pattern: 'netflix', MatchType: 'contains', Category: 'Subscriptions', TxTypeOverride: '', Priority: 90, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R020', Pattern: 'spotify', MatchType: 'contains', Category: 'Subscriptions', TxTypeOverride: '', Priority: 90, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R021', Pattern: 'apollo', MatchType: 'contains', Category: 'Health & Medical', TxTypeOverride: '', Priority: 85, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R022', Pattern: 'pharmeasy', MatchType: 'contains', Category: 'Health & Medical', TxTypeOverride: '', Priority: 85, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R023', Pattern: '1mg', MatchType: 'contains', Category: 'Health & Medical', TxTypeOverride: '', Priority: 85, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R024', Pattern: 'zerodha', MatchType: 'contains', Category: 'Investment Outflow', TxTypeOverride: 'Transfer', Priority: 90, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R025', Pattern: 'groww', MatchType: 'contains', Category: 'Investment Outflow', TxTypeOverride: 'Transfer', Priority: 90, CreatedFrom: 'starter', HitCount: 0, Active: true },
  { RuleId: 'R026', Pattern: 'kuvera', MatchType: 'contains', Category: 'Investment Outflow', TxTypeOverride: 'Transfer', Priority: 90, CreatedFrom: 'starter', HitCount: 0, Active: true }
];

/**
 * Formats a Date into YYYY-MM-DD in Asia/Kolkata timezone.
 */
function formatIstDate(dateInput) {
  var d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(d.getTime())) return '';
  return Utilities.formatDate(d, APP_TIMEZONE, 'yyyy-MM-dd');
}

/**
 * Formats a Date into YYYY-MM in Asia/Kolkata timezone.
 */
function formatIstMonthKey(dateInput) {
  var d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(d.getTime())) return '';
  return Utilities.formatDate(d, APP_TIMEZONE, 'yyyy-MM');
}

/**
 * Formats a Date into ISO-like IST timestamp string (yyyy-MM-dd HH:mm:ss).
 */
function formatIstDateTime(dateInput) {
  var d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(d.getTime())) return '';
  return Utilities.formatDate(d, APP_TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
}

/**
 * Rounds a number to 2 decimal places safely.
 */
function round2(value) {
  var n = Number(value);
  if (!isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Parses numeric input that may include INR commas or currency symbols.
 */
function parseAmountNumber(value) {
  if (typeof value === 'number') return isFinite(value) ? value : 0;
  if (value === null || value === undefined || value === '') return 0;
  var cleaned = String(value).replace(/[₹,\s]/g, '').replace(/^(?:Rs\.?|INR)/i, '');
  var num = parseFloat(cleaned);
  return isFinite(num) ? num : 0;
}

/**
 * Formats a number in Indian Rupee grouping (e.g. ₹1,24,500.00).
 */
function formatInr(value) {
  var num = Number(value) || 0;
  var sign = num < 0 ? '-' : '';
  var abs = Math.abs(num);
  var formatted = abs.toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  return sign + '₹' + formatted;
}

/**
 * Generates a short unique ID with a prefix.
 */
function generateId(prefix) {
  return (prefix || 'ID') + '-' + Utilities.getUuid().slice(0, 8).toUpperCase();
}
