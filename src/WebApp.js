/**
 * Google Apps Script Web App entry points (doGet) and Access-Key-protected
 * google.script.run RPC endpoints for secure 1-tap mobile & desktop access.
 */

function buildUnlockHtml_(initialPage, hadInvalidKey, actionUrl) {
  var escapedUrl = String(actionUrl || '').replace(/"/g, '&quot;');
  var escapedPage = String(initialPage || 'overview').replace(/"/g, '&quot;');
  var errHtml = hadInvalidKey
    ? '<p style="color:#991b1b;background:#fee2e2;padding:8px 10px;border-radius:8px;font-size:13px;">Invalid access key. Check Finance Tracker &rarr; Open Web Dashboard Link in your Google Sheet.</p>'
    : '';
  return [
    '<!DOCTYPE html><html><head><meta charset="UTF-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    '<title>Unlock Finance Tracker</title>',
    '<style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:16px;}',
    '.card{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:22px;max-width:400px;width:100%;box-shadow:0 4px 16px rgba(15,23,42,0.06);}',
    'input{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;font-size:15px;margin:10px 0 12px;}',
    'button{width:100%;background:#2563eb;color:#fff;border:none;border-radius:8px;padding:11px;font-size:15px;font-weight:600;cursor:pointer;}',
    '.muted{color:#64748b;font-size:13px;margin:4px 0 0;}</style></head><body>',
    '<div class="card"><h2 style="margin:0 0 6px;">Finance Tracker</h2>',
    '<p class="muted">Enter your private 1-tap Access Key (or open via your Telegram link / Sheet menu).</p>',
    errHtml,
    '<form method="get" action="' + escapedUrl + '" target="_top">',
    '<input type="hidden" name="page" value="' + escapedPage + '">',
    '<input type="password" name="key" placeholder="Paste Access Key" required autofocus>',
    '<button type="submit">Unlock Dashboard</button></form></div></body></html>'
  ].join('');
}

function doGet(e) {
  ensureAccessKey_();
  var page = e && e.parameter && e.parameter.page ? String(e.parameter.page) : 'overview';
  var providedKey = e && e.parameter && e.parameter.key ? String(e.parameter.key).trim() : '';

  if (!isValidAccessKey_(providedKey)) {
    var baseUrl = getWebAppBaseUrl_();
    return HtmlService.createHtmlOutput(buildUnlockHtml_(page, Boolean(providedKey), baseUrl))
      .setTitle('Unlock Finance Tracker')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }

  var template = HtmlService.createTemplateFromFile('ui/Index');
  template.initialPage = page;
  template.accessKey = providedKey;
  return template
    .evaluate()
    .setTitle('Finance Tracker')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function include(filename) {
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

function sanitizeSettingsForClient_(settings) {
  return {
    GMAIL_SEARCH_QUERY: settings.GMAIL_SEARCH_QUERY || '',
    INITIAL_LOOKBACK_DAYS: settings.INITIAL_LOOKBACK_DAYS || '30',
    DEFAULT_BENCHMARK_ID: settings.DEFAULT_BENCHMARK_ID || 'NIFTY50',
    DEFAULT_BENCHMARK_RANGE: settings.DEFAULT_BENCHMARK_RANGE || '1y',
    LIABILITIES_AMOUNT: settings.LIABILITIES_AMOUNT || '0',
    NOTIFY_WHEN_ZERO: settings.NOTIFY_WHEN_ZERO || 'false',
    WEB_APP_URL: getWebAppBaseUrl_() || settings.WEB_APP_URL || '',
    ONE_TAP_URL: buildWebAppUrl_('overview', true),
    TELEGRAM_CHAT_ID: settings.TELEGRAM_CHAT_ID || '',
    hasTelegramToken: Boolean(settings.TELEGRAM_BOT_TOKEN),
    LAST_SYNC_AT: PropertiesService.getScriptProperties().getProperty(SCRIPT_PROP_KEYS.LAST_SYNC_AT) || ''
  };
}

function apiGetDashboardState(accessKey, monthKey) {
  requireAccessKey_(accessKey);
  reconcileSheetEdits();

  var settings = getSettingsMap();
  var transactions = readSheetObjects(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS);
  var rawAccounts = readSheetObjects(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS);
  var accounts = rawAccounts.map(function(acct) {
    if (isCreditCardAccount_(acct)) {
      var copy = {};
      Object.keys(acct).forEach(function(k) { copy[k] = acct[k]; });
      copy.CreditMetrics = computeCreditCardMetrics(acct);
      return copy;
    }
    return acct;
  });
  var holdings = readSheetObjects(SHEET_NAMES.HOLDINGS, HEADERS.HOLDINGS);
  var goals = readSheetObjects(SHEET_NAMES.GOALS, HEADERS.GOALS);
  var rules = readSheetObjects(SHEET_NAMES.CATEGORY_RULES, HEADERS.CATEGORY_RULES)
    .slice()
    .sort(function(a, b) {
      var pDiff = (Number(b.Priority) || 0) - (Number(a.Priority) || 0);
      return pDiff !== 0 ? pDiff : String(a.Pattern || '').localeCompare(String(b.Pattern || ''));
    });

  var currentMonth = monthKey || formatIstMonthKey(new Date());
  var monthSet = {};
  monthSet[currentMonth] = true;
  transactions.forEach(function(t) {
    if (t.MonthKey) monthSet[String(t.MonthKey)] = true;
  });
  var availableMonths = Object.keys(monthSet).sort().reverse();

  return JSON.parse(JSON.stringify({
    monthKey: currentMonth,
    availableMonths: availableMonths,
    categories: DEFAULT_CATEGORIES,
    paymentModes: PAYMENT_MODES,
    assetClasses: ASSET_CLASSES,
    assetClassLiquidity: ASSET_CLASS_LIQUIDITY,
    benchmarks: BENCHMARK_CATALOG,
    spending: computeMonthlySpendingSummary(transactions, currentMonth),
    pending: getPendingTransactionsList(),
    rules: rules,
    accounts: accounts,
    investments: computeInvestmentSummary(accounts, holdings, goals, settings.LIABILITIES_AMOUNT),
    settings: sanitizeSettingsForClient_(settings)
  }));
}

function apiCategorizePending(accessKey, updates, monthKey) {
  requireAccessKey_(accessKey);
  var result = applyManualCategorizations(updates || []);
  var state = apiGetDashboardState(accessKey, monthKey);
  state.actionResult = result;
  return state;
}

function apiReclassifyTransaction(accessKey, payload, monthKey) {
  requireAccessKey_(accessKey);
  var result = applyManualCategorizations([payload || {}]);
  var state = apiGetDashboardState(accessKey, monthKey);
  state.actionResult = result;
  return state;
}

function apiDeleteTransaction(accessKey, txId, monthKey) {
  requireAccessKey_(accessKey);
  var targetId = String(txId || '').trim();
  if (!targetId) {
    throw new Error('Transaction ID is required.');
  }

  var transactions = readSheetObjects(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS);
  var deletedTx = null;
  var remaining = [];
  for (var i = 0; i < transactions.length; i++) {
    if (String(transactions[i].TxId || '').trim() === targetId) {
      deletedTx = transactions[i];
    } else {
      remaining.push(transactions[i]);
    }
  }

  if (!deletedTx) {
    throw new Error('Transaction not found: ' + targetId);
  }

  replaceSheetObjects(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS, remaining);

  if (deletedTx.GmailMessageId && typeof recordDeletedGmailId_ === 'function') {
    recordDeletedGmailId_(deletedTx.GmailMessageId);
  }

  // Reverse balance change on non-zero Manual accounts if tx occurred at/after ManualAnchorAt
  var acctKey = String(deletedTx.AccountKey || '').trim();
  var txAmt = parseAmountNumber(deletedTx.Amount);
  if (acctKey && txAmt > 0) {
    var accounts = readSheetObjects(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS);
    var matchedDelAcctKey = findMatchingAccountKey_(accounts, acctKey) || acctKey;
    for (var j = 0; j < accounts.length; j++) {
      var acct = accounts[j];
      if (acct.AccountKey === matchedDelAcctKey && isManualBalanceAccount_(acct)) {
        var anchor = getAccountManualAnchor_(acct);
        if (!anchor || !deletedTx.TxDate || String(deletedTx.TxDate) >= anchor) {
          var oldSign = resolveTransactionBalanceSign_(deletedTx);
          var reverseDelta = round2(-oldSign * txAmt);
          if (adjustManualAccountBalance_(acct, reverseDelta, '', 'Deleted: ' + (deletedTx.Merchant || targetId)) && acct._rowNumber) {
            updateSheetRow(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS, acct._rowNumber, acct);
            if (typeof syncGoalsCalculatedColumns_ === 'function') {
              syncGoalsCalculatedColumns_();
            }
          }
        }
        break;
      }
    }
  }

  var state = apiGetDashboardState(accessKey, monthKey);
  state.deletedTxId = targetId;
  return state;
}

function apiSaveCategoryRule(accessKey, ruleInput, monthKey) {
  requireAccessKey_(accessKey);
  var savedRule = saveCategoryRule(ruleInput || {});
  var state = apiGetDashboardState(accessKey, monthKey);
  state.savedRule = savedRule;
  return state;
}

function apiDeleteCategoryRule(accessKey, ruleId, monthKey) {
  requireAccessKey_(accessKey);
  var delRes = deleteCategoryRule(ruleId);
  var state = apiGetDashboardState(accessKey, monthKey);
  state.actionResult = delRes;
  return state;
}

function apiApplyRulesToPending(accessKey, monthKey) {
  requireAccessKey_(accessKey);
  var res = applyRulesToPendingTransactions();
  var state = apiGetDashboardState(accessKey, monthKey);
  state.actionResult = res;
  return state;
}

function apiAddManualTransaction(accessKey, txInput, monthKey) {
  requireAccessKey_(accessKey);
  txInput = txInput || {};
  var amount = parseAmountNumber(txInput.amount);
  if (!(amount > 0)) {
    throw new Error('Amount must be greater than zero.');
  }
  var nowObj = new Date();
  var todayIst = formatIstDate(nowObj);
  var rawDate = String(txInput.date || '').trim();
  var txDateObj = (!rawDate || rawDate === todayIst)
    ? nowObj
    : new Date(rawDate + 'T12:00:00+05:30');
  var txDate = formatIstDateTime(txDateObj);
  var mKey = formatIstMonthKey(txDateObj);
  var cat = String(txInput.category || 'Other').trim();
  var txType = String(txInput.txType || (cat === 'Transfer / CC Bill' ? 'Transfer' : (cat === 'Income' ? 'Credit' : 'Debit')));
  var accounts = readSheetObjects(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS);
  var rawAccountKey = String(txInput.accountKey || '').trim();
  var paymentMode = String(txInput.paymentMode || '').trim();
  var candidateKey = rawAccountKey || (paymentMode ? resolveAccountKeyForPaymentMode_(paymentMode, accounts, '') : 'CASH');
  var accountKey = findMatchingAccountKey_(accounts, candidateKey) || candidateKey;
  if (!paymentMode) {
    paymentMode = accountKey === 'CASH' ? 'Cash' : 'Other';
  }

  var row = {
    TxId: generateId('TX'),
    TxDate: txDate,
    MonthKey: mKey,
    Amount: round2(amount),
    TxType: txType,
    PaymentMode: paymentMode,
    AccountKey: accountKey,
    Merchant: String(txInput.merchant || 'Manual Entry').trim(),
    Description: String(txInput.note || 'Manual entry from Web App'),
    Category: cat,
    Status: TX_STATUS.CATEGORIZED,
    MatchedRule: 'Manual Entry',
    Note: String(txInput.note || ''),
    GmailMessageId: '',
    DedupSignature: buildDedupSignature(formatIstDate(txDateObj), amount, accountKey, txInput.merchant || 'manual'),
    CategorizedAt: formatIstDateTime(nowObj),
    NotifiedAt: ''
  };
  appendSheetObjects(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS, [row]);

  var matchedAddAcctKey = findMatchingAccountKey_(accounts, accountKey) || accountKey;
  for (var i = 0; i < accounts.length; i++) {
    var acct = accounts[i];
    if (acct.AccountKey === matchedAddAcctKey && isManualBalanceAccount_(acct)) {
      var anchor = getAccountManualAnchor_(acct);
      if (!anchor || txDate >= anchor) {
        var sign = txType === 'Credit' ? 1 : -1;
        var delta = round2(sign * row.Amount);
        if (adjustManualAccountBalance_(acct, delta, txDate, row.Merchant) && acct._rowNumber) {
          updateSheetRow(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS, acct._rowNumber, acct);
          if (typeof syncGoalsCalculatedColumns_ === 'function') {
            syncGoalsCalculatedColumns_();
          }
        }
      }
      break;
    }
  }

  return apiGetDashboardState(accessKey, monthKey || mKey);
}

function apiSaveAccountBalance(accessKey, accountInput, monthKey) {
  requireAccessKey_(accessKey);
  accountInput = accountInput || {};

  var rawKey = String(accountInput.accountKey || '').trim().toUpperCase();
  if (!rawKey) {
    throw new Error('Account key is required.');
  }

  var ss = getSpreadsheet();
  ensureSheet(ss, SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS);
  var accounts = readSheetObjects(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS);
  var existing = null;
  for (var i = 0; i < accounts.length; i++) {
    if (String(accounts[i].AccountKey || '').trim().toUpperCase() === rawKey) {
      existing = accounts[i];
      break;
    }
  }

  var accountKey = existing ? existing.AccountKey : rawKey;
  var accountType = String(
    accountInput.accountType ||
    (existing ? existing.AccountType : (accountKey === 'CASH' ? 'Cash' : (/-CC-/i.test(accountKey) ? 'Credit Card' : 'Savings / Bank')))
  ).trim();
  var isCreditCard = accountType === 'Credit Card';

  var parsedTotalLimit = accountInput.totalLimit !== undefined
    ? parseOptionalBalance_(accountInput.totalLimit)
    : (existing ? parseOptionalBalance_(existing.TotalLimit) : null);
  if (parsedTotalLimit !== null && parsedTotalLimit < 0) {
    throw new Error('Total limit cannot be negative.');
  }
  var parsedLimitUsed = parseOptionalBalance_(accountInput.limitUsed);
  if (parsedLimitUsed !== null && parsedLimitUsed < 0) {
    throw new Error('Limit used cannot be negative.');
  }

  var parsedBal = parseOptionalBalance_(accountInput.balance);
  if (isCreditCard && parsedTotalLimit !== null && parsedTotalLimit > 0 && accountInput.limitUsed !== undefined && accountInput.limitUsed !== '') {
    parsedBal = Math.max(0, round2(parsedTotalLimit - (parsedLimitUsed || 0)));
  } else if (isCreditCard && parsedTotalLimit !== null && parsedTotalLimit > 0 && parsedBal === null) {
    parsedBal = round2(parsedTotalLimit - (parsedLimitUsed || 0));
  }

  if (parsedBal === null) {
    throw new Error('Enter a valid balance amount (0 or greater).');
  }
  if (parsedBal < 0) {
    throw new Error('Balance cannot be negative.');
  }

  var institution = String(
    accountInput.institution ||
    (existing ? existing.Institution : (accountKey === 'CASH' ? 'Cash Wallet' : accountKey))
  ).trim();
  var includeCash = accountInput.includeInCashBalance !== undefined
    ? (accountInput.includeInCashBalance === true || String(accountInput.includeInCashBalance).toUpperCase() === 'TRUE')
    : (existing
      ? (existing.IncludeInCashBalance === true || String(existing.IncludeInCashBalance).toUpperCase() === 'TRUE')
      : !isCreditCard);

  var balanceMode = String(accountInput.balanceMode || '').trim() === 'Email' ? 'Email' : 'Manual';
  var effectiveAt = normalizeAccountTimestamp_(accountInput.effectiveAt);
  var linkedGoal = accountInput.linkedGoal !== undefined
    ? String(accountInput.linkedGoal || '').trim()
    : (existing ? String(existing.LinkedGoal || '') : '');

  var acctObj = {
    AccountKey: accountKey,
    Institution: institution,
    AccountType: accountType,
    IncludeInCashBalance: includeCash,
    LatestBalance: round2(parsedBal),
    BalanceUpdatedAt: effectiveAt,
    BalanceSourceSubject: balanceMode === 'Manual' ? 'Manual Balance' : 'Email Balance Mode',
    LinkedGoal: linkedGoal,
    BalanceMode: balanceMode,
    ManualAnchorAt: balanceMode === 'Manual' ? effectiveAt : '',
    TotalLimit: isCreditCard && parsedTotalLimit !== null && parsedTotalLimit > 0 ? round2(parsedTotalLimit) : ''
  };

  if (existing && existing._rowNumber) {
    updateSheetRow(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS, existing._rowNumber, acctObj);
  } else {
    appendSheetObjects(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS, [acctObj]);
  }
  if (typeof syncGoalsCalculatedColumns_ === 'function') {
    syncGoalsCalculatedColumns_();
  }

  var state = apiGetDashboardState(accessKey, monthKey);
  state.savedAccount = acctObj;
  return state;
}

function apiDeleteAccount(accessKey, accountKey, monthKey) {
  requireAccessKey_(accessKey);
  var targetKey = String(accountKey || '').trim().toUpperCase();
  if (!targetKey) {
    throw new Error('Account key is required.');
  }
  var accounts = readSheetObjects(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS);
  var remaining = accounts.filter(function(a) {
    return String(a.AccountKey || '').trim().toUpperCase() !== targetKey;
  });
  replaceSheetObjects(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS, remaining);
  if (typeof syncGoalsCalculatedColumns_ === 'function') {
    syncGoalsCalculatedColumns_();
  }
  var state = apiGetDashboardState(accessKey, monthKey);
  state.deletedAccountKey = accountKey;
  return state;
}

function apiSyncGmailNow(accessKey, monthKey) {
  requireAccessKey_(accessKey);
  var syncResult = syncGmailTransactions();
  var state = apiGetDashboardState(accessKey, monthKey);
  state.syncResult = syncResult;
  return state;
}

function apiPreviewStatementCsv(accessKey, payload) {
  requireAccessKey_(accessKey);
  payload = payload || {};
  return previewBankStatementCsv(payload.csvText || '', payload.options || {});
}

function apiImportStatementCsv(accessKey, payload, monthKey) {
  requireAccessKey_(accessKey);
  payload = payload || {};
  var importResult = importBankStatementCsv(payload.csvText || '', payload.options || {});
  var state = apiGetDashboardState(accessKey, monthKey);
  state.importResult = importResult;
  return state;
}

function apiSaveGoal(accessKey, goalInput, monthKey) {
  requireAccessKey_(accessKey);
  var name = String(goalInput.GoalName || '').trim();
  if (!name) throw new Error('Goal name is required.');
  var goals = readSheetObjects(SHEET_NAMES.GOALS, HEADERS.GOALS);
  var existing = null;
  if (goalInput.GoalId) {
    for (var i = 0; i < goals.length; i++) {
      if (goals[i].GoalId === goalInput.GoalId) {
        existing = goals[i];
        break;
      }
    }
  }

  var rowObj = {
    GoalId: existing ? existing.GoalId : generateId('GOAL'),
    GoalName: name,
    TargetAmount: round2(parseAmountNumber(goalInput.TargetAmount)),
    TargetDate: String(goalInput.TargetDate || ''),
    Priority: String(goalInput.Priority || 'Medium'),
    SavedAmount: existing ? existing.SavedAmount : 0,
    RemainingAmount: existing ? existing.RemainingAmount : 0,
    ProgressPct: existing ? existing.ProgressPct : 0,
    Status: existing ? existing.Status : 'In Progress'
  };

  if (existing && existing._rowNumber) {
    updateSheetRow(SHEET_NAMES.GOALS, HEADERS.GOALS, existing._rowNumber, rowObj);
  } else {
    appendSheetObjects(SHEET_NAMES.GOALS, HEADERS.GOALS, [rowObj]);
  }
  syncGoalsCalculatedColumns_();
  return apiGetDashboardState(accessKey, monthKey);
}

function apiDeleteGoal(accessKey, goalId, monthKey) {
  requireAccessKey_(accessKey);
  var goals = readSheetObjects(SHEET_NAMES.GOALS, HEADERS.GOALS);
  var remaining = goals.filter(function(g) { return g.GoalId !== goalId; });
  replaceSheetObjects(SHEET_NAMES.GOALS, HEADERS.GOALS, remaining);
  syncGoalsCalculatedColumns_();
  return apiGetDashboardState(accessKey, monthKey);
}

function apiSaveHolding(accessKey, holdingInput, monthKey) {
  requireAccessKey_(accessKey);
  var name = String(holdingInput.Name || '').trim();
  if (!name) throw new Error('Holding name is required.');

  var holdings = readSheetObjects(SHEET_NAMES.HOLDINGS, HEADERS.HOLDINGS);
  var existing = null;
  if (holdingInput.HoldingId) {
    for (var i = 0; i < holdings.length; i++) {
      if (holdings[i].HoldingId === holdingInput.HoldingId) {
        existing = holdings[i];
        break;
      }
    }
  }

  var units = parseAmountNumber(holdingInput.Units);
  var avgCost = parseAmountNumber(holdingInput.AvgCostPerUnit);
  var invested = parseAmountNumber(holdingInput.InvestedAmount);
  if (!(invested > 0) && units > 0 && avgCost > 0) {
    invested = round2(units * avgCost);
  }
  var curPrice = parseAmountNumber(holdingInput.CurrentPrice);
  var curVal = parseAmountNumber(holdingInput.CurrentValue);
  if (!(curVal > 0)) {
    curVal = units > 0 && curPrice > 0 ? round2(units * curPrice) : invested;
  }

  var assetClass = String(holdingInput.AssetClass || 'Equity Mutual Fund');
  var liquidity = holdingInput.Liquidity === 'Liquid' || holdingInput.Liquidity === 'Non-Liquid'
    ? holdingInput.Liquidity
    : (ASSET_CLASS_LIQUIDITY[assetClass] || 'Liquid');

  var rowObj = {
    HoldingId: existing ? existing.HoldingId : generateId('HLD'),
    Name: name,
    AssetClass: assetClass,
    Liquidity: liquidity,
    TickerOrSchemeCode: String(holdingInput.TickerOrSchemeCode || '').trim(),
    DataSource: String(holdingInput.DataSource || 'manual').toLowerCase(),
    GoalName: String(holdingInput.GoalName || '').trim(),
    Units: units,
    AvgCostPerUnit: round2(avgCost),
    InvestedAmount: round2(invested),
    CurrentPrice: round2(curPrice),
    CurrentValue: round2(curVal),
    PurchaseDate: String(holdingInput.PurchaseDate || ''),
    BenchmarkCode: String(holdingInput.BenchmarkCode || '').trim(),
    AssetReturnPct: existing ? existing.AssetReturnPct : '',
    BenchmarkReturnPct: existing ? existing.BenchmarkReturnPct : '',
    AlphaPct: existing ? existing.AlphaPct : '',
    BenchmarkStatus: existing ? existing.BenchmarkStatus : 'N/A',
    LastUpdated: formatIstDateTime(new Date()),
    Notes: String(holdingInput.Notes || '')
  };

  if (existing && existing._rowNumber) {
    updateSheetRow(SHEET_NAMES.HOLDINGS, HEADERS.HOLDINGS, existing._rowNumber, rowObj);
  } else {
    appendSheetObjects(SHEET_NAMES.HOLDINGS, HEADERS.HOLDINGS, [rowObj]);
  }
  syncGoalsCalculatedColumns_();
  return apiGetDashboardState(accessKey, monthKey);
}

function apiDeleteHolding(accessKey, holdingId, monthKey) {
  requireAccessKey_(accessKey);
  var holdings = readSheetObjects(SHEET_NAMES.HOLDINGS, HEADERS.HOLDINGS);
  var remaining = holdings.filter(function(h) { return h.HoldingId !== holdingId; });
  replaceSheetObjects(SHEET_NAMES.HOLDINGS, HEADERS.HOLDINGS, remaining);
  syncGoalsCalculatedColumns_();
  return apiGetDashboardState(accessKey, monthKey);
}

function apiSearchMutualFunds(accessKey, query) {
  requireAccessKey_(accessKey);
  return searchMutualFunds(query);
}

function apiEvaluateAllHoldingsBenchmark(accessKey, params, monthKey) {
  requireAccessKey_(accessKey);
  params = params || {};
  var evalRes = evaluateHoldingsAgainstBenchmark(params.benchmarkId, params.range);
  var state = apiGetDashboardState(accessKey, monthKey);
  state.benchmarkEval = evalRes;
  return state;
}

function apiCompareWithBenchmark(accessKey, params) {
  requireAccessKey_(accessKey);
  return compareAssetVsBenchmark(params || {});
}

function apiSaveSettings(accessKey, patch, monthKey) {
  requireAccessKey_(accessKey);
  saveSettingsValues(patch || {});
  return apiGetDashboardState(accessKey, monthKey);
}

function apiRotateAccessKey(accessKey) {
  requireAccessKey_(accessKey);
  var newKey = rotateAccessKey_();
  return {
    accessKey: newKey,
    oneTapUrl: buildWebAppUrl_('overview', true)
  };
}

function apiTestTelegram(accessKey) {
  requireAccessKey_(accessKey);
  return testTelegramNotification();
}
