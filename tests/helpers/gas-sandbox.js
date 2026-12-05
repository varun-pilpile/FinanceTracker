const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

function colLettersToIndex(letters) {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx; // 1-based
}

function parseA1(a1) {
  const parts = String(a1).split(':');
  const parsePart = (p) => {
    const m = /^([A-Z]+)(\d*)$/i.exec(p.trim());
    if (!m) return { col: 1, row: 1 };
    return {
      col: colLettersToIndex(m[1].toUpperCase()),
      row: m[2] ? parseInt(m[2], 10) : null
    };
  };
  const start = parsePart(parts[0]);
  const end = parts[1] ? parsePart(parts[1]) : start;
  return {
    startRow: start.row || 1,
    startCol: start.col,
    endRow: end.row || 1000,
    endCol: end.col
  };
}

class MockRange {
  constructor(sheet, startRow, startCol, numRows, numCols) {
    this.sheet = sheet;
    this.startRow = startRow;
    this.startCol = startCol;
    this.numRows = numRows;
    this.numCols = numCols;
  }

  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const rowArr = [];
      const rowData = this.sheet._rows[this.startRow - 1 + r] || [];
      for (let c = 0; c < this.numCols; c++) {
        const val = rowData[this.startCol - 1 + c];
        rowArr.push(val !== undefined ? val : '');
      }
      out.push(rowArr);
    }
    return out;
  }

  setValues(values) {
    for (let r = 0; r < values.length; r++) {
      const targetRow = this.startRow - 1 + r;
      if (!this.sheet._rows[targetRow]) this.sheet._rows[targetRow] = [];
      for (let c = 0; c < values[r].length; c++) {
        this.sheet._rows[targetRow][this.startCol - 1 + c] = values[r][c];
      }
    }
    return this;
  }

  getValue() {
    return this.getValues()[0][0];
  }

  setValue(val) {
    return this.setValues([[val]]);
  }

  setFormula(formula) {
    return this.setValue(formula);
  }

  clearContent() {
    for (let r = 0; r < this.numRows; r++) {
      const targetRow = this.startRow - 1 + r;
      if (!this.sheet._rows[targetRow]) continue;
      for (let c = 0; c < this.numCols; c++) {
        this.sheet._rows[targetRow][this.startCol - 1 + c] = '';
      }
    }
    return this;
  }

  getSheet() { return this.sheet; }
  getRow() { return this.startRow; }
  getColumn() { return this.startCol; }
  setNumberFormat() { return this; }
  setBackground() { return this; }
  setFontColor() { return this; }
  setFontWeight() { return this; }
  setFontSize() { return this; }
  setDataValidation() { return this; }
}

class MockSheet {
  constructor(name) {
    this.name = name;
    this._rows = [];
    this._conditionalRules = [];
    this._frozenRows = 0;
  }

  getName() { return this.name; }

  getLastRow() {
    for (let r = this._rows.length - 1; r >= 0; r--) {
      if (this._rows[r] && this._rows[r].some(v => v !== '' && v !== null && v !== undefined)) {
        return r + 1;
      }
    }
    return 0;
  }

  getLastColumn() {
    let maxCol = 0;
    for (let r = 0; r < this._rows.length; r++) {
      if (this._rows[r]) {
        maxCol = Math.max(maxCol, this._rows[r].length);
      }
    }
    return maxCol;
  }

  getRange(rowOrA1, col, numRows, numCols) {
    if (typeof rowOrA1 === 'string') {
      const parsed = parseA1(rowOrA1);
      const rCount = Math.max(1, (parsed.endRow - parsed.startRow) + 1);
      const cCount = Math.max(1, (parsed.endCol - parsed.startCol) + 1);
      return new MockRange(this, parsed.startRow, parsed.startCol, rCount, cCount);
    }
    return new MockRange(this, rowOrA1, col, numRows || 1, numCols || 1);
  }

  setFrozenRows(n) { this._frozenRows = n; }
  clear() { this._rows = []; }
  setConditionalFormatRules(rules) { this._conditionalRules = rules; }
  getConditionalFormatRules() { return this._conditionalRules; }
}

class MockSpreadsheet {
  constructor() {
    this._sheets = {};
  }
  getSheetByName(name) { return this._sheets[name] || null; }
  insertSheet(name) {
    const s = new MockSheet(name);
    this._sheets[name] = s;
    return s;
  }
  getSheets() { return Object.values(this._sheets); }
}

function makeChainBuilder(base = {}) {
  const proxy = new Proxy(base, {
    get(target, prop) {
      if (prop === 'build') return () => ({ ...target });
      if (prop in target) return target[prop];
      return (...args) => {
        target[prop] = args;
        return proxy;
      };
    }
  });
  return proxy;
}

function formatDateInTz(date, tz, pattern) {
  const d = date instanceof Date ? date : new Date(date);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz || 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(d);

  const map = {};
  parts.forEach(p => { map[p.type] = p.value; });
  const hour = map.hour === '24' ? '00' : map.hour;

  if (pattern === 'yyyy-MM-dd') return `${map.year}-${map.month}-${map.day}`;
  if (pattern === 'yyyy-MM') return `${map.year}-${map.month}`;
  if (pattern === 'yyyy-MM-dd HH:mm:ss') return `${map.year}-${map.month}-${map.day} ${hour}:${map.minute}:${map.second}`;
  return `${map.year}-${map.month}-${map.day}`;
}

function createGasSandbox(overrides = {}) {
  const spreadsheet = new MockSpreadsheet();
  const scriptPropsStore = { ...(overrides.initialProperties || {}) };
  const cacheStore = {};
  const gmailThreads = overrides.gmailThreads || [];
  const gmailLabels = {};
  const triggers = [];
  const fetchLog = [];

  const fetchHandler = overrides.fetchHandler || (() => ({
    getResponseCode: () => 200,
    getContentText: () => JSON.stringify({ ok: true, result: { message_id: 1 } })
  }));

  const context = {
    console,
    Date,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    JSON,
    RegExp,
    Error,
    isFinite,
    isNaN,
    parseInt,
    parseFloat,
    encodeURIComponent,
    decodeURIComponent,
    SpreadsheetApp: {
      getActiveSpreadsheet: () => spreadsheet,
      newDataValidation: () => makeChainBuilder({}),
      newConditionalFormatRule: () => makeChainBuilder({}),
      getUi: () => ({
        createMenu: () => makeChainBuilder({}),
        alert: () => {},
        prompt: () => ({ getSelectedButton: () => 'CANCEL', getResponseText: () => '' }),
        ButtonSet: { OK_CANCEL: 'OK_CANCEL' },
        Button: { OK: 'OK' }
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (k in scriptPropsStore ? scriptPropsStore[k] : null),
        setProperty: (k, v) => { scriptPropsStore[k] = String(v); },
        getProperties: () => ({ ...scriptPropsStore })
      })
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (k in cacheStore ? cacheStore[k] : null),
        put: (k, v) => { cacheStore[k] = String(v); }
      })
    },
    GmailApp: {
      getUserLabelByName: (name) => gmailLabels[name] || null,
      createLabel: (name) => {
        gmailLabels[name] = { getName: () => name };
        return gmailLabels[name];
      },
      search: () => gmailThreads
    },
    UrlFetchApp: {
      fetch: (url, params) => {
        fetchLog.push({ url, params });
        return fetchHandler(url, params);
      }
    },
    ScriptApp: {
      getService: () => ({
        getUrl: () => 'https://script.google.com/macros/s/MOCK/exec'
      }),
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => {
        const idx = triggers.indexOf(t);
        if (idx !== -1) triggers.splice(idx, 1);
      },
      newTrigger: (fn) => ({
        timeBased: () => ({
          everyHours: () => ({ create: () => triggers.push({ getHandlerFunction: () => fn }) }),
          atHour: () => ({
            everyDays: () => ({
              inTimezone: () => ({ create: () => triggers.push({ getHandlerFunction: () => fn }) }),
              create: () => triggers.push({ getHandlerFunction: () => fn })
            })
          })
        })
      })
    },
    Utilities: {
      formatDate: (date, tz, pattern) => formatDateInTz(date, tz, pattern),
      getUuid: () => crypto.randomUUID()
    },
    HtmlService: {
      createTemplateFromFile: (file) => ({
        evaluate: () => ({
          setTitle: () => ({
            addMetaTag: () => ({ file, authorized: true })
          })
        })
      }),
      createHtmlOutput: (html) => ({
        setTitle: () => ({
          addMetaTag: () => ({ html, authorized: false })
        })
      }),
      createHtmlOutputFromFile: (file) => ({
        getContent: () => fs.readFileSync(path.join(__dirname, '../../src', `${file}.html`), 'utf8')
      })
    }
  };

  vm.createContext(context);

  const srcDir = path.join(__dirname, '../../src');
  const files = [
    'Config.js',
    'SheetSchema.js',
    'EmailParser.js',
    'Categorizer.js',
    'GmailSync.js',
    'StatementImporter.js',
    'Notifications.js',
    'MarketData.js',
    'Investments.js',
    'WebApp.js'
  ];

  for (const file of files) {
    const code = fs.readFileSync(path.join(srcDir, file), 'utf8');
    vm.runInContext(code, context, { filename: file });
  }

  return {
    ctx: context,
    spreadsheet,
    scriptPropsStore,
    fetchLog,
    triggers,
    setGmailThreads(newThreads) {
      gmailThreads.length = 0;
      gmailThreads.push(...newThreads);
    }
  };
}

function makeMockThread(threadId, messages) {
  const labels = [];
  const msgObjs = messages.map(m => ({
    getId: () => m.messageId,
    getDate: () => (m.date instanceof Date ? m.date : new Date(m.date)),
    getFrom: () => m.from || '',
    getSubject: () => m.subject || '',
    getPlainBody: () => (m.plainBody !== undefined ? m.plainBody : (m.body || '')),
    getBody: () => (m.htmlBody !== undefined ? m.htmlBody : (m.body || ''))
  }));
  return {
    getId: () => threadId,
    getMessages: () => msgObjs,
    addLabel: (lbl) => labels.push(lbl),
    _labels: labels
  };
}

module.exports = { createGasSandbox, makeMockThread };
