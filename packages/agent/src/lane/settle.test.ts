// Settlement mapping:
// submitted settlements → Kubic failure codes and result vocabulary.
import { describe, expect, it } from 'vitest';
import {
  classifyHarnessError,
  classifySubmissionFailure,
  classifyThrownError,
  settleTerminalStatus,
} from './settle.js';

describe('settlement mapping', () => {
  it('maps completed to a completed result without error', () => {
    expect(settleTerminalStatus('completed')).toEqual({ status: 'completed' });
  });

  it('maps failed with a classified error', () => {
    const settled = settleTerminalStatus('failed', {
      code: 'context_overflow',
      message: 'too many tokens',
    });
    expect(settled.status).toBe('failed');
    expect(settled.error?.kind).toBe('context');
  });

  it('maps aborted to cancelled', () => {
    expect(settleTerminalStatus('aborted')).toEqual({ status: 'cancelled' });
    expect(
      settleTerminalStatus('aborted', {
        code: 'aborted',
        message: 'lane aborted',
      }).status,
    ).toBe('cancelled');
  });

  it('classifies harness error codes by keyword', () => {
    expect(classifyHarnessError('model_unavailable', 'gone').kind).toBe(
      'model',
    );
    expect(classifyHarnessError('provider_auth', 'denied').kind).toBe(
      'provider',
    );
    expect(classifyHarnessError('tool_crashed', 'x').kind).toBe('tool');
  });

  it('falls back to process for unrecognized harness errors', () => {
    const error = classifyHarnessError(
      'structural_interrupted',
      'unknown outcome',
    );
    expect(error.kind).toBe('process');
    expect(error.message).toContain('structural_interrupted');
  });
});

describe('settled pi-durable submissions', () => {
  it('maps a bare reason to a readable message, never the code alone', () => {
    const failure = classifySubmissionFailure('no_model');
    expect(failure.code).toBe('provider_auth');
    expect(failure.message).toBe('lane settled no_model');
  });

  it('maps a faulted settlement to the process code', () => {
    const failure = classifySubmissionFailure('faulted', 'task bug');
    expect(failure.code).toBe('process_crashed');
    expect(failure.error.kind).toBe('process');
  });

  it('classifies a thrown provider error as its failure code', () => {
    const failure = classifyThrownError(
      Object.assign(new Error('fetch failed'), { name: 'FetchError' }),
    );
    expect(failure.code).toBe('provider_transient');
    expect(failure.message).toBe('fetch failed');
  });

  it('classifies a thrown unknown as process_crashed, keeping the message', () => {
    const failure = classifyThrownError(new Error('kaboom'));
    expect(failure.code).toBe('process_crashed');
    expect(failure.error.message).toBe('kaboom');
  });
});

describe('a provider error that came as JSON', () => {
  const said = (detail: string) =>
    classifySubmissionFailure('model_error', detail).message;

  it.each([
    [
      '429: {"type":"UsageLimitError","message":"Usage limit reached (resets in 1h)."}',
      '429: Usage limit reached (resets in 1h).',
    ],
    [
      '529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
      '529 Overloaded',
    ],
    ['{"error":"the model is loading"}', 'the model is loading'],
  ])('reads as its message: %s', (detail, plain) => {
    expect(said(detail)).toBe(plain);
  });

  it.each([
    'no answer {x}',
    '400: {"code":7}',
    '400: {"message":""}',
    '400: {"message":{"a":1}}',
    // Without its type this would count as a failure of the model.
    '{"type":"rate_limit_error too many requests","message":"Slow down."}',
  ])('stays as it is when the message alone would say less: %s', (detail) => {
    expect(said(detail)).toBe(detail);
  });

  it('keeps the whole error in the details', () => {
    const detail = '429: {"message":"Usage limit reached."}';
    const failure = classifySubmissionFailure('model_error', detail);
    expect(failure.code).toBe('provider_transient');
    expect(failure.error).toEqual({
      kind: 'model',
      message: '429: Usage limit reached.',
      details: detail,
    });
  });
});
