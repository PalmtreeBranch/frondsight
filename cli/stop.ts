/** Why the program ends early. 1: the server said no. 2: typed wrongly, and nothing was asked. 3: no answer. `body` is what the server said, for --json. */
export class Stop extends Error {
  readonly code: 1 | 2 | 3; readonly body?: unknown;
  constructor(code: 1 | 2 | 3, message: string, body?: unknown) { super(message); this.code = code; this.body = body; }
}
/** A server that answers 401, so that a token is renewed once. */
export class Ended extends Stop {}
