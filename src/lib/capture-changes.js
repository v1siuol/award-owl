import { creditAmount, rewardEntries, rewardLabel } from './awards.js';
import { programById } from './programs.js';
import { expiryIsFar } from './expiry.js';
import { tierDeadline, tierGapText } from './tiers.js';
import { premierDeadline, premierGapText } from './united-benefits.js';
import { trackedUnitedRecord } from './united-tracking.js';

const formatPoints = (balance) => balance.toLocaleString('en-US');
const expiryText = (points) =>
  points?.expiryExempt ? '不过期' : points?.expiresAt ? `${points.expiresAt}${points.expiresInferred ? '（推算）' : ''}` : null;

// True when the TravelBank expiry rows add up to the whole balance.
export function travelBankCovered(credit) {
  const { balance, entries } = credit || {};
  if (!balance || !entries?.length) return false;
  const cents = entries.reduce((sum, e) => (e.currency === balance.currency ? sum + Math.round(e.amount * 100) : NaN), 0);
  return cents === Math.round(balance.amount * 100);
}

// Keep the original baseline when a program updates the same account across multiple pages.
export function trackCapture(updates, { before, after }) {
  const priorKey = before?.accountKey || after.accountKey;
  const prior = updates.get(priorKey);
  if (priorKey !== after.accountKey) updates.delete(priorKey);
  updates.set(after.accountKey, { before: prior ? prior.before : before, after });
}

export function captureChanges(saved, today, settings) {
  const before = trackedUnitedRecord(saved.before, settings);
  const after = trackedUnitedRecord(saved.after, settings);
  const changes = [];
  const balanceLabel = programById(after.program)?.balanceLabel || '积分';
  const previousBalance = before?.points?.balance;
  const balance = after.points?.balance;
  if (balance != null && balance !== previousBalance) {
    if (previousBalance == null) {
      changes.push(`读到${balanceLabel}余额 ${formatPoints(balance)}`);
    } else {
      const delta = balance - previousBalance;
      changes.push(`${balanceLabel} ${delta > 0 ? '+' : ''}${formatPoints(delta)}（${formatPoints(previousBalance)} → ${formatPoints(balance)}）`);
    }
  }

  const fields = [
    [`${balanceLabel}到期日`, expiryText(before?.points), expiryText(after.points)],
    [`最后一次${balanceLabel}活动`, before?.points?.lastActivity, after.points?.lastActivity],
    ['会籍', before?.account?.tier, after.account?.tier],
  ];
  // An activity pushing a far-off expiry later is routine for an active account, not news.
  const quietExpiry = expiryIsFar(after.points, today, settings) &&
    (!before?.points?.expiresAt || after.points.expiresAt >= before.points.expiresAt);
  for (const [label, oldValue, newValue] of fields) {
    if (label === `${balanceLabel}到期日` && quietExpiry) continue;
    if (newValue && newValue !== oldValue) {
      changes.push(`${label} ${oldValue ? `${oldValue} → ` : ''}${newValue}`);
    }
  }

  const oldTravelBank = before?.credits?.travelBank?.balance;
  const travelBank = after.credits?.travelBank?.balance;
  // When the dated entries add up to the balance on both sides, the entry lines below already
  // say what changed ("新增 TravelBank $22.45（… 到期）"), so the balance line would repeat it.
  const explainedByEntries = travelBankCovered(after.credits?.travelBank) &&
    (!oldTravelBank || travelBankCovered(before.credits.travelBank));
  if (travelBank && !explainedByEntries && (travelBank.amount !== oldTravelBank?.amount || travelBank.currency !== oldTravelBank?.currency)) {
    changes.push(`TravelBank 余额 ${oldTravelBank ? `${creditAmount(oldTravelBank)} → ` : ''}${creditAmount(travelBank)}`);
  }
  const oldCash = before?.credits?.biltCash?.balance;
  const cash = after.credits?.biltCash?.balance;
  if (cash && cash.amount !== oldCash?.amount) {
    changes.push(`Bilt Cash ${oldCash ? `${creditAmount(oldCash)} → ` : ''}${creditAmount(cash)}`);
  }
  const oldWallet = before?.credits?.alaskaWallet?.balance;
  const wallet = after.credits?.alaskaWallet?.balance;
  if (wallet && wallet.amount !== oldWallet?.amount) {
    changes.push(`Wallet 余额 ${oldWallet ? `${creditAmount(oldWallet)} → ` : ''}${creditAmount(wallet)}`);
  }
  const metrics = [
    ['PlusPoints', before?.credits?.plusPoints?.balance, after.credits?.plusPoints?.balance],
    ['PQP', before?.premierProgress?.pqp, after.premierProgress?.pqp],
    ['PQF', before?.premierProgress?.pqf, after.premierProgress?.pqf],
  ];
  for (const [label, oldValue, newValue] of metrics) {
    if (newValue != null && oldValue !== newValue) {
      changes.push(`${label} ${oldValue != null ? `${formatPoints(oldValue)} → ` : ''}${formatPoints(newValue)}`);
    }
  }
  const tierProgress = after.tierProgress;
  if (tierProgress) {
    const previous = before?.tierProgress?.year === tierProgress.year ? before.tierProgress : null;
    const labels = { nights: `${tierProgress.year} 年房晚`, basePoints: '基础积分', qualifyingPoints: '合格积分',
      stays: '入住次数', eligibleSpend: '合格消费', mqd: 'MQD', loyaltyPoints: 'Loyalty Points', statusPoints: 'Status Points' };
    const changesToProgress = Object.entries(labels).flatMap(([key, label]) => {
      const value = tierProgress[key];
      const old = previous?.[key];
      if (value == null || value === old) return [];
      const format = key === 'eligibleSpend' ? (amount) => creditAmount({ amount, currency: 'USD' }) : formatPoints;
      return `${label} ${old != null ? `${format(old)} → ` : ''}${format(value)}`;
    });
    if (changesToProgress.length) {
      changes.push(...changesToProgress);
      const gap = tierGapText(after.program, tierProgress, after.account?.tier);
      if (gap) changes.push(`${gap}（${tierDeadline(tierProgress)} 截止）`);
    }
  }

  const progress = after.premierProgress;
  if (progress && (progress.pqp !== before?.premierProgress?.pqp || progress.pqf !== before?.premierProgress?.pqf)) {
    const gap = premierGapText(progress, after.account?.tier);
    if (gap) changes.push(`${gap}（${premierDeadline(progress)} 截止）`);
  }

  const activeAwards = (record) => new Map(rewardEntries(record)
    .filter((award) => !award.expiresAt || award.expiresAt >= today)
    .map((award) => [award.id, award]));
  const oldAwards = activeAwards(before);
  const newAwards = activeAwards(after);
  for (const [label, from, to] of [['新增', oldAwards, newAwards], ['移除', newAwards, oldAwards]]) {
    for (const [id, award] of to) {
      if (!from.has(id)) {
        changes.push(`${label} ${rewardLabel(award)}${award.expiresAt ? `（${award.expiresAt} ${award.deadlineLabel || '到期'}）` : ''}`);
      }
    }
  }
  for (const [id, award] of newAwards) {
    const previous = oldAwards.get(id);
    if (award.amount != null && previous && previous.amount !== award.amount) {
      changes.push(`${award.label} ${creditAmount(previous)} → ${creditAmount(award)}（${award.expiresAt} ${award.deadlineLabel || '到期'}）`);
    } else if (award.quantity != null && previous && previous.quantity !== award.quantity) {
      changes.push(`${rewardLabel(previous)} → ${rewardLabel(award)}（${award.expiresAt} 到期）`);
    }
  }
  return changes;
}
