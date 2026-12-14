import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

export async function reviewedWrite(client: Client, name: string, args: Record<string, unknown>) {
  const first = await client.callTool({ name, arguments: args });
  assert.equal(first.isError, true);
  const result = first.structuredContent as Record<string, unknown> | undefined;
  assert.equal(result?.saved, false);
  const report = result?.ci as { status: string; content_sha256: string };
  assert.equal(report.status, 'incomplete', JSON.stringify(first));
  const content = String(args.content ?? '');
  assert.equal(report.content_sha256, createHash('sha256').update(content).digest('hex'));
  return client.callTool({ name, arguments: { ...args, ci_review: {
    content_sha256: report.content_sha256,
    checks: {
      scope_and_counting: { status: 'pass', reason: 'The synthetic fixture defines the reader, scope, and expected source.' },
      vocabulary_and_meaning: { status: 'pass', reason: 'The fixture uses document, source, and version as technical terms.' },
      grammar_and_voice: { status: 'pass', reason: 'The fixture uses short prose with explicit subjects.' },
      instructions_and_conditions: { status: 'pass', reason: 'The fixture preserves the required action and source version.' },
      clarity_and_consistency: { status: 'pass', reason: 'The text matches the fixture facts and expected saved content.' },
    },
  } } });
}
