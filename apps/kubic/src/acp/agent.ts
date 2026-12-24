// The protocol side of `kubic acp`: which requests Kubic answers, and with
// what. Protocol version 1; a client that asks for a newer one is told so by
// the version in the answer, as the protocol has it.
import type {
  AgentApp,
  AgentContext,
  AuthMethod,
  ClientCapabilities,
  SessionConfigOption,
} from '@agentclientprotocol/sdk';
import { AcpRefusal, NoKeyRefusal } from './refusal.js';
import type { AcpClient, AcpSession } from './session.js';
import type { AcpSessions } from './sessions.js';
import { drawsTerminals } from './terminal.js';

/** The SDK, loaded by the command so that no other command pays for it. */
export type AcpSdk = typeof import('@agentclientprotocol/sdk');

// The editor runs its own `kubic acp` command with these arguments added, in a
// terminal, and connects again when it exits with 0.
const SETUP: AuthMethod = {
  type: 'terminal',
  id: 'setup',
  name: 'Set up Kubic',
  description: 'Give a provider key and choose the default model',
  args: ['--setup'],
};

export function createAcpAgent(
  sdk: AcpSdk,
  sessions: AcpSessions,
  version: string,
): AgentApp {
  const { methods } = sdk;
  let capabilities: ClientCapabilities = {};
  const offersSetup = () => capabilities.auth?.terminal === true;
  const clientOf = (context: AgentContext): AcpClient => ({
    notices: (capabilities.session?.notices ?? null) !== null,
    terminals: drawsTerminals(capabilities),
    update: (sessionId, update) => {
      // A closed connection has nobody to tell.
      void context
        .notify(methods.client.session.update, { sessionId, update })
        .catch(() => undefined);
    },
    ask: (request, cancellationSignal) =>
      context.request(methods.client.session.requestPermission, request, {
        cancellationSignal,
        stopWaitingOnCancel: true,
      }),
  });
  // A refusal in the protocol's own error, any other failure as it is.
  const answer = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof AcpRefusal)) throw error;
      const code =
        error instanceof NoKeyRefusal
          ? error.codeFor(offersSetup())
          : error.code;
      throw new sdk.RequestError(code, error.message, error.data);
    }
  };
  // What every way of opening a session answers. The commands and the usage
  // follow the answer: before it the editor may not know the session yet.
  const opened = async (
    session: AcpSession,
  ): Promise<{ configOptions: SessionConfigOption[] }> => {
    const configOptions = await session.options();
    setImmediate(() => session.introduce());
    return { configOptions };
  };
  return sdk
    .agent({ name: 'kubic' })
    .onRequest(methods.agent.initialize, ({ params }) => {
      capabilities = params.clientCapabilities ?? {};
      return {
        protocolVersion: sdk.PROTOCOL_VERSION,
        agentInfo: { name: 'kubic', title: 'Kubic', version },
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, embeddedContext: true },
          sessionCapabilities: { list: {}, resume: {}, close: {} },
        },
        authMethods: offersSetup() ? [SETUP] : [],
      };
    })
    .onRequest(methods.agent.session.new, ({ params, client }) =>
      answer(async () => {
        const session = await sessions.create(params, clientOf(client));
        return { sessionId: session.id, ...(await opened(session)) };
      }),
    )
    .onRequest(methods.agent.session.list, ({ params }) =>
      answer(() => sessions.list(params)),
    )
    .onRequest(methods.agent.session.load, ({ params, client }) =>
      answer(async () => opened(await sessions.load(params, clientOf(client)))),
    )
    .onRequest(methods.agent.session.resume, ({ params, client }) =>
      answer(async () =>
        opened(await sessions.resume(params, clientOf(client))),
      ),
    )
    .onRequest(methods.agent.session.setConfigOption, ({ params }) =>
      answer(async () => ({
        configOptions: await sessions
          .get(params.sessionId)
          .setOption(params.configId, params.value),
      })),
    )
    .onRequest(methods.agent.session.close, ({ params }) =>
      answer(async () => {
        await sessions.close(params.sessionId);
        return {};
      }),
    )
    .onRequest(methods.agent.session.prompt, ({ params, signal }) =>
      answer(async () => ({
        stopReason: await sessions
          .get(params.sessionId)
          .prompt(params.prompt, signal),
      })),
    )
    .onNotification(methods.agent.session.cancel, async ({ params }) => {
      // A notification has no answer, so an unknown id has none either.
      await sessions.find(params.sessionId)?.cancel();
    });
}
