/**
 * How a route answers with the result of a service call.
 *
 * A service refuses a call the caller's permission does not allow by returning
 * `{ ok: false, denied: true, permission, message }` - the shape the specification gives a refused
 * call: nothing saved, nothing changed, and a reason (SEC-004, and the permission tables of each
 * module chapter). That shape is right for a single call.
 *
 * A route that gathers several reads into one answer must not then bury such a refusal inside an
 * answer that says `ok: true`, under the very key the caller reads its list out of: the caller
 * cannot tell a refusal from the data it asked for, and a screen that reads it as a list fails.
 * Where any part of an answer is a refusal, the refusal IS the answer, and it names the parts that
 * were refused so the caller can say which permission it is short of.
 */
export function answerFor(out) {
  if (out === null || typeof out !== 'object' || Array.isArray(out) || out.ok === false) return out;
  const refused = Object.entries(out).filter(([, value]) => value?.denied === true);
  if (refused.length === 0) return out;
  const [, first] = refused[0];
  return {
    ...first,
    ok: false,
    denied: true,
    refused: refused.map(([key]) => key),
  };
}

/** The HTTP status for a service result: a refusal is 403, any other failure 400, success 200. */
export function statusFor(out) {
  if (out?.ok === false) return out.denied ? 403 : 400;
  return 200;
}
