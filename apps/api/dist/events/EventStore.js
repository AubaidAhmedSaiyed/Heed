"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EventStore = void 0;
const crypto_1 = require("crypto");
class EventStore {
    prisma;
    constructor(prisma) {
        this.prisma = prisma;
    }
    async appendEvent(workspaceId, executionId, type, payload, actionEventData) {
        return await this.prisma.$transaction(async (tx) => {
            // 1. Get last event under exclusive lock
            const lastEvent = await tx.event.findFirst({
                where: { executionId, execution: { agent: { workspaceId } } },
                orderBy: { timestamp: 'desc' },
                select: { currentEventHash: true }
            });
            const previousHash = lastEvent?.currentEventHash || null;
            const payloadStr = JSON.stringify(payload);
            const contentToHash = previousHash ? `${previousHash}:${payloadStr}` : payloadStr;
            const currentHash = (0, crypto_1.createHash)("sha256").update(contentToHash).digest("hex");
            let actionEvent;
            // 2. Insert ActionEvent if present
            if (actionEventData) {
                if (actionEventData.idempotencyKey) {
                    actionEvent = await tx.actionEvent.upsert({
                        where: { idempotencyKey: actionEventData.idempotencyKey },
                        update: { status: actionEventData.status },
                        create: actionEventData
                    });
                }
                else {
                    actionEvent = await tx.actionEvent.create({
                        data: actionEventData
                    });
                }
            }
            // 3. Insert Audit Event
            const auditEvent = await tx.event.create({
                data: {
                    executionId,
                    type,
                    payload,
                    previousEventHash: previousHash,
                    currentEventHash: currentHash
                }
            });
            return { auditEvent, actionEventId: actionEvent?.id };
        });
    }
    async recordActionRequested(workspaceId, action) {
        await this.appendEvent(workspaceId, action.executionId, "ACTION_REQUESTED", action);
    }
    async recordActionAllowed(workspaceId, action, decision) {
        const actionEventData = this.buildActionEventData(action, decision, "ALLOWED");
        const result = await this.appendEvent(workspaceId, action.executionId, "ACTION_ALLOWED", { action, decision }, actionEventData);
        return result.actionEventId;
    }
    async recordActionBlocked(workspaceId, action, decision) {
        console.log(`[EventStore] Action BLOCKED recorded for ${action.operation}`);
        const actionEventData = this.buildActionEventData(action, decision, "BLOCKED");
        const result = await this.appendEvent(workspaceId, action.executionId, "ACTION_BLOCKED", { action, decision }, actionEventData);
        return result.actionEventId;
    }
    async recordActionFlagged(workspaceId, action, decision) {
        console.log(`[EventStore] Action FLAGGED (ASK) recorded for ${action.operation}`);
        const actionEventData = this.buildActionEventData(action, decision, "FLAGGED");
        const result = await this.appendEvent(workspaceId, action.executionId, "ACTION_FLAGGED", { action, decision }, actionEventData);
        return result.actionEventId;
    }
    async recordActionExecuted(workspaceId, action, result, actionEventId, durationMs) {
        if (actionEventId && this.prisma?.actionEvent?.update) {
            await this.prisma.actionEvent.update({
                where: { id: actionEventId },
                data: {
                    status: "EXECUTED",
                    durationMs: durationMs ?? null,
                    resultMetadata: typeof result === "object" && result !== null ? result : { value: result }
                }
            }).catch(() => { });
        }
        await this.appendEvent(workspaceId, action.executionId, "ACTION_EXECUTED", { action, result, durationMs });
    }
    async recordActionFailed(workspaceId, action, safeError, actionEventId, durationMs) {
        if (actionEventId && this.prisma?.actionEvent?.update) {
            await this.prisma.actionEvent.update({
                where: { id: actionEventId },
                data: {
                    status: "FAILED",
                    errorMessage: safeError,
                    durationMs: durationMs ?? null
                }
            }).catch(() => { });
        }
        await this.appendEvent(workspaceId, action.executionId, "ACTION_FAILED", { action, error: safeError, durationMs });
    }
    buildActionEventData(action, decision, status) {
        return {
            executionId: action.executionId,
            system: action.system,
            operation: action.operation,
            capability: action.capability,
            resource: action.resource,
            resourceType: action.resourceType,
            sensitivity: action.sensitivity || "PUBLIC",
            impact: action.impact || "LOW",
            status: status,
            payloadMetadata: action.argumentsMetadata,
            // Phase 4 additions
            idempotencyKey: action.idempotencyKey,
            provenanceLabels: action.provenance?.labels || [],
            provenanceSource: action.provenance?.source,
            destinationType: action.destination?.type,
            destinationIdentifier: action.destination?.identifier,
            decision: {
                create: {
                    decision: decision.decision,
                    riskScore: decision.riskScore,
                    deviationScore: decision.deviationScore,
                    reasons: decision.reasons,
                    matchedPolicies: decision.matchedPolicies || [],
                    constraints: decision.constraints || {},
                    approvalRequirements: decision.approvalRequirements || {},
                    evidenceMetadata: decision.evidenceMetadata || {}
                }
            }
        };
    }
}
exports.EventStore = EventStore;
