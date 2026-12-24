// The requests Kubic answers with an error, in the protocol's codes. The
// message is what the editor shows, so it says what to do next.

const INVALID_PARAMS = -32602;
const RESOURCE_NOT_FOUND = -32002;
const AUTH_REQUIRED = -32000;
// Kubic's own failures. The JSON-RPC and ACP ranges are reserved, and a
// client may put its own words in front of a code it knows.
const KUBIC_FAILURE = -31000;

export class AcpRefusal extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = 'AcpRefusal';
    this.code = code;
    this.data = data;
  }
}

/** The request holds a value Kubic does not take. */
export function invalidParams(message: string): AcpRefusal {
  return new AcpRefusal(INVALID_PARAMS, message);
}

/** The session is not open on this connection. */
export function unknownSession(sessionId: string): AcpRefusal {
  return new AcpRefusal(
    RESOURCE_NOT_FOUND,
    `session ${sessionId} is not open here`,
    { sessionId },
  );
}

/** Kubic could not do it, for the reason in `message`. */
export function failure(message: string): AcpRefusal {
  return new AcpRefusal(KUBIC_FAILURE, message);
}

/**
 * No model can answer before a provider has a key. An editor that can open
 * the setup in a terminal gets the code that makes it offer that; to any
 * other one it is a failure like the rest, since it has nothing to offer.
 */
export class NoKeyRefusal extends AcpRefusal {
  constructor() {
    super(
      KUBIC_FAILURE,
      'no model provider has a key. Run `kubic setup` in a terminal, then start a new thread',
    );
    this.name = 'NoKeyRefusal';
  }

  codeFor(offersSetup: boolean): number {
    return offersSetup ? AUTH_REQUIRED : this.code;
  }
}
