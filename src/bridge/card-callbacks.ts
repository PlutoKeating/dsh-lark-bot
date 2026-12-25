import type { CardActionResponse, LarkChannel } from '@larksuite/channel';
import { log } from '../core/logger.js';

/** Feishu shows a tap as failed when it is not answered within three seconds. */
const ANSWER_WITHIN_MS = 2_500;
/** Time for the answer to reach the client before the card may be patched again. */
const AFTER_ANSWER_MS = 500;
/** By now Feishu has either applied the answer or given up on it, so the card can be sent again safely. */
const RESEND_AFTER_MS = 3_500;

interface Tap {
  answered: boolean;
  card?: object;
  released: Promise<void>;
}

export type AnswerCardAction = (
  messageId: string,
  handle: () => Promise<CardActionResponse | void>,
) => Promise<CardActionResponse | undefined>;

/**
 * Feishu puts a card back to its old content when it is patched before, or while,
 * the tap on it is being answered. While a tap is handled, updates of that card
 * therefore travel in the answer itself; later ones wait until the answer is out.
 * An answer lost on a slow network is never retried, so its card is patched once
 * more afterwards unless something newer has replaced it.
 */
export function answerCardActions(channel: LarkChannel): AnswerCardAction {
  const taps = new Map<string, Tap>();
  const answeredCards = new Map<string, object>();
  const patch = channel.updateCard.bind(channel);
  channel.updateCard = async (messageId, card) => {
    answeredCards.delete(messageId);
    for (let tap = taps.get(messageId); tap; tap = taps.get(messageId)) {
      if (!tap.answered) {
        tap.card = card;
        return;
      }
      await tap.released;
    }
    await patch(messageId, card);
  };

  return async (messageId, handle) => {
    let release = (): void => {};
    const tap: Tap = { answered: false, released: new Promise((resolve) => { release = resolve; }) };
    taps.set(messageId, tap);
    let deadline: NodeJS.Timeout | undefined;
    try {
      const response = await Promise.race([
        handle(),
        new Promise<undefined>((resolve) => { deadline = setTimeout(() => { resolve(undefined); }, ANSWER_WITHIN_MS); }),
      ]);
      const { card } = tap;
      if (!card) return response ?? undefined;
      answeredCards.set(messageId, card);
      setTimeout(() => {
        if (answeredCards.get(messageId) !== card) return;
        channel.updateCard(messageId, card).catch((error: unknown) => {
          log.warn('card', 'resend-failed', { messageId, error });
        });
      }, RESEND_AFTER_MS);
      return { ...response, card: { type: 'raw', data: card } };
    } finally {
      clearTimeout(deadline);
      tap.answered = true;
      setTimeout(() => {
        if (taps.get(messageId) === tap) taps.delete(messageId);
        release();
      }, AFTER_ANSWER_MS);
    }
  };
}
