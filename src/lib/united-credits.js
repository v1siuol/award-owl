import { findDate } from './dates.js';
import { htmlToLines, htmlWithinClass } from './text.js';

export const UNITED_WALLET_CLASS = 'Wallet-TravelCredit-styles__travelCreditContainer--';
export const UNITED_TRAVEL_BANK_BALANCE_CLASS = 'MyAccountTravelBank-BalanceSummary-styles__todayBalance--';
export const UNITED_TRAVEL_BANK_TABLE_CLASS = 'MyAccountTravelBank-BalanceSummary-styles__balanceTable--';
// My United shows the TravelBank total twice: in the account summary, and on Wallet's TravelBank card.
export const UNITED_OVERVIEW_TRAVEL_BANK_CLASSES = ['TravelBankComponent__travelBankPoints--', 'MyUnited-TravelBank-styles__travelBankBalance--'];

const FIAT = '(?:USD|CAD|EUR|GBP|AUD|JPY|MXN)';
const AMOUNT = '(\\d{1,3}(?:,\\d{3})+(?:\\.\\d{1,2})?|\\d+(?:\\.\\d{1,2})?)';
const moneyRe = new RegExp(`(${FIAT}\\s*\\$?|CA\\$|US\\$|A\\$|[$€£])\\s*${AMOUNT}|\\b${AMOUNT}\\s+(${FIAT})\\b`, 'i');
const symbolCurrency = { '$': 'USD', 'US$': 'USD', 'CA$': 'CAD', 'A$': 'AUD', '€': 'EUR', '£': 'GBP' };
const expiryLabel = /\b(expir(?:es?|ation|y)(?: date| on)?|travel by|book by|use by|valid (?:until|through))\b\s*:?\s*/i;

function readMoney(text) {
  const m = text.match(moneyRe);
  if (!m) return null;
  const marker = (m[1] || m[4]).toUpperCase().trim();
  const currency = symbolCurrency[marker] || marker.replace(/\s*\$$/, '');
  return { amount: Number((m[2] || m[3]).replace(/,/g, '')), currency };
}

function creditEntries(items) {
  const counts = new Map();
  return items.filter((item) => item.amount > 0).sort((a, b) => a.amount - b.amount).map((item) => {
    // Keep the ID tied to the deadline, so a partial redemption is a balance change.
    const key = `${item.type}|${item.currency}|${item.expiresAt || 'unknown'}`;
    const number = (counts.get(key) || 0) + 1;
    counts.set(key, number);
    return { id: `${key}|${number}`, ...item };
  });
}

function parseExpiry(lines) {
  for (const [index, line] of lines.entries()) {
    const m = expiryLabel.exec(line);
    if (!m) continue;
    const expiresAt = findDate(line.slice(m.index + m[0].length)) || findDate(lines[index + 1]);
    if (!expiresAt) continue;
    const deadlineLabel = /^travel/i.test(m[1]) ? '出发截止' : /^book/i.test(m[1]) ? '预订截止' : '到期'; // t() where shown
    return { expiresAt, deadlineLabel };
  }
  return null;
}

function readWalletEntry(lines, label, type) {
  // The Wallet may show an original value and remaining balance. Use the remaining amount if present.
  const preferred = lines.findIndex((line) => /\b(?:remaining|available)(?:\s+(?:value|balance|amount|credit))?\b/i.test(line));
  const amountLines = preferred === -1 ? lines : lines.slice(preferred, preferred + 2);
  const money = amountLines.map(readMoney).find(Boolean);
  const expiry = parseExpiry(lines);
  return money && expiry ? { label, type, ...money, ...expiry } : null;
}

export function readUnitedWalletCredits(source, capturedAt) {
  const section = htmlWithinClass(source, UNITED_WALLET_CLASS);
  if (section == null) return null;
  const lines = htmlToLines(section);
  if (lines.some((line) => /^you have no travel credits?\.?$/i.test(line))) return { entries: [], capturedAt };

  const entries = [];
  const headings = [];
  for (const [index, line] of lines.entries()) {
    if (/^(?:future )?flight credit\b(?!\s+(?:number|pin|balance|amount|value)\b)/i.test(line)) {
      headings.push({ index, label: 'Future Flight Credit', type: 'flight-credit' });
    } else if (/^(?:electronic )?travel (?:credit )?certificate\b(?!\s+(?:number|pin|balance|amount|value)\b)/i.test(line)) {
      headings.push({ index, label: 'Travel Certificate', type: 'travel-certificate' });
    }
  }
  for (const [index, heading] of headings.entries()) {
    const entry = readWalletEntry(lines.slice(heading.index, headings[index + 1]?.index), heading.label, heading.type);
    if (!entry) return null;
    entries.push(entry);
  }
  if (!headings.length) {
    // Some accounts use a generic card label. Accept it only when the visible amount and expiry are unambiguous.
    if (lines.filter((line) => readMoney(line)).length !== 1 || lines.filter((line) => expiryLabel.test(line)).length !== 1) return null;
    const entry = readWalletEntry(lines, 'United Travel Credit', 'travel-credit');
    if (!entry) return null;
    entries.push(entry);
  }
  return { entries: creditEntries(entries), capturedAt };
}

const moneyWithin = (source, fragment) => {
  const html = htmlWithinClass(source, fragment);
  return html == null ? null : htmlToLines(html).map(readMoney).find(Boolean) ?? null;
};

// A zero balance has no dated amounts: none are kept from before.
const travelBankCredit = (balance, capturedAt) => ({ balance, capturedAt,
  ...(balance.amount === 0 && { entries: [], entriesCapturedAt: capturedAt }) });

// The TravelBank total as My United shows it (no expiry rows there), or null when it shows none.
export function readUnitedOverviewTravelBank(source, capturedAt) {
  const balance = UNITED_OVERVIEW_TRAVEL_BANK_CLASSES.map((fragment) => moneyWithin(source, fragment)).find(Boolean);
  return balance ? travelBankCredit(balance, capturedAt) : null;
}

export function readUnitedTravelBank(source, capturedAt) {
  const balance = moneyWithin(source, UNITED_TRAVEL_BANK_BALANCE_CLASS);
  if (!balance) return null;

  const credit = travelBankCredit(balance, capturedAt);
  if (balance.amount === 0) return credit;
  const table = htmlWithinClass(source, UNITED_TRAVEL_BANK_TABLE_CLASS);
  if (!table) return credit;

  const entries = [];
  for (const row of table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)];
    if (!cells.length) continue;
    const expiresAt = findDate(htmlToLines(cells[0][1]).join(' '));
    const money = cells[1] && readMoney(htmlToLines(cells[1][1]).join(' '));
    if (!expiresAt || !money) return credit;
    entries.push({ type: 'travel-bank', label: 'TravelBank', expiresAt, ...money });
  }
  return entries.length ? { ...credit, entries: creditEntries(entries), entriesCapturedAt: capturedAt } : credit;
}
