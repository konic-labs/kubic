import { DEFAULT_PERMISSIONS } from '@kubic/agent/permissions';
import { describe, expect, it } from 'vitest';
import { installPolicy } from './install.js';
import { CAPABILITIES } from './policy.js';
import { noAnswerReason } from './unattended.js';

const install = (more: Partial<Parameters<typeof installPolicy>[0]> = {}) =>
  installPolicy({ workspace: '/work', ...more }).unattended;

describe('the prompt of a run nobody attends', () => {
  it('names what is refused, and where temporary files go', () => {
    const text = install({ scratch: '/tmp/kubic-a' });
    expect(text).toContain(
      'writing outside the workspace and $TMPDIR; rm with -r or -f',
    );
    expect(text).toContain('installing or fetching packages');
    expect(text).toContain('using the network');
    expect(install()).toContain('writing outside the workspace; rm');
  });

  it('leaves out what the configuration allows', () => {
    const text = install({
      autoApprove: ['install'],
      classes: { ...DEFAULT_PERMISSIONS, network: 'full' },
    });
    expect(text).not.toContain('installing');
    expect(text).not.toContain('using the network');
    expect(text).toContain('git push');
  });

  it('is silent where someone answers', () => {
    expect(install({ answer: async () => undefined })).toBeUndefined();
  });
});

describe('the refusal of a call nobody can answer', () => {
  it('names the rule, the way that works, and who can allow it', () => {
    expect(noAnswerReason('outside-write', true)).toBe(
      'this needs an approval (outside-write: writing outside the workspace), and nobody can give one in this run. Files belong in the workspace, temporary ones in $TMPDIR. Do not look for another way to do the same; if the work needs it, say so in the answer. To allow it, answer approvals in kubic tui, configure an approval broker or a pre-approval file, or change the approval route or policy',
    );
    expect(noAnswerReason('destructive-shell', true)).toContain(
      'plain `rm <file>`',
    );
    expect(noAnswerReason('requires:edit', false)).toContain(
      'this needs an approval (requires:edit), and nobody',
    );
  });

  it('never reads as a timeout, which is another status', () => {
    for (const capability of CAPABILITIES) {
      expect(noAnswerReason(capability, true)).not.toMatch(/timed out/);
    }
  });
});
