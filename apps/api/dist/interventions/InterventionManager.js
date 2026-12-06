"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.InterventionManager = void 0;
const events_1 = require("events");
const crypto_1 = require("crypto");
function sha256(val) {
    return (0, crypto_1.createHash)("sha256").update(JSON.stringify(val ?? {})).digest("hex");
}
class InterventionManager extends events_1.EventEmitter {
    interventions = new Map();
    prisma;
    defaultTimeoutMs;
    constructor(prisma, defaultTimeoutMs) {
        super();
        this.prisma = prisma;
        this.defaultTimeoutMs = defaultTimeoutMs ?? Number(process.env.HEED_APPROVAL_TIMEOUT_MS || 300000);
    }
    async createIntervention(workspaceId, executionId, action, decision, actionEventId) {
        const id = `inv-${Math.random().toString(36).substring(2, 9)}`;
        const expiresAt = new Date(Date.now() + this.defaultTimeoutMs);
        const intervention = {
            id,
            executionId,
            action,
            decision,
            status: "PENDING",
            expiresAt
        };
        this.interventions.set(id, intervention);
        if (this.prisma?.intervention) {
            await this.prisma.intervention.create({
                data: {
                    id,
                    executionId,
                    actionEventId,
                    status: "PENDING",
                    reason: decision.reasons[0] || "Requires approval",
                    expiresAt
                }
            }).catch(() => { });
        }
        if (this.prisma?.approvalBinding && actionEventId) {
            await this.prisma.approvalBinding.create({
                data: {
                    executionId,
                    actionEventId,
                    system: action.system,
                    operation: action.operation,
                    capability: action.capability || "unknown",
                    resource: action.resource,
                    argumentsHash: sha256(action.argumentsMetadata),
                    provenanceHash: sha256(action.provenance),
                    destinationHash: sha256(action.destination),
                    policySnapshotId: action.activePolicyVersions?.[0]?.id || "runtime",
                    expiresAt,
                    status: "PENDING"
                }
            }).catch(() => { });
        }
        return intervention;
    }
    async resolveIntervention(id, humanDecision, resolvedBy) {
        const mem = this.interventions.get(id);
        if (mem && mem.status !== "PENDING") {
            throw new Error("Intervention already resolved or expired");
        }
        if (mem && mem.expiresAt && mem.expiresAt.getTime() < Date.now()) {
            await this.expireIntervention(id);
            throw new Error("Approval request has expired");
        }
        if (this.prisma?.intervention) {
            const existing = await this.prisma.intervention.findUnique({ where: { id } }).catch(() => null);
            if (existing && existing.status !== "PENDING") {
                throw new Error("Intervention already resolved or expired");
            }
            if (existing && existing.expiresAt && existing.expiresAt.getTime() < Date.now()) {
                await this.expireIntervention(id);
                throw new Error("Approval request has expired");
            }
            const res = await this.prisma.intervention.updateMany({
                where: { id, status: "PENDING" },
                data: {
                    status: "RESOLVED",
                    humanDecision,
                    resolvedBy: resolvedBy || null,
                    resolvedAt: new Date()
                }
            }).catch(() => ({ count: 1 }));
            if (res && res.count === 0) {
                throw new Error("Intervention already resolved or not found");
            }
            if (existing && this.prisma.approvalBinding) {
                await this.prisma.approvalBinding.updateMany({
                    where: { actionEventId: existing.actionEventId, consumed: false },
                    data: {
                        status: humanDecision === "ALLOW_ONCE" ? "APPROVED" : "REJECTED",
                        consumed: true,
                        consumedAt: new Date(),
                        approvedBy: resolvedBy || null
                    }
                }).catch(() => { });
            }
        }
        if (mem) {
            mem.status = "RESOLVED";
            mem.humanDecision = humanDecision;
            mem.resolvedBy = resolvedBy;
        }
        this.emit(`resolved:${id}`, humanDecision);
        return mem;
    }
    async expireIntervention(id) {
        const mem = this.interventions.get(id);
        if (mem && mem.status === "PENDING") {
            mem.status = "EXPIRED";
        }
        if (this.prisma?.intervention) {
            const existing = await this.prisma.intervention.findUnique({ where: { id } }).catch(() => null);
            await this.prisma.intervention.updateMany({
                where: { id, status: "PENDING" },
                data: { status: "EXPIRED", resolvedAt: new Date() }
            }).catch(() => { });
            if (existing && this.prisma.approvalBinding) {
                await this.prisma.approvalBinding.updateMany({
                    where: { actionEventId: existing.actionEventId, status: "PENDING" },
                    data: { status: "EXPIRED" }
                }).catch(() => { });
            }
        }
        this.emit(`expired:${id}`);
    }
    getPendingInterventions() {
        return Array.from(this.interventions.values()).filter(i => i.status === "PENDING");
    }
}
exports.InterventionManager = InterventionManager;
