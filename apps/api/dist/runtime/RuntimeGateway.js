"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RuntimeGateway = void 0;
const ImpactEvaluator_1 = require("./ImpactEvaluator");
class RuntimeGateway {
    // Placeholder dependencies for now
    normalizer;
    trajectoryEngine;
    connectorManager;
    eventStore;
    interventionManager;
    prisma;
    constructor(deps) {
        this.normalizer = deps.normalizer;
        this.trajectoryEngine = deps.trajectoryEngine;
        this.connectorManager = deps.connectorManager;
        this.eventStore = deps.eventStore;
        this.interventionManager = deps.interventionManager;
        this.prisma = deps.prisma;
    }
    async processActionRequest(workspaceIdOrExecutionId, executionIdOrRawRequest, maybeRawRequest) {
        let workspaceId;
        let executionId;
        let rawRequest;
        if (maybeRawRequest !== undefined) {
            workspaceId = workspaceIdOrExecutionId;
            executionId = executionIdOrRawRequest;
            rawRequest = maybeRawRequest;
        }
        else {
            workspaceId = "default-workspace";
            executionId = workspaceIdOrExecutionId;
            rawRequest = executionIdOrRawRequest;
        }
        console.log(`[RuntimeGateway] Processing action request for execution ${executionId}`);
        const prisma = this.prisma;
        // Idempotency check
        if (prisma && rawRequest?.idempotencyKey) {
            const existing = prisma.actionEvent?.findFirst ? await prisma.actionEvent.findFirst({
                where: {
                    idempotencyKey: rawRequest.idempotencyKey,
                    ...(workspaceId !== "default-workspace" ? { execution: { agent: { workspaceId } } } : {})
                }
            }) : null;
            if (existing) {
                console.log(`[RuntimeGateway] Idempotency match for key ${rawRequest.idempotencyKey}. Returning existing result.`);
                // Note: For MVP, returning the metadata. In a real system, we'd store and return the actual execution result payload.
                return existing.payloadMetadata || { status: existing.status };
            }
        }
        let evaluationMode = "ENFORCE";
        const lifecycle = [
            { stage: "REQUEST", status: "COMPLETED", timestamp: new Date().toISOString(), detail: `${rawRequest.system}.${rawRequest.operation}` }
        ];
        try {
            if (prisma?.execution) {
                const execution = prisma.execution.findFirst ? await prisma.execution.findFirst({
                    where: workspaceId !== "default-workspace" ? { id: executionId, agent: { workspaceId } } : { id: executionId },
                    include: { agent: true }
                }) : (prisma.execution.findUnique ? await prisma.execution.findUnique({ where: { id: executionId } }) : null);
                if (execution) {
                    if (execution.agent && (execution.agent.status === "PAUSED" || execution.agent.status === "DEACTIVATED")) {
                        const err = new Error(`Agent '${execution.agent.name}' is ${execution.agent.status} and cannot execute actions.`);
                        err.decision = "BLOCK";
                        err.reasons = [`[AGENT_STATUS] Agent is currently ${execution.agent.status}.`];
                        throw err;
                    }
                    if (execution.agentId && prisma.agent?.update) {
                        await prisma.agent.update({ where: { id: execution.agentId }, data: { lastActivityAt: new Date() } }).catch(() => { });
                    }
                    evaluationMode = execution.evaluationMode || "ENFORCE";
                    if (["COMPLETED", "TERMINATED", "FAILED", "BLOCKED", "AWAITING_APPROVAL"].includes(execution.status)) {
                        throw new Error(`Invalid transition: Cannot execute action from state ${execution.status}`);
                    }
                    if (execution.status !== "RUNNING" && prisma.execution.update) {
                        await prisma.execution.update({ where: { id: executionId }, data: { status: "RUNNING" } });
                    }
                }
            }
        }
        catch (e) {
            if (e.message.includes("Invalid transition") || e.decision === "BLOCK")
                throw e;
        }
        // 1. Normalize and redact action metadata
        const actionMetadata = await this.normalizer.normalize(executionId, rawRequest);
        lifecycle.push({ stage: "VALIDATION", status: "COMPLETED", timestamp: new Date().toISOString() });
        if (prisma?.execution) {
            const execution = prisma.execution.findFirst ? await prisma.execution.findFirst({
                where: workspaceId !== "default-workspace" ? { id: executionId, agent: { workspaceId } } : { id: executionId }
            }) : (prisma.execution.findUnique ? await prisma.execution.findUnique({ where: { id: executionId } }) : null);
            if (execution) {
                actionMetadata.agentId = execution.agentId;
            }
        }
        // 2. Trajectory Engine determines ALLOW, ASK, or BLOCK
        let contract = null;
        let previousActions = [];
        let objective = "Fallback objective";
        try {
            if (!prisma)
                throw new Error("Database client not injected.");
            const dbContract = prisma.executionContract?.findFirst ? await prisma.executionContract.findFirst({
                where: workspaceId !== "default-workspace" ? { executionId, execution: { agent: { workspaceId } } } : { executionId }
            }) : (prisma.executionContract?.findUnique ? await prisma.executionContract.findUnique({ where: { executionId } }) : null);
            if (!dbContract) {
                throw new Error(`Fail-closed: No execution contract found for execution ${executionId}. Cannot authorize action without a contract.`);
            }
            contract = dbContract;
            objective = dbContract.objective;
            const events = prisma.actionEvent?.findMany ? await prisma.actionEvent.findMany({
                where: { executionId, ...(workspaceId !== "default-workspace" ? { execution: { agent: { workspaceId } } } : {}), status: "ALLOWED" }, // only allowed actions make up trajectory
                orderBy: { timestamp: 'asc' }
            }) : [];
            previousActions = events.map((e) => ({
                system: e.system,
                operation: e.operation,
                resource: e.resource,
                capability: e.capability || undefined,
                sensitivity: e.sensitivity,
            }));
            // Phase 2: Load Live Workspace Policies & Snapshots
            const livePolicies = prisma.policy?.findMany ? await prisma.policy.findMany({
                where: { workspaceId },
                include: {
                    versions: {
                        where: { status: "PUBLISHED" },
                        orderBy: { version: "desc" },
                        take: 1
                    }
                }
            }) : [];
            const liveVersions = livePolicies
                .filter((p) => p.enabled !== false)
                .map((p) => p.versions?.[0] ? { ...p.versions[0], policyName: p.name, enabled: p.enabled !== false } : null)
                .filter(Boolean);
            const snapshots = prisma.executionPolicySnapshot?.findMany ? await prisma.executionPolicySnapshot.findMany({
                where: { executionId, ...(workspaceId !== "default-workspace" ? { execution: { agent: { workspaceId } } } : {}) },
                include: { policyVersion: { include: { policy: true } } }
            }) : [];
            // Merge: Live updated policies take precedence so changes take effect immediately
            const policyMap = new Map();
            for (const s of snapshots) {
                if (s.policyVersion && s.policyVersion.policy?.enabled !== false) {
                    policyMap.set(s.policyVersion.policyId || s.policyVersion.id, {
                        ...s.policyVersion,
                        policyName: s.policyVersion.policy?.name,
                        enabled: s.policyVersion.policy?.enabled !== false
                    });
                }
            }
            for (const v of liveVersions) {
                policyMap.set(v.policyId || v.id, v);
            }
            // If workspace has policies defined, but ALL of them are disabled, and contract has no explicit allowlist, fail closed
            if (livePolicies.length > 0 && liveVersions.length === 0) {
                const hasContractAllowlist = (contract?.allowedCapabilities?.length || 0) > 0 || (contract?.allowedSystems?.length || 0) > 0;
                if (!hasContractAllowlist) {
                    throw new Error("Fail-closed: All workspace policies are disabled and no explicit contract allowlist is configured.");
                }
            }
            actionMetadata.activePolicyVersions = Array.from(policyMap.values());
        }
        catch (e) {
            console.error(`[RuntimeGateway] Evaluation Context failure: ${e.message}`);
            const err = new Error(`Security Evaluation Failure: ${e.message}`);
            err.decision = "FAIL_CLOSED";
            err.reasons = ["Failed to retrieve execution context (contract or trajectory or policies)."];
            throw err;
        }
        const decision = await this.trajectoryEngine.evaluate({
            action: actionMetadata,
            contract: contract || undefined,
            objective,
            previousActions
        });
        // IMPACT AWARE AUTONOMY
        let connector;
        let metadata;
        let currentBudget = 30;
        let consumedBudget = 0;
        let currentTrustState = "TRUSTED";
        let finalImpactWeight = 1;
        let newTrustState = "TRUSTED";
        try {
            connector = typeof this.connectorManager?.getConnector === "function" ? this.connectorManager.getConnector(actionMetadata.system) : null;
            metadata = (typeof connector?.getOperationMetadata === "function" ?
                connector.getOperationMetadata(actionMetadata.operation, actionMetadata.capability) : null) || {
                reversibility: "UNKNOWN",
                impactWeight: 3,
                dataSensitivity: "INTERNAL",
                trustEffect: "NONE",
                compensationAvailable: false
            };
            if (prisma) {
                const ex = await prisma.execution.findUnique({ where: { id: executionId } });
                if (ex) {
                    currentBudget = ex.impactBudget;
                    consumedBudget = ex.impactConsumed;
                    currentTrustState = ex.trustState;
                }
            }
            const evaluator = new ImpactEvaluator_1.ImpactEvaluator();
            const impactResult = evaluator.evaluate(actionMetadata, metadata, currentBudget, consumedBudget, currentTrustState, decision);
            decision.decision = impactResult.decision;
            decision.reasons.push(...impactResult.signals);
            finalImpactWeight = impactResult.impactWeight;
            newTrustState = impactResult.newTrustState;
        }
        catch (err) {
            console.error("[RuntimeGateway] Impact evaluation failed", err);
        }
        console.log(`[RuntimeGateway] Decision for ${actionMetadata.system}.${actionMetadata.operation}: ${decision.decision} (Mode: ${evaluationMode})`);
        lifecycle.push({
            stage: "POLICY_EVALUATION",
            status: "COMPLETED",
            timestamp: new Date().toISOString(),
            detail: decision.matchedPolicies?.join(", ") || "Evaluated"
        });
        lifecycle.push({
            stage: "DECISION",
            status: decision.decision,
            timestamp: new Date().toISOString(),
            detail: decision.reasons[0]
        });
        // 3. Handle decision
        let actionEventId;
        if (decision.decision === "BLOCK") {
            actionEventId = await this.eventStore.recordActionBlocked(workspaceId, actionMetadata, decision);
            if (actionEventId && prisma?.actionEvent?.update) {
                await prisma.actionEvent.update({ where: { id: actionEventId }, data: { lifecycle } }).catch(() => { });
            }
            if (evaluationMode === "ENFORCE") {
                const err = new Error(`Action blocked: ${decision.reasons.join(", ")}`);
                err.decision = "BLOCK";
                err.reasons = decision.reasons;
                throw err;
            }
            else {
                console.log(`[RuntimeGateway] Observe Mode bypass: Action would have been blocked.`);
            }
        }
        else if (decision.decision === "ASK" || decision.decision === "BOUND_APPROVAL") {
            actionEventId = await this.eventStore.recordActionFlagged(workspaceId, actionMetadata, decision);
            lifecycle.push({ stage: "APPROVAL", status: "PENDING", timestamp: new Date().toISOString() });
            if (actionEventId && prisma?.actionEvent?.update) {
                await prisma.actionEvent.update({ where: { id: actionEventId }, data: { lifecycle } }).catch(() => { });
            }
            if (evaluationMode === "ENFORCE") {
                console.log(`[RuntimeGateway] Execution ${executionId} paused. Creating intervention for human approval...`);
                if (prisma) {
                    await prisma.execution.update({ where: { id: executionId }, data: { status: "AWAITING_APPROVAL" } }).catch(() => { });
                }
                const interventionManager = this.interventionManager;
                const intervention = await interventionManager.createIntervention(workspaceId, executionId, actionMetadata, decision, actionEventId);
                console.log(`[RuntimeGateway] Intervention created: ${intervention.id}. Waiting for resolution...`);
                const timeoutMs = Number(process.env.HEED_APPROVAL_TIMEOUT_MS || 300000);
                const humanDecision = await new Promise((resolve) => {
                    const timer = setTimeout(async () => {
                        if (typeof interventionManager.expireIntervention === "function") {
                            await interventionManager.expireIntervention(intervention.id).catch(() => { });
                        }
                        resolve("EXPIRED");
                    }, timeoutMs);
                    interventionManager.once(`resolved:${intervention.id}`, (dec) => {
                        clearTimeout(timer);
                        resolve(dec);
                    });
                    interventionManager.once(`expired:${intervention.id}`, () => {
                        clearTimeout(timer);
                        resolve("EXPIRED");
                    });
                });
                console.log(`[RuntimeGateway] Intervention ${intervention.id} resolved with: ${humanDecision}`);
                lifecycle.push({ stage: "APPROVAL", status: humanDecision, timestamp: new Date().toISOString() });
                if (humanDecision === "EXPIRED") {
                    if (prisma)
                        await prisma.execution.update({ where: { id: executionId }, data: { status: "PAUSED" } }).catch(() => { });
                    const err = new Error(`Approval request timed out and expired.`);
                    err.decision = "EXPIRED";
                    err.reasons = ["Human approval timed out before resolution."];
                    throw err;
                }
                if (humanDecision === "TERMINATE_EXECUTION") {
                    if (prisma)
                        await prisma.execution.update({ where: { id: executionId }, data: { status: "TERMINATED" } }).catch(() => { });
                    const err = new Error(`Execution terminated by human intervention.`);
                    err.decision = "TERMINATED";
                    err.reasons = ["Human review: TERMINATE"];
                    await this.runCompensation(workspaceId, executionId);
                    throw err;
                }
                if (humanDecision === "BLOCK") {
                    await this.eventStore.recordActionBlocked(workspaceId, actionMetadata, decision);
                    if (prisma)
                        await prisma.execution.update({ where: { id: executionId }, data: { status: "RUNNING" } }).catch(() => { });
                    const err = new Error(`Action blocked by human intervention.`);
                    err.decision = "BLOCK";
                    err.reasons = ["Human review: BLOCK"];
                    await this.runCompensation(workspaceId, executionId);
                    throw err;
                }
                // If ALLOW_ONCE, we fall through to ALLOW execution
                if (prisma)
                    await prisma.execution.update({ where: { id: executionId }, data: { status: "RUNNING" } }).catch(() => { });
            }
            else {
                console.log(`[RuntimeGateway] Observe Mode bypass: Action would have asked for human approval.`);
            }
        }
        // ALLOW (or ALLOW_ONCE or OBSERVE bypass)
        const allowedEventId = await this.eventStore.recordActionAllowed(workspaceId, actionMetadata, decision);
        const targetEventId = allowedEventId || actionEventId;
        // 4. Execute through the proper connector
        const execStart = Date.now();
        lifecycle.push({ stage: "EXECUTION", status: "STARTED", timestamp: new Date().toISOString() });
        let result;
        try {
            result = await this.connectorManager.execute(rawRequest);
        }
        catch (connectorErr) {
            const durationMs = Date.now() - execStart;
            const rawMsg = connectorErr?.message || "Connector execution failed";
            const safeError = rawMsg.replace(/(bearer\s+|token=|password=|secret=|key=)\S+/gi, "$1[REDACTED]");
            lifecycle.push({ stage: "RESULT", status: "FAILED", timestamp: new Date().toISOString(), detail: safeError });
            if (typeof this.eventStore.recordActionFailed === "function") {
                await this.eventStore.recordActionFailed(workspaceId, actionMetadata, safeError, targetEventId, durationMs).catch(() => { });
            }
            if (targetEventId && prisma?.actionEvent?.update) {
                await prisma.actionEvent.update({ where: { id: targetEventId }, data: { lifecycle } }).catch(() => { });
            }
            throw new Error(`Connector execution failed: ${safeError}`);
        }
        const durationMs = Date.now() - execStart;
        lifecycle.push({ stage: "RESULT", status: "EXECUTED", timestamp: new Date().toISOString() });
        // Atomic Budget Accounting
        if (prisma?.$transaction && evaluationMode === "ENFORCE") {
            try {
                await prisma.$transaction(async (tx) => {
                    const ex = await tx.execution.findUnique({ where: { id: executionId } });
                    if (ex) {
                        if (ex.impactBudget - ex.impactConsumed < finalImpactWeight) {
                            console.warn("Concurrency Warning: Budget exceeded during atomic transaction");
                        }
                        await tx.execution.update({
                            where: { id: executionId },
                            data: {
                                impactConsumed: { increment: finalImpactWeight },
                                trustState: newTrustState
                            }
                        });
                    }
                });
            }
            catch (err) {
                console.error("Atomic accounting failed", err);
            }
        }
        // 5. Record outcome
        await this.eventStore.recordActionExecuted(workspaceId, actionMetadata, result, targetEventId, durationMs);
        // Record action event metadata for compensation and tracking
        if (prisma && targetEventId) {
            await prisma.actionEvent.update({
                where: { id: targetEventId },
                data: {
                    ...(metadata ? {
                        impactWeight: metadata.impactWeight,
                        reversibility: metadata.reversibility,
                        trustStateAfter: newTrustState
                    } : {}),
                    lifecycle
                }
            }).catch(() => { });
        }
        return result;
    }
    async runCompensation(workspaceId, executionId) {
        if (!this.prisma?.actionEvent?.findMany)
            return;
        console.log(`[RuntimeGateway] Initiating compensation for execution ${executionId}`);
        const events = await this.prisma.actionEvent.findMany({
            where: { executionId, status: "EXECUTED" },
            orderBy: { timestamp: 'desc' }
        });
        for (const event of events) {
            if (event.reversibility === "REVERSIBLE") {
                try {
                    const connector = this.connectorManager.getConnector(event.system);
                    if (connector && typeof connector.compensate === "function") {
                        const comp = await this.prisma.compensation.create({
                            data: {
                                executionId,
                                actionEventId: event.id,
                                status: "RUNNING"
                            }
                        });
                        try {
                            // Note: For MVP, reconstruct basic rawRequest from event
                            const fakeRawReq = {
                                system: event.system,
                                operation: event.operation,
                                resource: event.resource,
                                arguments: event.payloadMetadata?.arguments || {}
                            };
                            const result = await connector.compensate(fakeRawReq);
                            await this.prisma.compensation.update({
                                where: { id: comp.id },
                                data: { status: "SUCCEEDED", completedAt: new Date(), resultMetadata: result || {} }
                            });
                            console.log(`[Compensation] Reverted ${event.system}.${event.operation} successfully.`);
                        }
                        catch (err) {
                            await this.prisma.compensation.update({
                                where: { id: comp.id },
                                data: { status: "FAILED", completedAt: new Date(), error: err.message }
                            });
                            console.error(`[Compensation] Failed reverting ${event.system}.${event.operation}: ${err.message}`);
                        }
                    }
                    else {
                        // Record skip
                        await this.prisma.compensation.create({
                            data: {
                                executionId,
                                actionEventId: event.id,
                                status: "SKIPPED",
                                error: "No compensate function available"
                            }
                        });
                    }
                }
                catch (e) {
                    console.error("Compensation orchestration error", e);
                }
            }
        }
    }
}
exports.RuntimeGateway = RuntimeGateway;
