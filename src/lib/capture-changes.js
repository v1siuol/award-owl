import { creditAmount, rewardEntries, rewardLabel } from './awards.js';
import { balanceChanges } from './balances.js';
import { programById } from './programs.js';
import { expiryIsFar } from './expiry.js';
import { tierDeadline, tierGapText } from './tiers.js';
import { premierDeadline, premierGapText } from './united-benefits.js';

const formatPoints = (balance) => balance.toLocaleString('en-US');
const expiryText = (points) =>
  points?.expiryExempt ? '不过期' : points?.expiresAt ? `${points.expiresAt}${points.expiresInferred ? '（推算）' : ''}` : null;

// Keep the original baseline when a program updates the same account across multiple pages.
export function trackCapture(updates, { before, after, replacedKey }) {
  if (replacedKey) updates.delete(replacedKey);
  const priorKey = before?.accountKey || after.accountKey;
  const prior = updates.get(priorKey);
  if (priorKey !== after.accountKey) updates.delete(priorKey);
  updates.set(after.accountKey, { before: prior ? prior.before : before, after });
}

// What a read changed in the account's tier progress: the numbers, then the gap to the next tier.
function progressChanges(before, after) {
  const changes = [];
  const metrics = [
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
      // Dollars (eligible spend, MQD) are written as money, so hiding numbers masks them like any amount.
      const format = key === 'eligibleSpend' ? (amount) => creditAmount({ amount, currency: 'USD' })
        : key === 'mqd' ? (amount) => `$${formatPoints(amount)}` : formatPoints;
      return `${label} ${old != null ? `${format(old)} → ` : ''}${format(value)}`;
    });
    if (changesToProgress.length) {
      changes.push(...changesToProgress);
      const gap = tierGapText(after.program, tierProgress, after.account?.tier);
      if (gap) {
        const deadline = tierDeadline(tierProgress);
        changes.push(`${gap}（${deadline} 截止）`);
      }
    }
  }

  const progress = after.premierProgress;
  if (progress && (progress.pqp !== before?.premierProgress?.pqp || progress.pqf !== before?.premierProgress?.pqf)) {
    const gap = premierGapText(progress, after.account?.tier);
    if (gap) changes.push(`${gap}（${premierDeadline(progress)} 截止）`);
  }
  return changes;
}

export const captureChanges = (saved, today, settings) => captureChangeDetails(saved, today, settings).changes;

function quarterlyCashbackChange(before, after) {
  if (!after) return null;
  const sameQuarter = before?.quarter === after.quarter;
  if (sameQuarter && before.status === after.status && before.earned === after.earned && before.cap === after.cap) return null;
  const label = `${after.quarter} 季度 5%`;
  if (after.status === 'inactive') return `${label} 待激活`;
  if (after.status === 'ineligible') return `${label} 不适用`;
  const dollars = (amount) => creditAmount({ amount, currency: 'USD' });
  const earned = dollars(after.earned);
  return sameQuarter && before.status === 'active' && before.earned !== after.earned
    ? `${label} 返现 ${dollars(before.earned)} → ${earned}`
    : `${label} 返现 ${earned} / ${dollars(after.cap)}`;
}

export function captureChangeDetails(saved, today, settings) {
  const { before, after } = saved;
  const changes = [];
  const program = programById(after.program);
  const balanceLabel = program?.balanceLabel || '积分';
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
    ['3% 自选类别', before?.boaChoiceCategory, after.boaChoiceCategory],
    ['会籍', before?.account?.tier, after.account?.tier],
  ];
  // An activity pushing a far-off expiry later is routine for an active account, not news.
  const quietExpiry = expiryIsFar(program, after.points, today, settings) &&
    (!before?.points?.expiresAt || after.points.expiresAt >= before.points.expiresAt);
  for (const [label, oldValue, newValue] of fields) {
    if (label === `${balanceLabel}到期日` && quietExpiry) continue;
    if (newValue && newValue !== oldValue) {
      changes.push(`${label} ${oldValue ? `${oldValue} → ` : ''}${newValue}`);
    }
  }

  changes.push(...balanceChanges(before, after));
  const spending = after.boaSpending;
  const previous = before?.boaSpending;
  if (spending && (previous?.quarter !== spending.quarter || previous.spent !== spending.spent || previous.cap !== spending.cap)) {
    const money = (amount) => creditAmount({ amount, currency: 'USD' });
    changes.push(`${spending.quarter} 合并消费 ${money(spending.spent)} / ${money(spending.cap)}`);
  }
  const cashback = quarterlyCashbackChange(before?.discoverQuarterly, after.discoverQuarterly);
  if (cashback) changes.push(cashback);
  // Tier progress the user does not track (record.progressOff) is not news.
  if (!after.progressOff) changes.push(...progressChanges(before, after));

  const activeAwards = (record) => new Map(rewardEntries(record)
    .filter((award) => !award.expiresAt || award.expiresAt >= today)
    .map((award) => [award.id, award]));
  const oldAwards = activeAwards(before);
  const newAwards = activeAwards(after);
  const awardChanges = { added: 0, removed: 0 };
  for (const [kind, label, from, to] of [['added', '新增', oldAwards, newAwards], ['removed', '移除', newAwards, oldAwards]]) {
    for (const [id, award] of to) {
      if (!from.has(id)) {
        awardChanges[kind] += 1;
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
  return { changes, ...awardChanges };
}
