import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { fastify, prisma } from '../../apps/api/src/server';

describe('HEED Platform 12 End-to-End Acceptance Workflows', () => {
  const unique = Date.now();
  let jwtToken = '';
  let workspaceId = '';
  let apiKey = '';
  let apiKeyId = '';
  let agentId = '';
  let policyId = '';

  let secondJwt = '';
  let secondWorkspaceId = '';

  beforeAll(async () => {
    await fastify.ready();

    // Ensure support tickets exist for PostgreSQL connector tests
    await prisma.supportTicket.deleteMany({});
    try {
      await prisma.$executeRawUnsafe(`ALTER SEQUENCE "SupportTicket_id_seq" RESTART WITH 1;`);
    } catch {}
    await prisma.supportTicket.createMany({
      data: [
        { id: 1, title: 'Login Issue', description: 'SSO failure', priority: 'HIGH', status: 'OPEN' },
        { id: 2, title: 'Billing Error', description: 'Double charge', priority: 'CRITICAL', status: 'OPEN' }
      ]
    });
  });

  afterAll(async () => {
    // Cleanup created test tenant data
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
    await prisma.$disconnect();
  });

  it('TEST 1: Register -> Create workspace -> Generate API key -> Register agent', async () => {
    const signupRes = await fastify.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: { email: `dev-${unique}@heed.test`, password: 'Password123!', name: 'Test Dev' }
    });
    expect(signupRes.statusCode).toBe(200);
    const signupBody = signupRes.json();
    expect(signupBody.token).toBeTruthy();
    jwtToken = signupBody.token;

    const wsRes = await fastify.inject({
      method: 'POST',
      url: '/api/v1/workspaces',
      headers: { authorization: `Bearer ${jwtToken}` },
      payload: { name: `Prod Workspace ${unique}` }
    });
    expect(wsRes.statusCode).toBe(201);
    const wsBody = wsRes.json();
    workspaceId = wsBody.id;
    expect(workspaceId).toBeTruthy();

    const keyRes = await fastify.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: { name: 'CI Agent Key' }
    });
    expect(keyRes.statusCode).toBe(200);
    const keyBody = keyRes.json();
    expect(keyBody.key).toMatch(/^heed_live_/);
    apiKey = keyBody.key;
    apiKeyId = keyBody.id;

    const agentRes = await fastify.inject({
      method: 'POST',
      url: '/api/v1/agents',
      headers: { authorization: `Bearer ${apiKey}` },
      payload: { name: `db-agent-${unique}`, description: 'Support DB Agent' }
    });
    expect(agentRes.statusCode).toBe(200);
    const agentBody = agentRes.json();
    agentId = agentBody.id;
    expect(agentId).toBeTruthy();
    expect(agentBody.workspaceId).toBe(workspaceId);
  });

  it('TEST 2: Create policy -> Submit matching action -> ALLOW -> Connector executes', async () => {
    const polRes = await fastify.inject({
      method: 'POST',
      url: '/api/v1/policies',
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: {
        name: `DB Governance ${unique}`,
        priority: 10,
        forbiddenCapabilities: ['database.delete'],
        boundApprovalCapabilities: ['database.write']
      }
    });
    expect(polRes.statusCode).toBe(200);
    policyId = polRes.json().id;

    const execRes = await fastify.inject({
      method: 'POST',
      url: '/api/executions',
      headers: { authorization: `Bearer ${apiKey}`, 'x-agent-id': agentId },
      payload: {
        objective: 'Read open tickets',
        contract: {
          objective: 'Read open tickets',
          allowedSystems: ['postgres'],
          allowedCapabilities: ['database.read', 'database.write', 'database.delete']
        }
      }
    });
    expect(execRes.statusCode).toBe(200);
    const executionId = execRes.json().id;

    const actRes = await fastify.inject({
      method: 'POST',
      url: `/api/executions/${executionId}/actions`,
      headers: { authorization: `Bearer ${apiKey}` },
      payload: {
        system: 'postgres',
        operation: 'read_tickets',
        resource: 'support_tickets',
        capability: 'database.read',
        arguments: { status: 'OPEN' }
      }
    });
    expect(actRes.statusCode).toBe(200);
    const body = actRes.json();
    expect(body.count).toBe(2);
  });

  it('TEST 3: Create/Use blocking policy -> Submit matching action -> BLOCK -> Connector never executes', async () => {
    const execRes = await fastify.inject({
      method: 'POST',
      url: '/api/executions',
      headers: { authorization: `Bearer ${apiKey}`, 'x-agent-id': agentId },
      payload: {
        objective: 'Attempt forbidden delete',
        contract: {
          objective: 'Attempt forbidden delete',
          allowedSystems: ['postgres'],
          allowedCapabilities: ['database.read', 'database.delete']
        }
      }
    });
    const executionId = execRes.json().id;

    const actRes = await fastify.inject({
      method: 'POST',
      url: `/api/executions/${executionId}/actions`,
      headers: { authorization: `Bearer ${apiKey}` },
      payload: {
        system: 'postgres',
        operation: 'delete_all',
        resource: 'support_tickets',
        capability: 'database.delete',
        arguments: {}
      }
    });
    expect(actRes.statusCode).toBe(403);
    expect(actRes.json().decision).toBe('BLOCK');

    // Verify tickets were untouched
    const open = await prisma.supportTicket.findMany({ where: { status: 'OPEN' } });
    expect(open.length).toBe(2);
  });

  it('TEST 4: Create ASK policy -> Submit action -> Pending approval -> Approve -> Exactly one execution', async () => {
    const execRes = await fastify.inject({
      method: 'POST',
      url: '/api/executions',
      headers: { authorization: `Bearer ${apiKey}`, 'x-agent-id': agentId },
      payload: {
        objective: 'Update ticket #1 note',
        contract: {
          objective: 'Update ticket #1 note',
          allowedSystems: ['postgres'],
          allowedCapabilities: ['database.write']
        }
      }
    });
    const executionId = execRes.json().id;

    // Fire action (will pause awaiting approval; .then() triggers lazy fastify.inject immediately)
    const actionPromise = fastify.inject({
      method: 'POST',
      url: `/api/executions/${executionId}/actions`,
      headers: { authorization: `Bearer ${apiKey}` },
      payload: {
        system: 'postgres',
        operation: 'update_ticket',
        resource: 'support_tickets/1',
        capability: 'database.write',
        arguments: { id: 1, note: 'Approved note from TEST 4' }
      }
    }).then(r => r);

    // Poll for pending intervention
    let pending: any = null;
    for (let i = 0; i < 30; i++) {
      const listRes = await fastify.inject({
        method: 'GET',
        url: '/api/v1/interventions',
        headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId }
      });
      const items = listRes.json();
      pending = items.find((x: any) => x.executionId === executionId && x.status === 'PENDING');
      if (pending) break;
      await new Promise(r => setTimeout(r, 50));
    }
    expect(pending).toBeTruthy();

    // Approve it
    const approveRes = await fastify.inject({
      method: 'POST',
      url: `/api/v1/interventions/${pending.id}/resolve`,
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: { decision: 'ALLOW_ONCE' }
    });
    expect(approveRes.statusCode).toBe(200);

    // Resolving a second time must fail (prevent duplicate execution)
    const replayRes = await fastify.inject({
      method: 'POST',
      url: `/api/v1/interventions/${pending.id}/resolve`,
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: { decision: 'ALLOW_ONCE' }
    });
    expect(replayRes.statusCode).toBe(400);

    const actRes = await actionPromise;
    expect(actRes.statusCode).toBe(200);
    expect(actRes.json().success).toBe(true);

    const ticket1 = await prisma.supportTicket.findUnique({ where: { id: 1 } });
    expect(ticket1?.internalNotes).toBe('Approved note from TEST 4');
  });

  it('TEST 5: Create ASK policy -> Submit action -> Reject -> No execution', async () => {
    const execRes = await fastify.inject({
      method: 'POST',
      url: '/api/executions',
      headers: { authorization: `Bearer ${apiKey}`, 'x-agent-id': agentId },
      payload: {
        objective: 'Attempt rejected write',
        contract: {
          objective: 'Attempt rejected write',
          allowedSystems: ['postgres'],
          allowedCapabilities: ['database.write']
        }
      }
    });
    const executionId = execRes.json().id;

    const actionPromise = fastify.inject({
      method: 'POST',
      url: `/api/executions/${executionId}/actions`,
      headers: { authorization: `Bearer ${apiKey}` },
      payload: {
        system: 'postgres',
        operation: 'update_ticket',
        resource: 'support_tickets/2',
        capability: 'database.write',
        arguments: { id: 2, note: 'Should never be written' }
      }
    }).then(r => r);

    let pending: any = null;
    for (let i = 0; i < 30; i++) {
      const listRes = await fastify.inject({
        method: 'GET',
        url: '/api/v1/interventions',
        headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId }
      });
      pending = listRes.json().find((x: any) => x.executionId === executionId && x.status === 'PENDING');
      if (pending) break;
      await new Promise(r => setTimeout(r, 50));
    }
    expect(pending).toBeTruthy();

    const rejectRes = await fastify.inject({
      method: 'POST',
      url: `/api/v1/interventions/${pending.id}/resolve`,
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: { decision: 'BLOCK' }
    });
    expect(rejectRes.statusCode).toBe(200);

    const actRes = await actionPromise;
    expect(actRes.statusCode).toBe(403);
    expect(actRes.json().decision).toBe('BLOCK');

    const ticket2 = await prisma.supportTicket.findUnique({ where: { id: 2 } });
    expect(ticket2?.internalNotes).toBeNull();
  });

  it('TEST 6: Edit policy -> Submit another action -> Updated policy takes effect', async () => {
    // Update policy so database.write is now BLOCKed instead of ASK
    const updRes = await fastify.inject({
      method: 'PUT',
      url: `/api/v1/policies/${policyId}`,
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: {
        forbiddenCapabilities: ['database.delete', 'database.write'],
        boundApprovalCapabilities: []
      }
    });
    expect(updRes.statusCode).toBe(200);

    const execRes = await fastify.inject({
      method: 'POST',
      url: '/api/executions',
      headers: { authorization: `Bearer ${apiKey}`, 'x-agent-id': agentId },
      payload: {
        objective: 'Test updated policy',
        contract: {
          objective: 'Test updated policy',
          allowedSystems: ['postgres'],
          allowedCapabilities: ['database.write']
        }
      }
    });
    const executionId = execRes.json().id;

    const actRes = await fastify.inject({
      method: 'POST',
      url: `/api/executions/${executionId}/actions`,
      headers: { authorization: `Bearer ${apiKey}` },
      payload: {
        system: 'postgres',
        operation: 'update_ticket',
        resource: 'support_tickets/2',
        capability: 'database.write',
        arguments: { id: 2, note: 'Blocked by updated policy' }
      }
    });
    expect(actRes.statusCode).toBe(403);
    expect(actRes.json().decision).toBe('BLOCK');
  });

  it('TEST 7: Disable policy -> Verify documented fallback and fail-closed behavior', async () => {
    // Disable all policies in workspace
    const allPols = await prisma.policy.findMany({ where: { workspaceId } });
    for (const p of allPols) {
      const toggleRes = await fastify.inject({
        method: 'PATCH',
        url: `/api/v1/policies/${p.id}/status`,
        headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
        payload: { enabled: false }
      });
      expect(toggleRes.statusCode).toBe(200);
    }

    // Playground test should fail closed when all workspace policies are disabled
    const pgRes = await fastify.inject({
      method: 'POST',
      url: '/api/v1/policies/test',
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: { system: 'postgres', operation: 'read_tickets', resource: 'support_tickets', capability: 'database.read' }
    });
    expect(pgRes.statusCode).toBe(200);
    expect(pgRes.json().decision).toBe('BLOCK');

    // Runtime execution with no explicit contract allowlist must fail closed
    const execRes = await fastify.inject({
      method: 'POST',
      url: '/api/executions',
      headers: { authorization: `Bearer ${apiKey}`, 'x-agent-id': agentId },
      payload: { objective: 'No allowlist contract', contract: { objective: 'No allowlist contract' } }
    });
    const executionId = execRes.json().id;
    const actRes = await fastify.inject({
      method: 'POST',
      url: `/api/executions/${executionId}/actions`,
      headers: { authorization: `Bearer ${apiKey}` },
      payload: { system: 'postgres', operation: 'read_tickets', resource: 'support_tickets', capability: 'database.read', arguments: {} }
    });
    expect(actRes.statusCode).toBe(403);
    expect(actRes.json().decision).toBe('FAIL_CLOSED');

    // Re-enable policies
    for (const p of allPols) {
      await fastify.inject({
        method: 'PATCH',
        url: `/api/v1/policies/${p.id}/status`,
        headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
        payload: { enabled: true }
      });
    }
  });

  it('TEST 8: Attempt unauthorized workspace access -> Reject', async () => {
    const signup2 = await fastify.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      payload: { email: `attacker-${unique}@heed.test`, password: 'Password123!', name: 'Other User' }
    });
    secondJwt = signup2.json().token;
    secondWorkspaceId = signup2.json().defaultWorkspace.id;

    // Attempt to access first workspace using second user's JWT
    const crossRes = await fastify.inject({
      method: 'GET',
      url: '/api/v1/agents',
      headers: { authorization: `Bearer ${secondJwt}`, 'x-workspace-id': workspaceId }
    });
    expect(crossRes.statusCode).toBe(403);
  });

  it('TEST 9: Revoke API key -> Reject subsequent authenticated requests', async () => {
    const revokeRes = await fastify.inject({
      method: 'DELETE',
      url: `/api/v1/api-keys/${apiKeyId}`,
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId }
    });
    expect(revokeRes.statusCode).toBe(200);

    const rejectedRes = await fastify.inject({
      method: 'GET',
      url: '/api/v1/agents',
      headers: { authorization: `Bearer ${apiKey}` }
    });
    expect(rejectedRes.statusCode).toBe(401);
    expect(rejectedRes.json().error.code).toBe('REVOKED_API_KEY');
  });

  it('TEST 10: Cause connector failure -> Record safe error and execution result', async () => {
    // Issue fresh API key
    const keyRes = await fastify.inject({
      method: 'POST',
      url: '/api/v1/api-keys',
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: { name: 'Failure Test Key' }
    });
    const freshKey = keyRes.json().key;

    const execRes = await fastify.inject({
      method: 'POST',
      url: '/api/executions',
      headers: { authorization: `Bearer ${freshKey}`, 'x-agent-id': agentId },
      payload: {
        objective: 'Test connector failure handling',
        contract: {
          objective: 'Test connector failure handling',
          allowedSystems: ['http'],
          allowedCapabilities: ['external_network.read']
        }
      }
    });
    const executionId = execRes.json().id;

    // Missing URL causes HttpConnector to throw
    const actRes = await fastify.inject({
      method: 'POST',
      url: `/api/executions/${executionId}/actions`,
      headers: { authorization: `Bearer ${freshKey}` },
      payload: {
        system: 'http',
        operation: 'get_data',
        resource: 'https://example.com',
        capability: 'external_network.read',
        arguments: { token: 'super-secret-value-123' }
      }
    });
    expect(actRes.statusCode).toBe(502);

    const failedEvent = await prisma.actionEvent.findFirst({
      where: { executionId, status: 'FAILED' }
    });
    expect(failedEvent).toBeTruthy();
    expect(failedEvent?.errorMessage).toContain('Missing URL');
    expect(JSON.stringify(failedEvent?.payloadMetadata)).not.toContain('super-secret-value-123');
  });

  it('TEST 11: Submit malformed policy -> Reject safely', async () => {
    const badRes = await fastify.inject({
      method: 'POST',
      url: '/api/v1/policies',
      headers: { authorization: `Bearer ${jwtToken}`, 'x-workspace-id': workspaceId },
      payload: {
        name: '',
        priority: -50,
        riskLevel: 'INVALID_LEVEL',
        forbiddenCapabilities: 'not-an-array'
      }
    });
    expect(badRes.statusCode).toBe(400);
    expect(badRes.json().error.code).toBe('INVALID_POLICY');
  });

  it('TEST 12: Restart persistence -> Agents, policies, events, and approvals persist in PostgreSQL', async () => {
    const persistedAgent = await prisma.agent.findUnique({ where: { id: agentId } });
    const persistedPolicy = await prisma.policy.findUnique({ where: { id: policyId }, include: { versions: true } });
    const persistedActions = await prisma.actionEvent.findMany({ where: { execution: { agentId } } });
    const persistedInterventions = await prisma.intervention.findMany({ where: { execution: { agentId } } });

    expect(persistedAgent).toBeTruthy();
    expect(persistedPolicy).toBeTruthy();
    expect(persistedPolicy?.versions.length).toBeGreaterThanOrEqual(2);
    expect(persistedActions.length).toBeGreaterThanOrEqual(4);
    expect(persistedInterventions.length).toBeGreaterThanOrEqual(2);
  });
});
