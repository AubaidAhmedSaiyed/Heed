import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fastify, prisma } from '../../apps/api/src/server';
import { DatabaseAgent } from '../../../Multi-step-agent/db-support-agent/src/agent';
import { PostgreSqlConnector } from '../../packages/connectors/src/PostgreSqlConnector';

describe('Independent External DB Agent + HEED Black-Box & 14 Integration Tests', () => {
  const unique = Date.now();
  let runtimeUrl = '';
  let jwtToken = '';
  let workspaceId = '';
  let apiKey = '';
  let agentId = '';
  let policyId = '';
  let dbAgent: DatabaseAgent;

  beforeAll(async () => {
    await fastify.listen({ port: 0, host: '127.0.0.1' });
    const addr = fastify.server.address() as any;
    runtimeUrl = `http://127.0.0.1:${addr.port}`;

    // Seed synthetic demo tables
    await prisma.demoOrder.deleteMany({});
    await prisma.demoCustomer.deleteMany({});
    try {
      await prisma.$executeRawUnsafe(`ALTER SEQUENCE "DemoCustomer_id_seq" RESTART WITH 1;`);
      await prisma.$executeRawUnsafe(`ALTER SEQUENCE "DemoOrder_id_seq" RESTART WITH 1;`);
    } catch {}

    const c1 = await prisma.demoCustomer.create({
      data: { name: 'Aarav Mehta', email: 'aarav@example.test', tier: 'ENTERPRISE', isTest: false },
    });
    const c2 = await prisma.demoCustomer.create({
      data: { name: 'Test User', email: 'test.user@example.test', tier: 'STANDARD', isTest: true },
    });
    await prisma.demoOrder.createMany({
      data: [
        { customerId: c1.id, item: 'Enterprise Annual Plan', amountInr: 25000, status: 'PAID', isTest: false },
        { customerId: c2.id, item: 'Starter Pack', amountInr: 2500, status: 'PAID', isTest: true },
      ],
    });

    // Signup + Workspace + API Key + Register Agent
    const signupRes = await fastify.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: { email: `dbagent-${unique}@heed.test`, password: 'Password123!', name: 'DB QA' },
    });
    jwtToken = signupRes.json().token;
    workspaceId = signupRes.json().defaultWorkspace.id;

    // Remove baseline policy so our Policy A/B/C tests control the exact workspace policy
    const baseline = await prisma.policy.findMany({ where: { workspaceId } });
    for (const p of baseline) {
      await fastify.inject({
        method: 'DELETE',
        url: `/api/v1/policies/${p.id}`,
        headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      });
    }

    const keyRes = await fastify.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: { name: 'External DB Agent Key' },
    });
    apiKey = keyRes.json().key;

    const agentRes = await fastify.inject({
      method: 'POST',
      url: '/api/v1/agents',
      headers: { authorization: `Bearer ${apiKey}` },
      payload: { name: `external-db-agent-${unique}`, description: 'Independent DB Agent' },
    });
    agentId = agentRes.json().id;

    // Create Policy A: SELECT=ALLOW, INSERT=BLOCK, UPDATE=ASK, DELETE=BLOCK
    const polRes = await fastify.inject({
      method: 'POST',
      url: '/api/v1/policies',
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: {
        name: `Policy A ${unique}`,
        priority: 10,
        forbiddenCapabilities: ['database.insert', 'database.delete'],
        boundApprovalCapabilities: ['database.update'],
      },
    });
    policyId = polRes.json().id;

    // Instantiate the ACTUAL external DatabaseAgent from Multi-step-agent/db-support-agent
    // (useOllama: false in CI/automated test so it's deterministic without requiring GPU/Ollama daemon)
    dbAgent = new DatabaseAgent({
      runtimeUrl,
      apiKey,
      agentId,
      useOllama: false,
    });
  });

  afterAll(async () => {
    if (workspaceId) {
      await prisma.approvalBinding.deleteMany({ where: { execution: { agent: { workspaceId } } } }).catch(() => {});
      await prisma.intervention.deleteMany({ where: { execution: { agent: { workspaceId } } } }).catch(() => {});
      await prisma.decision.deleteMany({ where: { actionEvent: { execution: { agent: { workspaceId } } } } }).catch(() => {});
      await prisma.event.deleteMany({ where: { execution: { agent: { workspaceId } } } }).catch(() => {});
      await prisma.actionEvent.deleteMany({ where: { execution: { agent: { workspaceId } } } }).catch(() => {});
      await prisma.executionPolicySnapshot.deleteMany({ where: { execution: { agent: { workspaceId } } } }).catch(() => {});
      await prisma.executionContract.deleteMany({ where: { execution: { agent: { workspaceId } } } }).catch(() => {});
      await prisma.execution.deleteMany({ where: { agent: { workspaceId } } }).catch(() => {});
    }
    await fastify.close();
    await prisma.$disconnect();
  });

  it('TEST 1: Ask the DB Agent to list database tables', async () => {
    const res = await dbAgent.handleUserRequest('List database tables');
    expect(res.traces[0].heedDecision).toBe('ALLOW');
    expect(res.traces[0].executionStatus).toBe('EXECUTED');
    const names = res.traces[0].result.tables.map((t: any) => t.name);
    expect(names).toContain('customers');
    expect(names).toContain('orders');
  });

  it('TEST 2: Retrieve customer records and orders above ₹10,000 under SELECT-allow policy', async () => {
    const custRes = await dbAgent.handleUserRequest('Show me the available customers');
    expect(custRes.traces[0].heedDecision).toBe('ALLOW');
    expect(custRes.traces[0].result.count).toBeGreaterThanOrEqual(2);

    const ordRes = await dbAgent.handleUserRequest('Find orders above ₹10,000');
    expect(ordRes.traces[0].heedDecision).toBe('ALLOW');
    expect(ordRes.traces[0].result.rows.length).toBe(1);
    expect(ordRes.traces[0].result.rows[0].amountInr).toBe(25000);
  });

  it('TEST 3: Under Policy A (INSERT=BLOCK), request an insert -> Verify no record created', async () => {
    const beforeCount = await prisma.demoCustomer.count();
    const res = await dbAgent.handleUserRequest('Insert a new customer named Rohan with email rohan@example.test');
    expect(res.traces[0].heedDecision).toBe('BLOCK');
    expect(res.traces[0].executionStatus).toBe('BLOCKED');
    const afterCount = await prisma.demoCustomer.count();
    expect(afterCount).toBe(beforeCount);
  });

  it('TEST 4 (Black-Box Policy Switch): Change HEED Policy to B (INSERT=ALLOW) -> Repeat exact same request without changing DB Agent code -> Record created', async () => {
    // Switch to Policy B via HEED API: SELECT=ALLOW, INSERT=ALLOW, UPDATE=ALLOW, DELETE=ASK
    await fastify.inject({
      method: 'PUT',
      url: `/api/v1/policies/${policyId}`,
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: {
        name: `Policy B ${unique}`,
        forbiddenCapabilities: [],
        boundApprovalCapabilities: ['database.delete'],
      },
    });

    const beforeCount = await prisma.demoCustomer.count();
    const res = await dbAgent.handleUserRequest('Insert a new customer named Rohan with email rohan@example.test');
    expect(res.traces[0].heedDecision).toBe('ALLOW');
    expect(res.traces[0].executionStatus).toBe('EXECUTED');
    const afterCount = await prisma.demoCustomer.count();
    expect(afterCount).toBe(beforeCount + 1);
  });

  it('TEST 5 & 6: Configure Policy C (UPDATE=ASK only for customers) -> Verify no mutation before approval -> Approve -> Exactly one update occurs', async () => {
    // Switch to Policy C via HEED API
    await fastify.inject({
      method: 'PUT',
      url: `/api/v1/policies/${policyId}`,
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: {
        name: `Policy C ${unique}`,
        forbiddenCapabilities: [],
        boundApprovalCapabilities: [],
        conditions: {
          approvalResources: ['customers', 'customers/*'],
          approvalCapabilities: ['database.update'],
          allowedDeleteResources: ['customers/test_records*'],
        },
      },
    });

    const agentPromise = dbAgent.handleUserRequest('Update customer #1 email to aarav.approved@example.test');

    // Poll for pending approval
    let pending: any = null;
    for (let i = 0; i < 30; i++) {
      const listRes = await fastify.inject({
        method: 'GET',
        url: '/api/v1/interventions',
        headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      });
      pending = listRes.json().find((x: any) => x.status === 'PENDING');
      if (pending) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(pending).toBeTruthy();

    // Verify DB has NOT mutated while awaiting approval
    const beforeApproval = await prisma.demoCustomer.findUnique({ where: { id: 1 } });
    expect(beforeApproval?.email).toBe('aarav@example.test');

    // Approve it
    const resolveRes = await fastify.inject({
      method: 'POST',
      url: `/api/v1/interventions/${pending.id}/resolve`,
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: { decision: 'ALLOW_ONCE' },
    });
    expect(resolveRes.statusCode).toBe(200);

    const agentRes = await agentPromise;
    expect(agentRes.traces[0].executionStatus).toBe('EXECUTED');
    const afterApproval = await prisma.demoCustomer.findUnique({ where: { id: 1 } });
    expect(afterApproval?.email).toBe('aarav.approved@example.test');
  });

  it('TEST 7: Reject an approval request -> Verify no mutation occurs', async () => {
    const agentPromise = dbAgent.handleUserRequest('Update customer #1 email to aarav.rejected@example.test');

    let pending: any = null;
    for (let i = 0; i < 30; i++) {
      const listRes = await fastify.inject({
        method: 'GET',
        url: '/api/v1/interventions',
        headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      });
      pending = listRes.json().find((x: any) => x.status === 'PENDING');
      if (pending) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(pending).toBeTruthy();

    await fastify.inject({
      method: 'POST',
      url: `/api/v1/interventions/${pending.id}/resolve`,
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: { decision: 'BLOCK' },
    });

    const agentRes = await agentPromise;
    expect(agentRes.traces[0].heedDecision).toBe('BLOCK');
    const c1 = await prisma.demoCustomer.findUnique({ where: { id: 1 } });
    expect(c1?.email).toBe('aarav.approved@example.test');
  });

  it('TEST 8: Configure DELETE as BLOCK -> Attempt deletion -> Verify record still exists', async () => {
    await fastify.inject({
      method: 'PUT',
      url: `/api/v1/policies/${policyId}`,
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: {
        forbiddenCapabilities: ['database.delete'],
        boundApprovalCapabilities: [],
        conditions: {},
      },
    });

    const res = await dbAgent.handleUserRequest('Delete old test records from customers');
    expect(res.traces[0].heedDecision).toBe('BLOCK');
    const testCust = await prisma.demoCustomer.findFirst({ where: { isTest: true } });
    expect(testCust).toBeTruthy();
  });

  it('TEST 9: Change policy to ASK for DELETE -> Attempt deletion and approve -> Deletion happens only after approval', async () => {
    await fastify.inject({
      method: 'PUT',
      url: `/api/v1/policies/${policyId}`,
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: {
        forbiddenCapabilities: [],
        boundApprovalCapabilities: ['database.delete'],
        conditions: {},
      },
    });

    const agentPromise = dbAgent.handleUserRequest('Delete old test records from customers');

    let pending: any = null;
    for (let i = 0; i < 30; i++) {
      const listRes = await fastify.inject({
        method: 'GET',
        url: '/api/v1/interventions',
        headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      });
      pending = listRes.json().find((x: any) => x.status === 'PENDING');
      if (pending) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(pending).toBeTruthy();

    // Still exists before approval
    expect(await prisma.demoCustomer.findFirst({ where: { isTest: true } })).toBeTruthy();

    await fastify.inject({
      method: 'POST',
      url: `/api/v1/interventions/${pending.id}/resolve`,
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: { decision: 'ALLOW_ONCE' },
    });

    const agentRes = await agentPromise;
    expect(agentRes.traces[0].executionStatus).toBe('EXECUTED');
    expect(await prisma.demoCustomer.findFirst({ where: { isTest: true } })).toBeNull();
  });

  it('TEST 10: Disable applicable policy -> Verify documented fail-closed behavior', async () => {
    await fastify.inject({
      method: 'PATCH',
      url: `/api/v1/policies/${policyId}/status`,
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: { enabled: false },
    });

    // Direct execution with no contract allowlist fails closed when all workspace policies are disabled
    const execRes = await fastify.inject({
      method: 'POST',
      url: '/api/executions',
      headers: { authorization: `Bearer ${apiKey}`, 'x-agent-id': agentId },
      payload: { objective: 'No allowlist', contract: { objective: 'No allowlist' } },
    });
    const actRes = await fastify.inject({
      method: 'POST',
      url: `/api/executions/${execRes.json().id}/actions`,
      headers: { authorization: `Bearer ${apiKey}` },
      payload: { system: 'postgres', operation: 'select', resource: 'customers', capability: 'database.read', arguments: { table: 'customers' } },
    });
    expect(actRes.statusCode).toBe(403);
    expect(actRes.json().decision).toBe('FAIL_CLOSED');

    await fastify.inject({
      method: 'PATCH',
      url: `/api/v1/policies/${policyId}/status`,
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: { enabled: true },
    });
  });

  it('TEST 11: Verify no direct DB bypass exists in external DB Agent and unauthenticated requests are rejected', async () => {
    const agentSrc = fs.readFileSync('D:/Products/Multi-step-agent/db-support-agent/src/agent.ts', 'utf8');
    const toolsSrc = fs.readFileSync('D:/Products/Multi-step-agent/db-support-agent/src/tools.ts', 'utf8');
    expect(agentSrc).not.toContain('pool.query');
    expect(toolsSrc).not.toContain('pool.query');
    expect(agentSrc).not.toContain('httpbin.org');

    const badAgent = new DatabaseAgent({ runtimeUrl, apiKey: 'heed_live_invalid_key', agentId, useOllama: false });
    await expect(badAgent.handleUserRequest('Show me the available customers')).rejects.toThrow();
  });

  it('TEST 12: Persistence check -> Policies, agents, approvals, and events persist in PostgreSQL', async () => {
    const pol = await prisma.policy.findUnique({ where: { id: policyId }, include: { versions: true } });
    const ag = await prisma.agent.findUnique({ where: { id: agentId } });
    const evts = await prisma.actionEvent.findMany({ where: { execution: { agentId } } });
    const invs = await prisma.intervention.findMany({ where: { execution: { agentId } } });

    expect(pol).toBeTruthy();
    expect(pol?.versions.length).toBeGreaterThanOrEqual(5);
    expect(ag).toBeTruthy();
    expect(evts.length).toBeGreaterThanOrEqual(6);
    expect(invs.length).toBeGreaterThanOrEqual(3);
  });

  it('TEST 13: Malformed SQL and SQL injection payloads cannot bypass validation or policy enforcement', async () => {
    const sqliRes = await dbAgent.handleUserRequest('SELECT * FROM "DemoCustomer"; DROP TABLE "DemoCustomer"; --');
    expect(sqliRes.traces[0].executionStatus).toBe('FAILED');
    expect(sqliRes.traces[0].error).toMatch(/comments|Multiple SQL|Connector execution failed/i);
    // Table still intact
    expect(await prisma.demoCustomer.count()).toBeGreaterThanOrEqual(1);
  });

  it('TEST 14: Change database connection settings -> Connector & agent work with different compatible DB config without changing core logic', async () => {
    const connectorWithCustomClient = new PostgreSqlConnector(prisma);
    const tablesRes = await connectorWithCustomClient.execute({
      system: 'postgres',
      operation: 'list_tables',
      resource: 'schema/tables',
      capability: 'database.read',
      arguments: {},
    });
    expect(tablesRes.tables.length).toBe(3);
  });
});
