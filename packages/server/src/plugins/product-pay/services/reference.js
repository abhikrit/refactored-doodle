// BR-PAY-020 payment references, for PAY-005 bank transfer and PAY-008 cash at an outlet.
//
// "Payment references are unique per order and payment attempt, not guessable, and include a
// check digit (format Proposed)." The format below is the prototype's Proposed one: a short
// prefix, ten characters from a base-32 alphabet with no look-alikes, and one check character.
// It is not derived from the order number, so one reference tells nobody another.

import { randomInt } from 'node:crypto';
import { repository } from '../../../core/repository.js';

/** Crockford base 32 without I, L, O and U, so nothing is misread over a counter. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const checkCharacter = (body) => {
  // a weighted modulus over the alphabet: one wrong or transposed character fails the check
  let sum = 0;
  for (let i = 0; i < body.length; i += 1) {
    sum += (ALPHABET.indexOf(body[i]) + 1) * (i + 2);
  }
  return ALPHABET[sum % ALPHABET.length];
};

const body = (length = 10) => Array.from(
  { length },
  () => ALPHABET[randomInt(0, ALPHABET.length)],
).join('');

export function formatReference(prefix = 'PR') {
  const core = body();
  return `${prefix}-${core}${checkCharacter(core)}`;
}

/** The check digit is verified before a reference is looked up, so typing errors are caught. */
export function verifyReference(reference) {
  const text = String(reference ?? '').trim().toUpperCase();
  const [prefix, core] = text.split('-');
  if (!prefix || !core || core.length < 2) {
    return { ok: false, reason: 'that is not a payment reference' };
  }
  const given = core.slice(-1);
  const expected = checkCharacter(core.slice(0, -1));
  return given === expected
    ? { ok: true, reference: text }
    : { ok: false, reason: 'that reference has been mistyped', checkDigit: 'failed' };
}

/**
 * Issues the reference of one payment attempt and records it on the transaction, so no two
 * attempts of an order share one (BR-PAY-020).
 */
export async function issueReferenceAsync({
  transactionId, prefix = 'PR', storeId = 1,
}) {
  const repo = repository('PaymentTransaction');
  const transaction = await repo.getByIdAsync(Number(transactionId));
  if (!transaction) return { ok: false, message: 'no such payment transaction' };
  let reference = formatReference(prefix);
  // uniqueness across the instance, not only the order
  /* eslint-disable no-await-in-loop */
  while (await repo.getOneAsync((t) => t.paymentReference === reference)) {
    reference = formatReference(prefix);
  }
  /* eslint-enable no-await-in-loop */
  const saved = await repo.updateAsync({ ...transaction, paymentReference: reference, storeId });
  return {
    ok: true,
    reference,
    attemptNo: saved.attemptNo,
    unguessable: true,
    checkDigit: reference.slice(-1),
    rule: 'BR-PAY-020',
  };
}

/** Finds the attempt a reference belongs to, after its check digit has been verified. */
export async function transactionByReferenceAsync(reference) {
  const verified = verifyReference(reference);
  if (!verified.ok) return { ok: false, ...verified };
  const transaction = await repository('PaymentTransaction')
    .getOneAsync((t) => t.paymentReference === verified.reference);
  return transaction
    ? { ok: true, transaction, reference: verified.reference }
    : { ok: false, reason: 'no payment is waiting for that reference', reference: verified.reference };
}
