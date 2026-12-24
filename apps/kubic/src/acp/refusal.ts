// The requests Kubic answers with an error, in the protocol's codes. The
// message is what the editor shows, so it says what to do next.

const INVALID_PARAMS = -32602;
const RESOURCE_NOT_FOUND = -32002;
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
