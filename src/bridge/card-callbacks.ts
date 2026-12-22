import type { CardActionResponse, LarkChannel } from '@larksuite/channel';

/** Feishu shows a tap as failed when it is not answered within three seconds. */
const ANSWER_WITHIN_MS = 2_500;
/** Time for the answer to reach the client before the card may be patched again. */
const AFTER_ANSWER_MS = 500;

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
 */
export function answerCardActions(channel: LarkChannel): AnswerCardAction {
  const taps = new Map<string, Tap>();
  const patch = channel.updateCard.bind(channel);
  channel.updateCard = async (messageId, card) => {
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
      return tap.card ? { ...response, card: { type: 'raw', data: tap.card } } : response ?? undefined;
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
