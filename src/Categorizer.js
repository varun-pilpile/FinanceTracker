/**
 * Transaction categorization engine, merchant rule learning,
 * no-reprompt reconciliation, and monthly spending aggregation.
 */

function normalizeRuleText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function matchCategoryRule(tx, rule) {
  if (!rule || rule.Active === false || String(rule.Active).toUpperCase() === 'FALSE') {
    return false;
  }
  var pattern = String(rule.Pattern || '').trim();
  if (!pattern) return false;

  var matchType = String(rule.MatchType || 'contains').toLowerCase();
  var merchantNorm = normalizeRuleText(tx.Merchant || tx.merchant);
  var haystack = normalizeRuleText(
    [tx.Merchant || tx.merchant, tx.Description || tx.description].join(' ')
  );
  var patternNorm = normalizeRuleText(pattern);

  if (matchType === 'exact') {
    return merchantNorm === patternNorm;
  }
  if (matchType === 'regex') {
    try {
      var re = new RegExp(pattern, 'i');
      return re.test(merchantNorm) || re.test(haystack);
    } catch (err) {
      return false;
    }
  }
  return haystack.indexOf(patternNorm) !== -1;
}

function sortRulesByPriority(rules) {
  return (rules || []).slice().sort(function(a, b) {
    return (Number(b.Priority) || 0) - (Number(a.Priority) || 0);
  });
}

/**
 * Classifies a parsed transaction against CategoryRules.
 */
function categorizeTransaction(tx, rules) {
  var txType = tx.TxType || tx.txType || 'Debit';
  var sorted = sortRulesByPriority(rules);

  if (txType === 'Transfer') {
    return {
      category: 'Transfer / CC Bill',
      txType: 'Transfer',
      status: TX_STATUS.AUTO,
      matchedRule: 'Transfer Auto-Tag',
      matchedRuleObj: null
    };
  }

  for (var i = 0; i < sorted.length; i++) {
    var rule = sorted[i];
    if (matchCategoryRule(tx, rule)) {
      return {
        category: rule.Category,
        txType: rule.TxTypeOverride || txType,
        status: TX_STATUS.AUTO,
        matchedRule: rule.RuleId || rule.Pattern,
        matchedRuleObj: rule
      };
    }
  }

  if (txType === 'Credit') {
    return {
      category: 'Income',
      txType: 'Credit',
      status: TX_STATUS.AUTO,
      matchedRule: 'Default Credit',
      matchedRuleObj: null
    };
  }

  return {
    category: 'Uncategorized',
    txType: txType,
    status: TX_STATUS.PENDING,
    matchedRule: '',
    matchedRuleObj: null
  };
}

/**
 * Reconciles manual Sheet edits: if the user filled in a Category in Google Sheets,
 * promote Status from Pending Categorization to Categorized so it is never asked again.
 */
function reconcileSheetEdits() {
  var rows = readSheetObjects(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS);
  var updated = 0;
  var nowStr = formatIstDateTime(new Date());

  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    var cat = String(row.Category || '').trim();
    if (row.Status === TX_STATUS.PENDING && cat && cat !== 'Uncategorized') {
      row.Status = TX_STATUS.CATEGORIZED;
      if (!row.CategorizedAt) {
        row.CategorizedAt = nowStr;
      }
      updateSheetRow(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS, row._rowNumber, row);
      updated++;
    }
  }
  return updated;
}

/**
 * Applies manual categorizations from the Web App UI, optionally creating merchant rules
 * and cascading those rules to other currently pending transactions.
 */
function applyManualCategorizations(updates) {
  if (!updates || !updates.length) {
    return { updatedCount: 0, rulesCreated: 0 };
  }

  var txRows = readSheetObjects(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS);
  var ruleRows = readSheetObjects(SHEET_NAMES.CATEGORY_RULES, HEADERS.CATEGORY_RULES);
  var accounts = readSheetObjects(SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS);
  var accountsByKey = {};
  accounts.forEach(function(a) { accountsByKey[a.AccountKey] = a; });

  var txById = {};
  var oldStatesById = {};
  txRows.forEach(function(r) {
    txById[r.TxId] = r;
    oldStatesById[r.TxId] = {
      accountKey: String(r.AccountKey || '').trim(),
      sign: resolveTransactionBalanceSign_(r)
    };
  });

  var nowStr = formatIstDateTime(new Date());
  var dirtyTxMap = {};
  var newRules = [];
  var updatedRulesCount = 0;
  var cascadeRules = [];
  var applyAllRules = [];

  updates.forEach(function(upd) {
    var row = txById[upd.txId];
    if (!row) return;
    var cat = String(upd.category || row.Category || '').trim();
    if (!cat || cat === 'Uncategorized') return;

    var originalMerchant = row.Merchant;
    row.Category = cat;
    if (upd.txType && TX_TYPES.indexOf(upd.txType) !== -1) {
      row.TxType = upd.txType;
    } else if (cat === 'Transfer / CC Bill' || cat === 'Investment Outflow') {
      row.TxType = 'Transfer';
    } else if (cat === 'Income') {
      row.TxType = 'Credit';
    }
    if (upd.merchant !== undefined) {
      var trimmedMerchant = String(upd.merchant || '').trim();
      if (trimmedMerchant) {
        row.Merchant = trimmedMerchant;
      }
    }
    if (upd.description !== undefined) {
      row.Description = String(upd.description || '').trim();
    }
    var newMode = upd.paymentMode !== undefined ? String(upd.paymentMode || '').trim() : '';
    if (newMode) {
      row.PaymentMode = newMode;
    }
    if (upd.accountKey !== undefined && String(upd.accountKey || '').trim() !== '') {
      var rawNewAcct = String(upd.accountKey).trim();
      row.AccountKey = findMatchingAccountKey_(accountsByKey, rawNewAcct) || rawNewAcct;
    } else if (newMode) {
      row.AccountKey = resolveAccountKeyForPaymentMode_(newMode, accounts, row.AccountKey);
    }
    if (upd.note !== undefined) {
      row.Note = String(upd.note || '');
    }
    row.Status = TX_STATUS.CATEGORIZED;
    row.CategorizedAt = nowStr;
    dirtyTxMap[row.TxId] = row;

    var pattern = String(upd.rulePattern || originalMerchant || row.Merchant || '').trim();
    var txOverride = row.TxType === 'Transfer' ? 'Transfer' : (row.TxType === 'Credit' ? 'Credit' : '');

    if (upd.createRule && pattern) {
      var normPattern = normalizeRuleText(pattern);
      var existingRule = null;
      var combinedRules = ruleRows.concat(newRules);
      for (var rIdx = 0; rIdx < combinedRules.length; rIdx++) {
        if (normalizeRuleText(combinedRules[rIdx].Pattern) === normPattern) {
          existingRule = combinedRules[rIdx];
          break;
        }
      }

      if (existingRule) {
        existingRule.Category = cat;
        existingRule.TxTypeOverride = txOverride;
        existingRule.Priority = Math.max(Number(existingRule.Priority) || 90, 95);
        existingRule.CreatedFrom = 'user';
        existingRule.Active = true;
        if (existingRule._rowNumber) {
          updateSheetRow(SHEET_NAMES.CATEGORY_RULES, HEADERS.CATEGORY_RULES, existingRule._rowNumber, existingRule);
          updatedRulesCount++;
        }
        cascadeRules.push(existingRule);
        if (upd.applyToMatching) applyAllRules.push(existingRule);
      } else {
        var created = {
          RuleId: generateId('R'),
          Pattern: pattern,
          MatchType: 'contains',
          Category: cat,
          TxTypeOverride: txOverride,
          Priority: 95,
          CreatedFrom: 'user',
          HitCount: 1,
          Active: true
        };
        newRules.push(created);
        cascadeRules.push(created);
        if (upd.applyToMatching) applyAllRules.push(created);
      }
    } else if (upd.applyToMatching && pattern) {
      applyAllRules.push({
        RuleId: 'Manual Bulk',
        Pattern: pattern,
        MatchType: 'contains',
        Category: cat,
        TxTypeOverride: txOverride,
        Priority: 95,
        Active: true
      });
    }
  });

  if (newRules.length > 0) {
    appendSheetObjects(SHEET_NAMES.CATEGORY_RULES, HEADERS.CATEGORY_RULES, newRules);
  }

  // Cascade newly created/updated rules to currently pending rows
  if (cascadeRules.length > 0) {
    txRows.forEach(function(row) {
      if (dirtyTxMap[row.TxId] || row.Status !== TX_STATUS.PENDING) return;
      var result = categorizeTransaction(row, cascadeRules);
      if (result.status === TX_STATUS.AUTO) {
        row.Category = result.category;
        row.TxType = result.txType;
        row.Status = result.status;
        row.MatchedRule = result.matchedRule;
        row.CategorizedAt = nowStr;
        dirtyTxMap[row.TxId] = row;
      }
    });
  }

  // Bulk-apply fix to all existing matching transactions when requested
  if (applyAllRules.length > 0) {
    txRows.forEach(function(row) {
      if (dirtyTxMap[row.TxId]) return;
      for (var a = 0; a < applyAllRules.length; a++) {
        var rule = applyAllRules[a];
        if (matchCategoryRule(row, rule)) {
          row.Category = rule.Category;
          if (rule.TxTypeOverride) {
            row.TxType = rule.TxTypeOverride;
          } else if (row.TxType === 'Transfer' && rule.Category !== 'Transfer / CC Bill' && rule.Category !== 'Investment Outflow') {
            row.TxType = 'Debit';
          }
          row.Status = TX_STATUS.CATEGORIZED;
          row.MatchedRule = rule.RuleId || rule.Pattern;
          row.CategorizedAt = nowStr;
          dirtyTxMap[row.TxId] = row;
          break;
        }
      }
    });
  }

  var dirtyList = Object.keys(dirtyTxMap).map(function(id) { return dirtyTxMap[id]; });
  if (dirtyList.length > 5) {
    replaceSheetObjects(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS, txRows);
  } else {
    dirtyList.forEach(function(row) {
      if (row._rowNumber) {
        updateSheetRow(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS, row._rowNumber, row);
      }
    });
  }

  // Reflect TxType sign flips and/or AccountKey moves (matching by full key or last 4 digits)
  var touchedAccounts = {};
  dirtyList.forEach(function(row) {
    var oldState = oldStatesById[row.TxId] || { accountKey: String(row.AccountKey || '').trim(), sign: resolveTransactionBalanceSign_(row) };
    var resolvedOldKey = findMatchingAccountKey_(accountsByKey, oldState.accountKey) || oldState.accountKey;
    var newAccountKey = String(row.AccountKey || '').trim();
    var resolvedNewKey = findMatchingAccountKey_(accountsByKey, newAccountKey) || newAccountKey;
    var newSign = resolveTransactionBalanceSign_(row);
    var amt = parseAmountNumber(row.Amount);
    if (!(amt > 0)) return;

    if (resolvedOldKey === resolvedNewKey) {
      var acct = accountsByKey[resolvedNewKey];
      if (!acct || !isManualBalanceAccount_(acct)) return;
      var anchor = getAccountManualAnchor_(acct);
      if (anchor && row.TxDate && String(row.TxDate) < anchor) return;
      if (oldState.sign === newSign) return;
      var delta = round2((newSign - oldState.sign) * amt);
      if (adjustManualAccountBalance_(acct, delta, row.TxDate, row.Merchant || row.TxId)) {
        touchedAccounts[resolvedNewKey] = true;
      }
      return;
    }

    var oldAcct = accountsByKey[resolvedOldKey];
    if (oldAcct && isManualBalanceAccount_(oldAcct)) {
      var oldAnchor = getAccountManualAnchor_(oldAcct);
      if (!oldAnchor || !row.TxDate || String(row.TxDate) >= oldAnchor) {
        var reverseDelta = round2(-oldState.sign * amt);
        if (adjustManualAccountBalance_(oldAcct, reverseDelta, '', 'Moved: ' + (row.Merchant || row.TxId))) {
          touchedAccounts[resolvedOldKey] = true;
        }
      }
    }

    var newAcct = accountsByKey[resolvedNewKey];
    if (newAcct && isManualBalanceAccount_(newAcct)) {
      var newAnchor = getAccountManualAnchor_(newAcct);
      if (!newAnchor || !row.TxDate || String(row.TxDate) >= newAnchor) {
        var applyDelta = round2(newSign * amt);
        if (adjustManualAccountBalance_(newAcct, applyDelta, row.TxDate, row.Merchant || row.TxId)) {
          touchedAccounts[resolvedNewKey] = true;
        }
      }
    }
  });
  persistTouchedAccounts_(accountsByKey, touchedAccounts);
  if (Object.keys(touchedAccounts).length > 0 && typeof syncGoalsCalculatedColumns_ === 'function') {
    syncGoalsCalculatedColumns_();
  }

  return {
    updatedCount: dirtyList.length,
    rulesCreated: newRules.length,
    rulesUpdated: updatedRulesCount
  };
}

/**
 * Returns all Debit transactions currently awaiting manual categorization.
 */
function getPendingTransactionsList() {
  reconcileSheetEdits();
  var rows = readSheetObjects(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS);
  return rows.filter(function(r) {
    return r.Status === TX_STATUS.PENDING;
  }).sort(function(a, b) {
    return String(b.TxDate).localeCompare(String(a.TxDate));
  });
}

/**
 * Computes monthly spending summary (total and category-wise) for a YYYY-MM month key.
 */
function computeMonthlySpendingSummary(transactions, monthKey) {
  var targetMonth = monthKey || formatIstMonthKey(new Date());
  var totalSpent = 0;
  var totalIncome = 0;
  var totalTransfers = 0;
  var pendingCount = 0;
  var pendingAmount = 0;
  var categoryMap = {};
  var monthTx = [];

  (transactions || []).forEach(function(tx) {
    var status = tx.Status;
    var amt = parseAmountNumber(tx.Amount);
    var txType = tx.TxType || 'Debit';

    if (status === TX_STATUS.PENDING) {
      pendingCount++;
      pendingAmount += amt;
    }

    if (String(tx.MonthKey || '') !== targetMonth) return;
    monthTx.push(tx);

    if (txType === 'Transfer') {
      totalTransfers += amt;
      return;
    }
    if (txType === 'Credit') {
      totalIncome += amt;
      return;
    }

    totalSpent += amt;
    var cat = String(tx.Category || 'Uncategorized').trim() || 'Uncategorized';
    if (!categoryMap[cat]) {
      categoryMap[cat] = { category: cat, amount: 0, count: 0 };
    }
    categoryMap[cat].amount += amt;
    categoryMap[cat].count += 1;
  });

  var byCategory = Object.keys(categoryMap).map(function(cat) {
    var item = categoryMap[cat];
    return {
      category: item.category,
      amount: round2(item.amount),
      count: item.count,
      pct: totalSpent > 0 ? round2((item.amount / totalSpent) * 100) : 0
    };
  }).sort(function(a, b) {
    return b.amount - a.amount;
  });

  monthTx.sort(function(a, b) {
    return String(b.TxDate).localeCompare(String(a.TxDate));
  });

  return {
    monthKey: targetMonth,
    totalSpent: round2(totalSpent),
    totalIncome: round2(totalIncome),
    totalTransfers: round2(totalTransfers),
    pendingCount: pendingCount,
    pendingAmount: round2(pendingAmount),
    byCategory: byCategory,
    transactions: monthTx
  };
}

function saveCategoryRule(ruleInput) {
  ruleInput = ruleInput || {};
  var pattern = String(ruleInput.Pattern || ruleInput.pattern || '').trim();
  if (!pattern) {
    throw new Error('Rule pattern is required.');
  }
  var category = String(ruleInput.Category || ruleInput.category || '').trim();
  if (!category || category === 'Uncategorized') {
    throw new Error('Valid category is required.');
  }
  var matchType = String(ruleInput.MatchType || ruleInput.matchType || 'contains').toLowerCase();
  if (['contains', 'exact', 'regex'].indexOf(matchType) === -1) {
    matchType = 'contains';
  }
  var txOverride = String(ruleInput.TxTypeOverride !== undefined ? ruleInput.TxTypeOverride : (ruleInput.txTypeOverride || '')).trim();
  if (txOverride && TX_TYPES.indexOf(txOverride) === -1) {
    txOverride = '';
  }
  var priority = Number(ruleInput.Priority !== undefined ? ruleInput.Priority : ruleInput.priority);
  if (!isFinite(priority)) priority = 90;
  var active = ruleInput.Active !== undefined
    ? (ruleInput.Active === true || String(ruleInput.Active).toUpperCase() === 'TRUE')
    : true;

  var rules = readSheetObjects(SHEET_NAMES.CATEGORY_RULES, HEADERS.CATEGORY_RULES);
  var existing = null;
  var ruleId = String(ruleInput.RuleId || ruleInput.ruleId || '').trim();
  if (ruleId) {
    for (var i = 0; i < rules.length; i++) {
      if (rules[i].RuleId === ruleId) {
        existing = rules[i];
        break;
      }
    }
  }

  var rowObj = {
    RuleId: existing ? existing.RuleId : generateId('R'),
    Pattern: pattern,
    MatchType: matchType,
    Category: category,
    TxTypeOverride: txOverride,
    Priority: priority,
    CreatedFrom: existing ? (existing.CreatedFrom || 'user') : 'user',
    HitCount: existing ? (Number(existing.HitCount) || 0) : 0,
    Active: active
  };

  if (existing && existing._rowNumber) {
    updateSheetRow(SHEET_NAMES.CATEGORY_RULES, HEADERS.CATEGORY_RULES, existing._rowNumber, rowObj);
  } else {
    appendSheetObjects(SHEET_NAMES.CATEGORY_RULES, HEADERS.CATEGORY_RULES, [rowObj]);
  }
  return rowObj;
}

function deleteCategoryRule(ruleId) {
  var id = String(ruleId || '').trim();
  if (!id) throw new Error('RuleId is required.');
  var rules = readSheetObjects(SHEET_NAMES.CATEGORY_RULES, HEADERS.CATEGORY_RULES);
  var remaining = rules.filter(function(r) { return r.RuleId !== id; });
  replaceSheetObjects(SHEET_NAMES.CATEGORY_RULES, HEADERS.CATEGORY_RULES, remaining);
  return { deleted: rules.length - remaining.length };
}

function applyRulesToPendingTransactions() {
  reconcileSheetEdits();
  var rules = readSheetObjects(SHEET_NAMES.CATEGORY_RULES, HEADERS.CATEGORY_RULES);
  var txRows = readSheetObjects(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS);
  var nowStr = formatIstDateTime(new Date());
  var updated = [];

  txRows.forEach(function(row) {
    if (row.Status !== TX_STATUS.PENDING) return;
    var result = categorizeTransaction(row, rules);
    if (result.status === TX_STATUS.AUTO) {
      row.Category = result.category;
      row.TxType = result.txType;
      row.Status = result.status;
      row.MatchedRule = result.matchedRule;
      row.CategorizedAt = nowStr;
      updated.push(row);
    }
  });

  if (updated.length > 5) {
    replaceSheetObjects(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS, txRows);
  } else {
    updated.forEach(function(row) {
      if (row._rowNumber) {
        updateSheetRow(SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS, row._rowNumber, row);
      }
    });
  }
  return { updatedCount: updated.length };
}
