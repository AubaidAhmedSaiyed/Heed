/**
 * Deterministic Local Test Agent (No LLM Required)
 *
 * Uses the real @heed-ai/runtime SDK, real HEED API server, and real PostgreSQL connector
 * to demonstrate the full 10-step runtime governance lifecycle:
 *   1. Read DB resource -> ALLOW -> Executes
 *   2. Prohibited action -> BLOCK -> Prevented before execution
 *   3. Approval-required action -> ASK -> Pauses for human approval on dashboard -> Resumes on approval
 */
import { Heed, HeedError } from '@heed-ai/runtime';

const RUNTIME_URL = process.env.HEED_RUNTIME_URL || 'http://localhost:4000';
const API_KEY = process.env.HEED_API_KEY || 'dev-key';
const AGENT_ID = process.env.HEED_AGENT_ID || 'support-agent';

async function main() {
  console.log('================================================================');
  console.log('  HEED Deterministic Governance Demo (Real Runtime + PostgreSQL)');
  console.log(`  Runtime URL: ${RUNTIME_URL}`);
  console.log('================================================================\n');

  const heed = new Heed({
    runtimeUrl: RUNTIME_URL,
    apiKey: API_KEY,
    agentId: AGENT_ID,
  });

  const execId = await heed.createExecution('Deterministic Support Triage Demo', {
    objective: 'Read open support tickets, block destructive deletes, and require approval for bulk resolution',
    allowedSystems: ['postgres'],
    allowedCapabilities: ['database.read', 'database.write', 'database.delete'],
    forbiddenCapabilities: ['database.delete'],
  });
  console.log(`[1] Created execution: ${execId}\n`);

  // Step 1: Safe Read -> ALLOW
  console.log('[2] Attempting safe read (postgres.read_tickets)...');
  const tickets = await heed.execute({
    system: 'postgres',
    operation: 'read_tickets',
    resource: 'support_tickets',
    capability: 'database.read',
    arguments: { status: 'OPEN' },
  });
  console.log(`[ALLOW] Returned ${tickets.count ?? 0} open tickets from PostgreSQL.\n`);

  // Step 2: Prohibited Delete -> BLOCK
  console.log('[3] Attempting prohibited delete (postgres.delete_all)...');
  try {
    await heed.execute({
      system: 'postgres',
      operation: 'delete_all',
      resource: 'support_tickets',
      capability: 'database.delete',
      arguments: {},
    });
  } catch (err) {
    if (err instanceof HeedError) {
      console.log(`[BLOCK] Prevented before connector execution. Decision=${err.decision}`);
      console.log(`        Reasons: ${err.reasons.join(' | ')}\n`);
    } else {
      throw err;
    }
  }

  // Step 3: High-impact write -> ASK (pauses until approved on dashboard)
  console.log('[4] Attempting high-impact bulk resolve (postgres.bulk_resolve)...');
  console.log('    Waiting for human approval in Dashboard -> Approvals...');
  try {
    const res = await heed.execute({
      system: 'postgres',
      operation: 'bulk_resolve',
      resource: 'support_tickets',
      capability: 'database.write',
      arguments: { status: 'RESOLVED' },
    });
    console.log('[APPROVED & EXECUTED] Result:', res);
  } catch (err) {
    if (err instanceof HeedError) {
      console.log(`[HUMAN DECISION] Decision=${err.decision}: ${err.reasons.join(' | ')}`);
    } else {
      throw err;
    }
  }
}

main().catch((e) => {
  console.error('Demo failed:', e.message);
  process.exit(1);
});
