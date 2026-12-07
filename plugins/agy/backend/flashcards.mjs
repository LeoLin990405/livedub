import crypto from 'node:crypto';
import { ToolError } from './mcp-stdio.mjs';

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export const LEITNER_INTERVALS_MS = Object.freeze({
  1: 10 * MINUTE_MS,
  2: 1 * DAY_MS,
  3: 3 * DAY_MS,
  4: 7 * DAY_MS,
  5: 21 * DAY_MS,
});

export function makeCardId(nowMs = Date.now()) {
  const rand = crypto.randomBytes(2).toString('hex');
  return `card-${nowMs}-${rand}`;
}

export function reviewLeitnerCard(card, rating, now = new Date()) {
  if (!['again', 'good', 'easy'].includes(rating)) {
    throw new ToolError('INVALID_INPUT', `无效的评分：${rating}`, 'rating 必须是 again / good / easy。');
  }
  const currentBox = Number.isInteger(card?.box) && card.box >= 1 && card.box <= 5 ? card.box : 1;
  let nextBox = 1;
  if (rating === 'good') nextBox = Math.min(5, currentBox + 1);
  else if (rating === 'easy') nextBox = Math.min(5, currentBox + 2);

  const nowMs = now.getTime();
  const intervalMs = LEITNER_INTERVALS_MS[nextBox] ?? LEITNER_INTERVALS_MS[1];
  const updatedAt = now.toISOString();
  const nextReviewAt = new Date(nowMs + intervalMs).toISOString();

  return {
    ...card,
    box: nextBox,
    lastResult: rating,
    updatedAt,
    nextReviewAt,
  };
}

export function summarizeFlashcards(cards, now = new Date()) {
  const nowMs = now.getTime();
  const boxCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let dueCount = 0;
  for (const card of cards ?? []) {
    const box = Number.isInteger(card?.box) && card.box >= 1 && card.box <= 5 ? card.box : 1;
    boxCounts[box] += 1;
    const dueMs = Date.parse(card?.nextReviewAt ?? '');
    if (!Number.isFinite(dueMs) || dueMs <= nowMs) dueCount += 1;
  }
  return {
    total: (cards ?? []).length,
    dueCount,
    boxCounts,
  };
}
