/**
 * Google Sheets schema setup, formatting, conditional highlighting,
 * native dashboard formulas/charts, and shared Sheet record helpers.
 */

function getSpreadsheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (ss) return ss;
  var sheetId = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
  if (sheetId) {
    return SpreadsheetApp.openById(sheetId.trim());
  }
  throw new Error(
    'No bound Google Sheet found. Create the Apps Script project from inside your Google Sheet (Extensions -> Apps Script), or set SPREADSHEET_ID in Project Settings -> Script Properties.'
  );
}

function getColIndexMap(headers) {
  var map = {};
  for (var i = 0; i < headers.length; i++) {
    map[headers[i]] = i;
  }
  return map;
}

function normalizeSheetCell_(header, val) {
  if (val === undefined || val === null) return '';
  if (val instanceof Date || Object.prototype.toString.call(val) === '[object Date]') {
    if (header === 'MonthKey') return formatIstMonthKey(val);
    if (header === 'Date' || header === 'PurchaseDate' || header === 'TargetDate') {
      return formatIstDate(val);
    }
    return formatIstDateTime(val);
  }
  return val;
}

function rowToObject(headers, row, rowNumber) {
  var obj = {};
  for (var i = 0; i < headers.length; i++) {
    obj[headers[i]] = normalizeSheetCell_(headers[i], row[i]);
  }
  if (rowNumber !== undefined) {
    obj._rowNumber = rowNumber;
  }
  return obj;
}

function objectToRow(headers, obj) {
  var row = [];
  for (var i = 0; i < headers.length; i++) {
    var val = obj[headers[i]];
    row.push(val === undefined || val === null ? '' : val);
  }
  return row;
}

function ensureSheet(ss, sheetName, headers) {
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
  }
  if (headers && headers.length > 0) {
    var currentHeaders = sheet.getLastRow() >= 1 && sheet.getLastColumn() >= headers.length
      ? sheet.getRange(1, 1, 1, headers.length).getValues()[0]
      : [];
    var needsHeader = currentHeaders.length !== headers.length;
    if (!needsHeader) {
      for (var i = 0; i < headers.length; i++) {
        if (currentHeaders[i] !== headers[i]) {
          needsHeader = true;
          break;
        }
      }
    }
    if (needsHeader) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    }
    sheet.setFrozenRows(1);
    var headerRange = sheet.getRange(1, 1, 1, headers.length);
    headerRange.setBackground('#0f172a');
    headerRange.setFontColor('#ffffff');
    headerRange.setFontWeight('bold');
  }
  return sheet;
}

function readSheetObjects(sheetName, expectedHeaders) {
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet || sheet.getLastRow() < 2) return [];
  var width = expectedHeaders ? expectedHeaders.length : sheet.getLastColumn();
  var values = sheet.getRange(1, 1, sheet.getLastRow(), width).getValues();
  var headers = expectedHeaders || values[0];
  var results = [];
  for (var r = 1; r < values.length; r++) {
    var row = values[r];
    var hasValue = false;
    for (var c = 0; c < row.length; c++) {
      if (row[c] !== '' && row[c] !== null && row[c] !== undefined) {
        hasValue = true;
        break;
      }
    }
    if (hasValue) {
      results.push(rowToObject(headers, row, r + 1));
    }
  }
  return results;
}

function appendSheetObjects(sheetName, headers, objects) {
  if (!objects || objects.length === 0) return;
  var ss = getSpreadsheet();
  var sheet = ensureSheet(ss, sheetName, headers);
  var startRow = Math.max(2, sheet.getLastRow() + 1);
  var rows = objects.map(function(obj) {
    return objectToRow(headers, obj);
  });
  sheet.getRange(startRow, 1, rows.length, headers.length).setValues(rows);
}

function updateSheetRow(sheetName, headers, rowNumber, obj) {
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) return;
  sheet.getRange(rowNumber, 1, 1, headers.length).setValues([objectToRow(headers, obj)]);
}

function replaceSheetObjects(sheetName, headers, objects) {
  var ss = getSpreadsheet();
  var sheet = ensureSheet(ss, sheetName, headers);
  var lastRow = sheet.getLastRow();
  if (lastRow > 1) {
    sheet.getRange(2, 1, lastRow - 1, headers.length).clearContent();
  }
  if (!objects || objects.length === 0) return;
  var rows = objects.map(function(obj) {
    return objectToRow(headers, obj);
  });
  sheet.getRange(2, 1, rows.length, headers.length).setValues(rows);
}

function getSettingsMap() {
  var map = {};
  for (var i = 0; i < DEFAULT_SETTINGS.length; i++) {
    map[DEFAULT_SETTINGS[i].SettingKey] = DEFAULT_SETTINGS[i].SettingValue;
  }
  var rows = readSheetObjects(SHEET_NAMES.SETTINGS, HEADERS.SETTINGS);
  for (var r = 0; r < rows.length; r++) {
    var key = String(rows[r].SettingKey || '').trim();
    if (key) {
      map[key] = rows[r].SettingValue !== undefined ? String(rows[r].SettingValue) : '';
    }
  }
  var props = PropertiesService.getScriptProperties().getProperties();
  Object.keys(SCRIPT_PROP_KEYS).forEach(function(k) {
    var propName = SCRIPT_PROP_KEYS[k];
    map[propName] = props[propName] || '';
  });
  return map;
}

function saveSettingsValues(patch) {
  var ss = getSpreadsheet();
  ensureSheet(ss, SHEET_NAMES.SETTINGS, HEADERS.SETTINGS);
  var props = PropertiesService.getScriptProperties();
  var secretKeys = {};
  Object.keys(SCRIPT_PROP_KEYS).forEach(function(k) {
    secretKeys[SCRIPT_PROP_KEYS[k]] = true;
  });

  var rows = readSheetObjects(SHEET_NAMES.SETTINGS, HEADERS.SETTINGS);
  var byKey = {};
  rows.forEach(function(r) {
    byKey[r.SettingKey] = r;
  });

  DEFAULT_SETTINGS.forEach(function(def) {
    if (!byKey[def.SettingKey]) {
      byKey[def.SettingKey] = {
        SettingKey: def.SettingKey,
        SettingValue: def.SettingValue,
        Description: def.Description
      };
    }
  });

  Object.keys(patch || {}).forEach(function(key) {
    var val = patch[key] === undefined || patch[key] === null ? '' : String(patch[key]);
    if (secretKeys[key]) {
      if (val !== '') {
        props.setProperty(key, val);
      }
    } else {
      if (!byKey[key]) {
        byKey[key] = { SettingKey: key, SettingValue: val, Description: '' };
      } else {
        byKey[key].SettingValue = val;
      }
    }
  });

  var ordered = Object.keys(byKey).map(function(k) { return byKey[k]; });
  replaceSheetObjects(SHEET_NAMES.SETTINGS, HEADERS.SETTINGS, ordered);
  return getSettingsMap();
}

function applyDropdownValidation(sheet, rangeA1, values) {
  if (typeof SpreadsheetApp.newDataValidation !== 'function') return;
  var rule = SpreadsheetApp.newDataValidation()
    .requireValueInList(values, true)
    .setAllowInvalid(true)
    .build();
  sheet.getRange(rangeA1).setDataValidation(rule);
}

function applyConditionalRules(sheet, rules) {
  if (typeof sheet.setConditionalFormatRules !== 'function' || typeof SpreadsheetApp.newConditionalFormatRule !== 'function') {
    return;
  }
  sheet.setConditionalFormatRules(rules);
}

function setupFinanceTracker() {
  var ss = getSpreadsheet();

  // 1. Core data tabs
  var txSheet = ensureSheet(ss, SHEET_NAMES.TRANSACTIONS, HEADERS.TRANSACTIONS);
  txSheet.getRange('B2:C2000').setNumberFormat('@');
  txSheet.getRange('D2:D2000').setNumberFormat('"₹"#,##,##0.00');
  applyDropdownValidation(txSheet, 'E2:E2000', TX_TYPES);
  applyDropdownValidation(txSheet, 'F2:F2000', PAYMENT_MODES);
  applyDropdownValidation(txSheet, 'J2:J2000', ['Uncategorized'].concat(DEFAULT_CATEGORIES));

  var acctSheet = ensureSheet(ss, SHEET_NAMES.ACCOUNTS, HEADERS.ACCOUNTS);
  acctSheet.getRange('E2:E200').setNumberFormat('"₹"#,##,##0.00');
  acctSheet.getRange('K2:K200').setNumberFormat('"₹"#,##,##0.00');

  var rulesSheet = ensureSheet(ss, SHEET_NAMES.CATEGORY_RULES, HEADERS.CATEGORY_RULES);
  applyDropdownValidation(rulesSheet, 'C2:C500', ['contains', 'exact', 'regex']);
  applyDropdownValidation(rulesSheet, 'D2:D500', DEFAULT_CATEGORIES);

  var holdingsSheet = ensureSheet(ss, SHEET_NAMES.HOLDINGS, HEADERS.HOLDINGS);
  holdingsSheet.getRange('I2:L500').setNumberFormat('"₹"#,##,##0.00');
  holdingsSheet.getRange('O2:Q500').setNumberFormat('0.00"%"');
  applyDropdownValidation(holdingsSheet, 'C2:C500', ASSET_CLASSES);
  applyDropdownValidation(holdingsSheet, 'D2:D500', ['Liquid', 'Non-Liquid']);
  applyDropdownValidation(holdingsSheet, 'F2:F500', ['amfi', 'yahoo', 'manual']);
  applyDropdownValidation(
    holdingsSheet,
    'N2:N500',
    BENCHMARK_CATALOG.map(function(b) { return b.id; })
  );

  var goalsSheet = ensureSheet(ss, SHEET_NAMES.GOALS, HEADERS.GOALS);
  goalsSheet.getRange('C2:C100').setNumberFormat('"₹"#,##,##0.00');
  goalsSheet.getRange('F2:G100').setNumberFormat('"₹"#,##,##0.00');
  goalsSheet.getRange('H2:H100').setNumberFormat('0.0%');

  ensureSheet(ss, SHEET_NAMES.BENCHMARK_COMPARISON, HEADERS.BENCHMARK_COMPARISON);
  ensureSheet(ss, SHEET_NAMES.BENCHMARK_CACHE, HEADERS.BENCHMARK_CACHE);
  var settingsSheet = ensureSheet(ss, SHEET_NAMES.SETTINGS, HEADERS.SETTINGS);

  // Seed default Settings & CategoryRules if empty
  if (settingsSheet.getLastRow() < 2) {
    appendSheetObjects(SHEET_NAMES.SETTINGS, HEADERS.SETTINGS, DEFAULT_SETTINGS);
  }
  if (rulesSheet.getLastRow() < 2) {
    appendSheetObjects(SHEET_NAMES.CATEGORY_RULES, HEADERS.CATEGORY_RULES, DEFAULT_STARTER_RULES);
  }

  // Conditional formatting on Transactions (Pending highlight)
  if (typeof SpreadsheetApp.newConditionalFormatRule === 'function') {
    var txPendingRule = SpreadsheetApp.newConditionalFormatRule()
      .whenTextEqualTo(TX_STATUS.PENDING)
      .setBackground('#fef3c7')
      .setFontColor('#92400e')
      .setRanges([txSheet.getRange('K2:K2000')])
      .build();
    applyConditionalRules(txSheet, [txPendingRule]);

    // Conditional formatting on Holdings for Benchmark performance (Green = Beating/Matching, Red = Underperforming)
    var beatingRule = SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=OR($R2="Beating",$R2="Matching")')
      .setBackground('#dcfce7')
      .setFontColor('#166534')
      .setRanges([holdingsSheet.getRange('A2:T500')])
      .build();
    var underperformingRule = SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=$R2="Underperforming"')
      .setBackground('#fee2e2')
      .setFontColor('#991b1b')
      .setRanges([holdingsSheet.getRange('A2:T500')])
      .build();
    applyConditionalRules(holdingsSheet, [beatingRule, underperformingRule]);
  }

  // 2. Dashboard Tabs
  setupOverviewDashboard_(ss);
  setupSpendingDashboard_(ss);
  setupInvestmentDashboard_(ss);
  ensureAccessKey_();

  return { ok: true, message: 'Finance Tracker sheets initialized successfully.' };
}

function setupOverviewDashboard_(ss) {
  var sheet = ensureSheet(ss, SHEET_NAMES.OVERVIEW, null);
  sheet.clear();
  sheet.getRange('A1:D1').setValues([['Finance Tracker — Overview', '', '', '']]);
  sheet.getRange('A1:D1').setBackground('#0f172a').setFontColor('#ffffff').setFontWeight('bold').setFontSize(14);

  var rows = [
    ['Metric', 'Value', 'Notes', ''],
    ['Current Month Spending', "='Spending Dashboard'!B3", 'Excludes Transfer / CC Bill', ''],
    ['Pending Categorizations', "='Spending Dashboard'!B5", 'Uncategorized Debits', ''],
    ['Latest Extracted Cash Balance', "='Investment Dashboard'!B3", 'From latest bank emails', ''],
    ['Liquid Investments', "='Investment Dashboard'!B4", 'Mutual Funds, Shares, Liquid FDs', ''],
    ['Non-Liquid Investments', "='Investment Dashboard'!B5", 'PPF, EPF, NPS, Locked Assets', ''],
    ['Total Net Worth', "='Investment Dashboard'!B7", 'Cash + Investments - Liabilities', '']
  ];
  sheet.getRange(2, 1, rows.length, 4).setValues(rows);
  sheet.getRange('A2:D2').setBackground('#e2e8f0').setFontWeight('bold');
  sheet.getRange('B3').setNumberFormat('"₹"#,##,##0.00');
  sheet.getRange('B5:B8').setNumberFormat('"₹"#,##,##0.00');
  sheet.setFrozenRows(2);
}

function setupSpendingDashboard_(ss) {
  var sheet = ensureSheet(ss, SHEET_NAMES.SPENDING_DASHBOARD, null);
  sheet.clear();
  sheet.getRange('A1:E1').setValues([['Spending & Current Balance Dashboard', '', '', '', '']]);
  sheet.getRange('A1:E1').setBackground('#0f172a').setFontColor('#ffffff').setFontWeight('bold').setFontSize(14);

  var topBlock = [
    ['Selected Month (YYYY-MM)', formatIstMonthKey(new Date()), '', '', ''],
    ['Total Monthly Spending', '=SUMIFS(Transactions!D:D, Transactions!C:C, B2, Transactions!E:E, "Debit")', '', '', ''],
    ['Monthly Income / Credits', '=SUMIFS(Transactions!D:D, Transactions!C:C, B2, Transactions!E:E, "Credit")', '', '', ''],
    ['Pending Categorizations', '=COUNTIF(Transactions!K:K, "Pending Categorization")', '', '', '']
  ];
  sheet.getRange(2, 1, topBlock.length, 5).setValues(topBlock);
  sheet.getRange('B3:B4').setNumberFormat('"₹"#,##,##0.00');

  // Category-wise spending table
  sheet.getRange('A7:C7').setValues([['Category', 'Monthly Spend (₹)', '% of Spend']]);
  sheet.getRange('A7:C7').setBackground('#1e293b').setFontColor('#ffffff').setFontWeight('bold');

  var cats = ['Uncategorized'].concat(DEFAULT_CATEGORIES.filter(function(c) {
    return c !== 'Income' && c !== 'Transfer / CC Bill';
  }));
  var catRows = cats.map(function(cat, idx) {
    var rowNum = 8 + idx;
    return [
      cat,
      '=SUMIFS(Transactions!D:D, Transactions!C:C, $B$2, Transactions!E:E, "Debit", Transactions!J:J, A' + rowNum + ')',
      '=IF($B$3>0, B' + rowNum + '/$B$3, 0)'
    ];
  });
  sheet.getRange(8, 1, catRows.length, 3).setValues(catRows);
  sheet.getRange(8, 2, catRows.length, 1).setNumberFormat('"₹"#,##,##0.00');
  sheet.getRange(8, 3, catRows.length, 1).setNumberFormat('0.0%');

  // Latest extracted balances table
  sheet.getRange('E7:H7').setValues([['Account', 'Institution', 'Latest Email Balance', 'Updated At']]);
  sheet.getRange('E7:H7').setBackground('#1e293b').setFontColor('#ffffff').setFontWeight('bold');
  sheet.getRange('E8').setFormula('=IFERROR(QUERY(Accounts!A2:F, "SELECT A, B, E, F WHERE A IS NOT NULL", 0), "")');
  sheet.getRange('G8:G100').setNumberFormat('"₹"#,##,##0.00');
}

function setupInvestmentDashboard_(ss) {
  var sheet = ensureSheet(ss, SHEET_NAMES.INVESTMENT_DASHBOARD, null);
  sheet.clear();
  sheet.getRange('A1:G1').setValues([['Investment, Goals & Benchmark Dashboard', '', '', '', '', '', '']]);
  sheet.getRange('A1:G1').setBackground('#0f172a').setFontColor('#ffffff').setFontWeight('bold').setFontSize(14);

  var kpis = [
    ['Selected Benchmark', 'NIFTY50', '', '', '', '', ''],
    ['Total Bank Cash Balance', '=SUMIFS(Accounts!E:E, Accounts!D:D, TRUE)', '', '', '', '', ''],
    ['Liquid Investments', '=SUMIFS(Holdings!L:L, Holdings!D:D, "Liquid")', '', '', '', '', ''],
    ['Non-Liquid Investments', '=SUMIFS(Holdings!L:L, Holdings!D:D, "Non-Liquid")', '', '', '', '', ''],
    ['Liabilities', '=IFERROR(VALUE(VLOOKUP("LIABILITIES_AMOUNT", Settings!A:B, 2, FALSE)), 0)', '', '', '', '', ''],
    ['Total Net Worth', '=B3+B4+B5-B6', '', '', '', '', '']
  ];
  sheet.getRange(2, 1, kpis.length, 7).setValues(kpis);
  sheet.getRange('B3:B7').setNumberFormat('"₹"#,##,##0.00');
  applyDropdownValidation(sheet, 'B2', BENCHMARK_CATALOG.map(function(b) { return b.id; }));

  // Goals table
  sheet.getRange('A10:E10').setValues([['Goal', 'Target (₹)', 'Saved (₹)', 'Remaining (₹)', 'Progress']]);
  sheet.getRange('A10:E10').setBackground('#1e293b').setFontColor('#ffffff').setFontWeight('bold');
  sheet.getRange('A11').setFormula('=IFERROR(QUERY(Goals!B2:H, "SELECT B, C, F, G, H WHERE B IS NOT NULL", 0), "")');
  sheet.getRange('B11:D100').setNumberFormat('"₹"#,##,##0.00');
  sheet.getRange('E11:E100').setNumberFormat('0.0%');

  // Mutual Funds & Shares vs Benchmark summary table
  sheet.getRange('A22:G22').setValues([
    ['Holding Name', 'Asset Class', 'Current Value (₹)', 'Asset Return %', 'Benchmark Return %', 'Alpha %', 'Status']
  ]);
  sheet.getRange('A22:G22').setBackground('#1e293b').setFontColor('#ffffff').setFontWeight('bold');
  sheet.getRange('A23').setFormula(
    '=IFERROR(QUERY(Holdings!B2:R, "SELECT B, C, L, O, P, Q, R WHERE B IS NOT NULL", 0), "")'
  );
  sheet.getRange('C23:C200').setNumberFormat('"₹"#,##,##0.00');
  sheet.getRange('D23:F200').setNumberFormat('0.00"%"');

  if (typeof SpreadsheetApp.newConditionalFormatRule === 'function') {
    var greenRule = SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=OR($G23="Beating",$G23="Matching")')
      .setBackground('#dcfce7')
      .setFontColor('#166534')
      .setRanges([sheet.getRange('A23:G200')])
      .build();
    var redRule = SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=$G23="Underperforming"')
      .setBackground('#fee2e2')
      .setFontColor('#991b1b')
      .setRanges([sheet.getRange('A23:G200')])
      .build();
    applyConditionalRules(sheet, [greenRule, redRule]);
  }
}

/**
 * Adds Finance Tracker menu to Google Sheets UI.
 */
function onOpen() {
  var ui = SpreadsheetApp.getUi();
  ui.createMenu('Finance Tracker')
    .addItem('Sync Gmail Now', 'syncGmailFromMenu')
    .addItem('Run 7 PM Evening Check', 'runDailyEveningCheck')
    .addItem('Refresh Market Prices & Benchmarks', 'refreshMarketPricesAndBenchmarks')
    .addSeparator()
    .addItem('Open 1-Tap Web Dashboard Link', 'showWebAppLinkDialog')
    .addItem('Configure Telegram & Web App URL', 'showConfigureSecretsPrompt')
    .addItem('Set / Rotate 1-Tap Access Key', 'showSetAccessKeyPrompt')
    .addItem('Install Daily Triggers (Hourly + 7 PM + 9 PM)', 'setupTriggers')
    .addItem('Initialize / Repair Sheets', 'setupFinanceTracker')
    .addToUi();
}

function ensureAccessKey_() {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty(SCRIPT_PROP_KEYS.ACCESS_KEY);
  if (!key) {
    key = (Utilities.getUuid() + Utilities.getUuid().slice(0, 8)).replace(/-/g, '');
    props.setProperty(SCRIPT_PROP_KEYS.ACCESS_KEY, key);
  }
  return key;
}

function rotateAccessKey_() {
  var key = (Utilities.getUuid() + Utilities.getUuid().slice(0, 8)).replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty(SCRIPT_PROP_KEYS.ACCESS_KEY, key);
  return key;
}

function isValidAccessKey_(providedKey) {
  var stored = PropertiesService.getScriptProperties().getProperty(SCRIPT_PROP_KEYS.ACCESS_KEY);
  var a = String(stored || '');
  var b = String(providedKey || '').trim();
  if (!a || a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function requireAccessKey_(providedKey) {
  if (!isValidAccessKey_(providedKey)) {
    throw new Error('Unauthorized: Invalid or missing Access Key.');
  }
}

function getWebAppBaseUrl_() {
  var stored = PropertiesService.getScriptProperties().getProperty(SCRIPT_PROP_KEYS.WEB_APP_URL) || '';
  if (stored) return stored.split('?')[0];
  try {
    if (ScriptApp && typeof ScriptApp.getService === 'function') {
      var svc = ScriptApp.getService();
      if (svc && typeof svc.getUrl === 'function') {
        var svcUrl = svc.getUrl() || '';
        if (svcUrl) return svcUrl.split('?')[0];
      }
    }
  } catch (err) {
    // Ignore when not deployed yet
  }
  return '';
}

function buildWebAppUrl_(page, includeKey, overrideBaseUrl) {
  var rawBase = overrideBaseUrl ? String(overrideBaseUrl).split('?')[0] : getWebAppBaseUrl_();
  if (!rawBase) return '';
  var params = [];
  if (page && page !== 'overview') {
    params.push('page=' + encodeURIComponent(page));
  }
  if (includeKey !== false) {
    params.push('key=' + encodeURIComponent(ensureAccessKey_()));
  }
  return params.length ? rawBase + '?' + params.join('&') : rawBase;
}

function syncGmailFromMenu() {
  var ui = SpreadsheetApp.getUi();
  try {
    var res = syncGmailTransactions();
    ui.alert(
      'Gmail Sync Complete\n\n' +
      'Messages scanned: ' + res.scannedMessages + '\n' +
      'New transactions imported: ' + res.importedCount + '\n' +
      'Duplicates skipped: ' + res.skippedDuplicates + '\n' +
      'New pending categorizations: ' + res.newPendingCount + '\n' +
      'Accounts updated: ' + res.updatedAccounts
    );
  } catch (err) {
    ui.alert('Gmail Sync Failed:\n\n' + (err && err.message ? err.message : String(err)));
    throw err;
  }
}

/**
 * Simple onEdit trigger: if the user categorizes a Pending transaction directly in the Sheet,
 * mark it Categorized immediately so it is never asked again.
 */
function onEdit(e) {
  if (!e || !e.range) return;
  var sheet = e.range.getSheet();
  var sheetName = sheet.getName();

  if (sheetName === SHEET_NAMES.ACCOUNTS) {
    var acctColMap = getColIndexMap(HEADERS.ACCOUNTS);
    if (e.range.getColumn() === acctColMap.LatestBalance + 1 && e.range.getRow() >= 2) {
      var rawBal = String(e.value !== undefined ? e.value : e.range.getValue()).trim();
      var nowTs = formatIstDateTime(new Date());
      if (rawBal !== '') {
        sheet.getRange(e.range.getRow(), acctColMap.BalanceMode + 1).setValue('Manual');
        sheet.getRange(e.range.getRow(), acctColMap.BalanceUpdatedAt + 1).setValue(nowTs);
        sheet.getRange(e.range.getRow(), acctColMap.ManualAnchorAt + 1).setValue(nowTs);
        sheet.getRange(e.range.getRow(), acctColMap.BalanceSourceSubject + 1).setValue('Manual Sheet Edit');
      }
    }
    return;
  }

  if (sheetName !== SHEET_NAMES.TRANSACTIONS) return;
  var colMap = getColIndexMap(HEADERS.TRANSACTIONS);
  var categoryCol = colMap.Category + 1;
  if (e.range.getColumn() !== categoryCol || e.range.getRow() < 2) return;

  var val = String(e.value || '').trim();
  if (val && val !== 'Uncategorized') {
    var statusCell = sheet.getRange(e.range.getRow(), colMap.Status + 1);
    var catAtCell = sheet.getRange(e.range.getRow(), colMap.CategorizedAt + 1);
    statusCell.setValue(TX_STATUS.CATEGORIZED);
    catAtCell.setValue(formatIstDateTime(new Date()));
  }
}

function showWebAppLinkDialog() {
  var oneTapUrl = buildWebAppUrl_('overview', true);
  var key = ensureAccessKey_();
  var ui = SpreadsheetApp.getUi();
  if (!oneTapUrl) {
    ui.alert(
      'Web App URL is not set yet.\n\n1. Deploy as Web App (Execute as: Me, Who has access: Anyone).\n2. Save the /exec URL in Configure Telegram & Web App URL.\n\nYour current Access Key is:\n' + key
    );
    return;
  }
  ui.alert(
    'Your private 1-Tap Web App URL (bookmark this on your phone):\n\n' +
    oneTapUrl +
    '\n\nKeep this link secret. You can rotate the key anytime via Set / Rotate 1-Tap Access Key.'
  );
}

function showSetAccessKeyPrompt() {
  var ui = SpreadsheetApp.getUi();
  var current = ensureAccessKey_();
  var res = ui.prompt(
    '1-Tap Access Key',
    'Current key: ' + current + '\n\nEnter a custom key (min 8 chars), type ROTATE for a new random key, or Cancel to keep existing:',
    ui.ButtonSet.OK_CANCEL
  );
  if (res.getSelectedButton() !== ui.Button.OK) return;
  var txt = res.getResponseText().trim();
  if (!txt) return;

  var newKey;
  if (txt.toUpperCase() === 'ROTATE') {
    newKey = rotateAccessKey_();
  } else {
    if (txt.length < 8) {
      ui.alert('Access Key must be at least 8 characters long.');
      return;
    }
    PropertiesService.getScriptProperties().setProperty(SCRIPT_PROP_KEYS.ACCESS_KEY, txt);
    newKey = txt;
  }
  ui.alert('Updated 1-Tap Access Key!\n\nNew 1-Tap URL:\n' + (buildWebAppUrl_('overview', true) || ('?key=' + newKey)));
}

function showConfigureSecretsPrompt() {
  var ui = SpreadsheetApp.getUi();
  var props = PropertiesService.getScriptProperties();

  var tokenRes = ui.prompt('Telegram Bot Token (from @BotFather)', 'Leave blank to keep existing:', ui.ButtonSet.OK_CANCEL);
  if (tokenRes.getSelectedButton() === ui.Button.OK && tokenRes.getResponseText().trim()) {
    props.setProperty(SCRIPT_PROP_KEYS.TELEGRAM_BOT_TOKEN, tokenRes.getResponseText().trim());
  }

  var chatRes = ui.prompt('Telegram Chat ID', 'Leave blank to keep existing:', ui.ButtonSet.OK_CANCEL);
  if (chatRes.getSelectedButton() === ui.Button.OK && chatRes.getResponseText().trim()) {
    props.setProperty(SCRIPT_PROP_KEYS.TELEGRAM_CHAT_ID, chatRes.getResponseText().trim());
  }

  var urlRes = ui.prompt('Deployed Web App URL (/exec)', 'Leave blank to keep existing:', ui.ButtonSet.OK_CANCEL);
  if (urlRes.getSelectedButton() === ui.Button.OK && urlRes.getResponseText().trim()) {
    props.setProperty(SCRIPT_PROP_KEYS.WEB_APP_URL, urlRes.getResponseText().trim().split('?')[0]);
  }

  ensureAccessKey_();
  ui.alert('Saved configuration securely to Script Properties.');
}
