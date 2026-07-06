#!/usr/bin/env node
'use strict';

const fs   = require('fs');
const path = require('path');

const VERSION = '1.0.0';

// ─── ANSI ─────────────────────────────────────────────────────────────────────
const isTTY  = process.stdout.isTTY;
const c      = (code, t) => isTTY ? `\x1b[${code}m${t}\x1b[0m` : t;
const bold   = t => c('1',  t);
const dim    = t => c('2',  t);
const red    = t => c('31', t);
const green  = t => c('32', t);
const yellow = t => c('33', t);
const cyan   = t => c('36', t);
const blue   = t => c('34', t);

// ─── CSV parser ───────────────────────────────────────────────────────────────
function parseCSV(content, delimiter = ',') {
  const rows = [];
  let row = [], field = '', inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const ch   = content[i];
    const next = content[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') { field += '"'; i++; }
      else if (ch === '"')            { inQuotes = false; }
      else                            { field += ch; }
    } else {
      if (ch === '"')                 { inQuotes = true; }
      else if (ch === delimiter)      { row.push(field); field = ''; }
      else if (ch === '\n' || (ch === '\r' && next === '\n')) {
        if (ch === '\r') i++;
        row.push(field); field = '';
        if (row.some(Boolean) || rows.length > 0) rows.push(row);
        row = [];
      } else {
        field += ch;
      }
    }
  }
  if (field || row.length) { row.push(field); if (row.some(Boolean)) rows.push(row); }

  return rows;
}

function detectDelimiter(firstLine) {
  const counts = {
    ',':  (firstLine.match(/,/g) || []).length,
    '\t': (firstLine.match(/\t/g) || []).length,
    ';':  (firstLine.match(/;/g) || []).length,
    '|':  (firstLine.match(/\|/g) || []).length,
  };
  return Object.entries(counts).sort(([, a], [, b]) => b - a)[0][0];
}

// ─── Type inference ───────────────────────────────────────────────────────────
function inferType(values) {
  const nonEmpty = values.filter(v => v.trim() !== '');
  if (!nonEmpty.length) return 'empty';

  const nums = nonEmpty.filter(v => !isNaN(Number(v)) && v.trim() !== '');
  if (nums.length === nonEmpty.length) return 'number';

  const datePatterns = [
    /^\d{4}-\d{2}-\d{2}$/,
    /^\d{2}\/\d{2}\/\d{4}$/,
    /^\d{2}-\d{2}-\d{4}$/,
  ];
  const dates = nonEmpty.filter(v => datePatterns.some(p => p.test(v.trim())));
  if (dates.length / nonEmpty.length > 0.8) return 'date';

  const bools = nonEmpty.filter(v => ['true', 'false', 'yes', 'no', '1', '0'].includes(v.toLowerCase().trim()));
  if (bools.length === nonEmpty.length) return 'boolean';

  return 'string';
}

function typeColor(t) {
  return t === 'number' ? cyan(t) : t === 'date' ? yellow(t) : t === 'boolean' ? blue(t) : t === 'empty' ? dim(t) : dim(t);
}

// ─── Stats ────────────────────────────────────────────────────────────────────
function colStats(values, type) {
  const nonEmpty = values.filter(v => v.trim() !== '');
  const missing  = values.length - nonEmpty.length;

  if (type === 'number') {
    const nums = nonEmpty.map(Number);
    const min  = Math.min(...nums);
    const max  = Math.max(...nums);
    const avg  = nums.reduce((s, n) => s + n, 0) / nums.length;
    return { min: min.toLocaleString(), max: max.toLocaleString(), avg: avg.toFixed(2), missing };
  }

  // String: unique count, most common value
  const freq = {};
  for (const v of nonEmpty) freq[v] = (freq[v] || 0) + 1;
  const unique = Object.keys(freq).length;
  const topVal = Object.entries(freq).sort(([, a], [, b]) => b - a)[0];

  return { unique, top: topVal ? topVal[0].slice(0, 20) : '—', topCount: topVal ? topVal[1] : 0, missing };
}

// ─── Table renderer ───────────────────────────────────────────────────────────
function renderTable(headers, rows, maxRows, colWidths) {
  const lines = [];
  const sep   = colWidths.map(w => '─'.repeat(w + 2)).join('┼');

  // Header
  lines.push('┌' + colWidths.map(w => '─'.repeat(w + 2)).join('┬') + '┐');
  lines.push('│' + headers.map((h, i) => ' ' + bold(h.slice(0, colWidths[i]).padEnd(colWidths[i])) + ' ').join('│') + '│');
  lines.push('├' + sep + '┤');

  // Rows
  for (const row of rows.slice(0, maxRows)) {
    lines.push('│' + row.map((cell, i) => {
      const w = colWidths[i];
      const v = String(cell ?? '').slice(0, w);
      const padded = v.padEnd(w);
      const isNum = !isNaN(Number(v)) && v.trim() !== '';
      return ' ' + (isNum ? cyan(padded) : padded) + ' ';
    }).join('│') + '│');
  }

  lines.push('└' + colWidths.map(w => '─'.repeat(w + 2)).join('┴') + '┘');
  return lines;
}

// ─── CLI ──────────────────────────────────────────────────────────────────────
const args        = process.argv.slice(2);
const flags       = new Set(args.filter(a => a.startsWith('-')));
const VALUE_FLAGS  = new Set(['--rows', '--cols', '--delimiter']);
const positional = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith('-')) { if (VALUE_FLAGS.has(args[i])) i++; }
  else positional.push(args[i]);
}

function getFlag(f) {
  const i = args.indexOf(f);
  return i !== -1 ? args[i + 1] : null;
}

if (flags.has('--version') || flags.has('-v')) {
  console.log(`csv-peek v${VERSION}`); process.exit(0);
}

if (flags.has('--help') || flags.has('-h') || !positional.length) {
  console.log(`
${bold('csv-peek')} — Preview and analyze CSV files in the terminal

${bold('USAGE')}
  csv-peek <file> [options]

${bold('OPTIONS')}
  --rows <n>       Show N data rows (default: 10)
  --stats          Show column statistics
  --delimiter <d>  Force delimiter (, ; | tab) — auto-detected by default
  --cols <list>    Show only specific columns: --cols "name,email,age"
  --json           Output as JSON
  --version        Show version
  --help           Show this help

${bold('EXAMPLES')}
  csv-peek data.csv
  csv-peek data.csv --rows 20 --stats
  csv-peek data.csv --cols "name,email"
  csv-peek data.tsv --delimiter tab
  csv-peek data.csv --json
`);
  process.exit(!positional.length ? 1 : 0);
}

const filePath  = path.resolve(positional[0]);
const maxRows   = parseInt(getFlag('--rows') || '10', 10);
const showStats = flags.has('--stats');
const asJson    = flags.has('--json');
const colFilter = getFlag('--cols') ? getFlag('--cols').split(',').map(s => s.trim()) : null;
let   delimiter = getFlag('--delimiter');
if (delimiter === 'tab') delimiter = '\t';

if (!fs.existsSync(filePath)) {
  console.error(red(`\nFile not found: ${filePath}\n`)); process.exit(1);
}

const stat    = fs.statSync(filePath);
const content = fs.readFileSync(filePath, 'utf8');

// Auto-detect delimiter
if (!delimiter) {
  const firstLine = content.split('\n')[0];
  delimiter = detectDelimiter(firstLine);
}

const allRows = parseCSV(content, delimiter);
if (allRows.length < 2) {
  console.error(yellow(`\nFile appears empty or has only one row.\n`)); process.exit(1);
}

let headers  = allRows[0].map(h => h.trim());
let dataRows = allRows.slice(1).filter(r => r.some(v => v.trim()));

// Filter columns
let colIndices = headers.map((_, i) => i);
if (colFilter) {
  colIndices = colFilter.map(n => {
    const i = headers.findIndex(h => h.toLowerCase() === n.toLowerCase());
    if (i === -1) { console.error(yellow(`  Warning: column "${n}" not found`)); return null; }
    return i;
  }).filter(i => i !== null);
  headers  = colIndices.map(i => headers[i]);
  dataRows = dataRows.map(r => colIndices.map(i => r[i] ?? ''));
}

// Infer types
const colTypes = headers.map((_, colIdx) => {
  const values = dataRows.map(r => r[colIdx] ?? '');
  return inferType(values);
});

if (asJson) {
  const objects = dataRows.map(row =>
    Object.fromEntries(headers.map((h, i) => [h, row[i] ?? '']))
  );
  console.log(JSON.stringify({ file: filePath, rows: allRows.length - 1, columns: headers.length, delimiter, data: objects }, null, 2));
  process.exit(0);
}

// Display
const delSymbol = delimiter === '\t' ? 'tab' : delimiter;
const fmtSize   = (b) => b < 1024 ? `${b}B` : b < 1024**2 ? `${(b/1024).toFixed(1)}KB` : `${(b/1024**2).toFixed(2)}MB`;

console.log(`\n${bold('csv-peek')}  ${cyan(path.basename(filePath))}`);
console.log(dim(`  ${(allRows.length - 1).toLocaleString('en-US')} rows · ${headers.length} columns · delimiter: "${delSymbol}" · ${fmtSize(stat.size)}\n`));

// Column types line
console.log('  ' + headers.map((h, i) => `${h}${dim(':' + colTypes[i])}`).join('  '));
console.log();

// Compute column widths
const colWidths = headers.map((h, i) => {
  const dataW = Math.max(...dataRows.slice(0, maxRows + 5).map(r => String(r[i] ?? '').length));
  return Math.min(Math.max(h.length, dataW, 4), 28);
});

// Render table
const tableLines = renderTable(headers, dataRows, maxRows, colWidths);
for (const line of tableLines) console.log('  ' + line);

const shown = Math.min(maxRows, dataRows.length);
if (dataRows.length > maxRows)
  console.log(dim(`\n  Showing ${shown} of ${dataRows.length} rows. Use --rows ${dataRows.length} to see all.`));

// Stats
if (showStats) {
  console.log(`\n${bold('Column Statistics')}\n`);
  for (let i = 0; i < headers.length; i++) {
    const values = dataRows.map(r => r[i] ?? '');
    const stats  = colStats(values, colTypes[i]);
    const type   = typeColor(colTypes[i]);
    console.log(`  ${bold(headers[i].padEnd(20))} ${type}`);
    if (colTypes[i] === 'number') {
      console.log(dim(`    min: ${stats.min}  max: ${stats.max}  avg: ${stats.avg}  missing: ${stats.missing}`));
    } else {
      console.log(dim(`    unique: ${stats.unique}  top: "${stats.top}" (${stats.topCount}×)  missing: ${stats.missing}`));
    }
  }
}

console.log();
