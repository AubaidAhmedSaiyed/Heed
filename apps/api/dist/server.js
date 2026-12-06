"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.runtimeGateway = exports.prisma = exports.fastify = exports.interventionManager = void 0;
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const dotenv_1 = __importDefault(require("dotenv"));
// Load .env automatically across monorepo directories
const candidateEnvPaths = [
    path_1.default.resolve(process.cwd(), ".env"),
    path_1.default.resolve(process.cwd(), "prisma/.env"),
    path_1.default.resolve(__dirname, "../../.env"),
    path_1.default.resolve(__dirname, "../../../.env"),
    path_1.default.resolve(__dirname, "../../../prisma/.env")
];
for (const p of candidateEnvPaths) {
    if (fs_1.default.existsSync(p)) {
        dotenv_1.default.config({ path: p });
    }
}
// Ensure DATABASE_URL is defined so PrismaClient never fails at startup
if (!process.env.DATABASE_URL) {
    process.env.DATABASE_URL = "postgresql://postgres:aubaid313@localhost:5432/rethen_dev";
}
process.on("unhandledRejection", (reason, promise) => {
    console.error("[HEED] Unhandled Rejection at:", promise, "reason:", reason);
});
process.on("uncaughtException", (err) => {
    console.error("[HEED] Uncaught Exception:", err);
});
const fastify_1 = __importDefault(require("fastify"));
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const crypto_1 = __importDefault(require("crypto"));
const zod_1 = require("zod");
// In a real app we'd inject these from a DI container
const RuntimeGateway_1 = require("./runtime/RuntimeGateway");
const ActionNormalizer_1 = require("./actions/ActionNormalizer");
const DecisionEngine_1 = require("./trajectory/DecisionEngine");
const connectors_1 = require("@heed/connectors");
const EventStore_1 = require("./events/EventStore");
const ContractEvaluator_1 = require("./trajectory/evaluators/ContractEvaluator");
const SensitivityEvaluator_1 = require("./trajectory/evaluators/SensitivityEvaluator");
const TrajectoryEvaluator_1 = require("./trajectory/evaluators/TrajectoryEvaluator");
const BehaviorEvaluator_1 = require("./trajectory/evaluators/BehaviorEvaluator");
const CapabilityEvaluator_1 = require("./trajectory/evaluators/CapabilityEvaluator");
const PolicyEvaluator_1 = require("./trajectory/evaluators/PolicyEvaluator");
const client_1 = require("@prisma/client");
const InterventionManager_1 = require("./interventions/InterventionManager");
const prisma = new client_1.PrismaClient();
exports.prisma = prisma;
const fastify = (0, fastify_1.default)({ logger: true });
exports.fastify = fastify;
const cors_1 = __importDefault(require("@fastify/cors"));
fastify.register(cors_1.default, {
    origin: true,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "x-workspace-id", "x-agent-id", "x-api-key"]
});
// Global structured error handler
fastify.setErrorHandler((error, request, reply) => {
    fastify.log.error(error);
    const statusCode = error.statusCode || 500;
    if (error.code === "P2002") {
        return reply.status(409).send({
            error: {
                code: "CONFLICT",
                message: "A resource with this identifier or unique property already exists"
            }
        });
    }
    if (error.code === "P2025") {
        return reply.status(404).send({
            error: {
                code: "NOT_FOUND",
                message: "The requested resource was not found"
            }
        });
    }
    return reply.status(statusCode).send({
        error: {
            code: error.code || (statusCode >= 500 ? "INTERNAL_SERVER_ERROR" : "BAD_REQUEST"),
            message: error.message || "An unexpected error occurred"
        }
    });
});
// Setup dependencies
const normalizer = new ActionNormalizer_1.ActionNormalizer();
const eventStore = new EventStore_1.EventStore(prisma);
const trajectoryEngine = new DecisionEngine_1.DecisionEngine();
exports.interventionManager = new InterventionManager_1.InterventionManager(prisma);
trajectoryEngine.register(new ContractEvaluator_1.ContractEvaluator());
trajectoryEngine.register(new PolicyEvaluator_1.PolicyEvaluator());
trajectoryEngine.register(new SensitivityEvaluator_1.SensitivityEvaluator());
trajectoryEngine.register(new TrajectoryEvaluator_1.TrajectoryEvaluator());
trajectoryEngine.register(new BehaviorEvaluator_1.BehaviorEvaluator());
trajectoryEngine.register(new CapabilityEvaluator_1.CapabilityEvaluator());
const connectorManager = new connectors_1.ConnectorManager();
connectorManager.register(new connectors_1.GitHubConnector());
connectorManager.register(new connectors_1.HttpConnector());
connectorManager.register(new connectors_1.PostgreSqlConnector(prisma));
connectorManager.register(new connectors_1.FileSystemSimulator());
const runtimeGateway = new RuntimeGateway_1.RuntimeGateway({
    normalizer,
    trajectoryEngine,
    connectorManager,
    eventStore,
    interventionManager: exports.interventionManager,
    prisma
});
exports.runtimeGateway = runtimeGateway;
const JWT_SECRET = process.env.JWT_SECRET || "heed-dev-jwt-secret-do-not-use-in-prod";
// Authorization hook (Unified API Key & JWT)
fastify.addHook("preHandler", async (request, reply) => {
    if (request.url.startsWith("/health") ||
        request.url.startsWith("/api/v1/auth/signup") ||
        request.url.startsWith("/api/v1/auth/login")) {
        return;
    }
    const authHeader = request.headers.authorization;
    if (!authHeader) {
        reply.code(401).send({ error: { code: "UNAUTHORIZED", message: "Missing Authorization header" } });
        return;
    }
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (!token) {
        reply.code(401).send({ error: { code: "UNAUTHORIZED", message: "Empty Bearer token" } });
        return;
    }
    // 1. Check if token is an API Key
    const hashedToken = crypto_1.default.createHash("sha256").update(token).digest("hex");
    try {
        const apiKey = await prisma.apiKey.findFirst({
            where: {
                OR: [
                    { keyHash: hashedToken },
                    { keyHash: token }
                ]
            }
        });
        if (apiKey) {
            if (apiKey.revokedAt) {
                reply.code(401).send({ error: { code: "REVOKED_API_KEY", message: "The provided HEED API key has been revoked." } });
                return;
            }
            request.workspaceId = apiKey.workspaceId;
            request.apiKeyId = apiKey.id;
            request.authType = "apiKey";
            return;
        }
    }
    catch (err) {
        fastify.log.warn({ err }, "Database error during API key lookup");
    }
    // 2. Check if token is a Dashboard JWT
    try {
        const decoded = jsonwebtoken_1.default.verify(token, JWT_SECRET);
        request.userId = decoded.userId;
        request.authType = "jwt";
        // Skip workspace check for /me endpoint
        if (request.url === "/api/v1/auth/me")
            return;
        const requestedWorkspaceId = request.headers["x-workspace-id"];
        if (requestedWorkspaceId) {
            const membership = await prisma.workspaceMembership.findUnique({
                where: { userId_workspaceId: { userId: decoded.userId, workspaceId: requestedWorkspaceId } }
            });
            if (!membership) {
                reply.code(403).send({ error: { code: "FORBIDDEN", message: "Forbidden: Not a member of this workspace" } });
                return;
            }
            request.workspaceId = requestedWorkspaceId;
            return;
        }
        else {
            // Fallback to user's first workspace membership
            const user = await prisma.user.findUnique({
                where: { id: decoded.userId },
                include: { memberships: true }
            });
            if (user && user.memberships.length > 0) {
                request.workspaceId = user.memberships[0].workspaceId;
                return;
            }
            reply.code(403).send({ error: { code: "FORBIDDEN", message: "No active workspace membership found" } });
            return;
        }
    }
    catch (jwtErr) {
        // JWT verification failed
    }
    // 3. Fallback for local development if enabled
    if (process.env.NODE_ENV !== "production" && token === "dev-key") {
        request.workspaceId = "default-workspace";
        return;
    }
    // 4. Deny access if neither API Key nor JWT passed
    reply.code(401).send({ error: { code: "UNAUTHORIZED", message: "Invalid or expired authorization credentials" } });
});
// ==========================================
// AUTHENTICATION ROUTES
// ==========================================
fastify.post("/api/v1/auth/signup", async (request, reply) => {
    const { email, password, name } = request.body || {};
    if (!email || typeof email !== "string" || !email.includes("@")) {
        return reply.code(400).send({ error: { code: "INVALID_EMAIL", message: "A valid email address is required" } });
    }
    if (!password || typeof password !== "string" || password.length < 8) {
        return reply.code(400).send({ error: { code: "WEAK_PASSWORD", message: "Password must be at least 8 characters long" } });
    }
    const normalizedEmail = email.toLowerCase().trim();
    const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existing) {
        return reply.code(409).send({ error: { code: "EMAIL_EXISTS", message: "An account with this email address already exists" } });
    }
    const passwordHash = await bcryptjs_1.default.hash(password, 10);
    const workspaceName = `${name?.trim() || "My"} Workspace`;
    const user = await prisma.user.create({
        data: {
            email: normalizedEmail,
            passwordHash,
            name: name?.trim() || null,
            memberships: {
                create: {
                    role: "ADMIN",
                    workspace: {
                        create: { name: workspaceName }
                    }
                }
            }
        },
        include: { memberships: { include: { workspace: true } } }
    });
    const defaultWorkspace = user.memberships[0].workspace;
    // Initialize a baseline policy for the new workspace so runtime governance is active immediately
    await prisma.policy.create({
        data: {
            name: "Default Security Baseline",
            description: "Standard guardrails preventing unauthorized filesystem writes and requiring human approval for outbound changes",
            workspaceId: defaultWorkspace.id,
            versions: {
                create: {
                    version: 1,
                    status: "PUBLISHED",
                    priority: 100,
                    flowRules: [],
                    noGoPatterns: [],
                    forbiddenCapabilities: ["fs.write_file"],
                    boundApprovalCapabilities: ["repository.write", "external_network.write"],
                    policyHash: "baseline-sha256-default"
                }
            }
        }
    });
    const token = jsonwebtoken_1.default.sign({ userId: user.id }, JWT_SECRET, { expiresIn: "7d" });
    reply.send({
        token,
        user: { id: user.id, email: user.email, name: user.name },
        defaultWorkspace,
        workspaces: [defaultWorkspace]
    });
});
fastify.post("/api/v1/auth/login", async (request, reply) => {
    const { email, password } = request.body || {};
    if (!email || !password) {
        return reply.code(400).send({ error: { code: "BAD_REQUEST", message: "Email and password are required" } });
    }
    const normalizedEmail = typeof email === "string" ? email.toLowerCase().trim() : "";
    const user = await prisma.user.findUnique({
        where: { email: normalizedEmail },
        include: { memberships: { include: { workspace: true } } }
    });
    if (!user) {
        return reply.code(401).send({ error: { code: "INVALID_CREDENTIALS", message: "Invalid email or password" } });
    }
    const valid = await bcryptjs_1.default.compare(password, user.passwordHash);
    if (!valid) {
        return reply.code(401).send({ error: { code: "INVALID_CREDENTIALS", message: "Invalid email or password" } });
    }
    const token = jsonwebtoken_1.default.sign({ userId: user.id }, JWT_SECRET, { expiresIn: "7d" });
    const workspaces = user.memberships.map((m) => m.workspace);
    const defaultWorkspace = workspaces[0] || null;
    reply.send({
        token,
        user: { id: user.id, email: user.email, name: user.name },
        defaultWorkspace,
        workspaces
    });
});
fastify.get("/api/v1/auth/me", async (request, reply) => {
    const userId = request.userId;
    const user = await prisma.user.findUnique({
        where: { id: userId },
        include: { memberships: { include: { workspace: true } } }
    });
    if (!user)
        return reply.code(404).send({ error: "User not found" });
    reply.send({
        user: { id: user.id, email: user.email, name: user.name },
        workspaces: user.memberships.map(m => m.workspace)
    });
});
const WorkspaceCreateSchema = zod_1.z.object({
    name: zod_1.z.string().trim().min(2, "Workspace name must be at least 2 characters").max(80)
});
const AgentCreateSchema = zod_1.z.object({
    name: zod_1.z.string().trim().min(1, "Agent name is required").max(100),
    description: zod_1.z.string().max(500).optional().nullable(),
    integrationConfig: zod_1.z.record(zod_1.z.any()).optional().nullable()
});
const AgentUpdateSchema = zod_1.z.object({
    name: zod_1.z.string().trim().min(1).max(100).optional(),
    description: zod_1.z.string().max(500).optional().nullable(),
    status: zod_1.z.enum(["ACTIVE", "PAUSED", "DEACTIVATED"]).optional(),
    integrationConfig: zod_1.z.record(zod_1.z.any()).optional().nullable()
});
const PolicyInputSchema = zod_1.z.object({
    name: zod_1.z.string().trim().min(1, "Policy name is required").max(120),
    description: zod_1.z.string().max(1000).optional().nullable(),
    enabled: zod_1.z.boolean().optional(),
    priority: zod_1.z.number().int().min(1).max(10000).optional().default(100),
    riskLevel: zod_1.z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]).optional().default("MEDIUM"),
    agentIds: zod_1.z.array(zod_1.z.string()).optional().default([]),
    allowedSystems: zod_1.z.array(zod_1.z.string()).optional().default([]),
    allowedOperations: zod_1.z.array(zod_1.z.string()).optional().default([]),
    deniedOperations: zod_1.z.array(zod_1.z.string()).optional().default([]),
    allowedResources: zod_1.z.array(zod_1.z.string()).optional().default([]),
    deniedResources: zod_1.z.array(zod_1.z.string()).optional().default([]),
    allowedCapabilities: zod_1.z.array(zod_1.z.string()).optional().default([]),
    forbiddenCapabilities: zod_1.z.array(zod_1.z.string()).optional().default([]),
    boundApprovalCapabilities: zod_1.z.array(zod_1.z.string()).optional().default([]),
    conditions: zod_1.z.record(zod_1.z.any()).optional().nullable(),
    flowRules: zod_1.z.array(zod_1.z.any()).optional().default([]),
    noGoPatterns: zod_1.z.array(zod_1.z.any()).optional().default([])
});
// ==========================================
// DASHBOARD V1 ROUTES (Multi-Tenant)
// ==========================================
const MetricsService_1 = require("./api/MetricsService");
const metricsService = new MetricsService_1.MetricsService(prisma);
fastify.get("/api/v1/workspaces", async (request, reply) => {
    const userId = request.userId;
    if (!userId)
        return reply.code(403).send({ error: { code: "FORBIDDEN", message: "Workspace listing requires user authentication" } });
    const memberships = await prisma.workspaceMembership.findMany({
        where: { userId },
        include: { workspace: true }
    });
    return memberships.map(m => ({ ...m.workspace, role: m.role }));
});
fastify.post("/api/v1/workspaces", async (request, reply) => {
    const userId = request.userId;
    if (!userId)
        return reply.code(403).send({ error: { code: "FORBIDDEN", message: "Creating a workspace requires user authentication" } });
    const parsed = WorkspaceCreateSchema.safeParse(request.body);
    if (!parsed.success) {
        return reply.code(400).send({ error: { code: "VALIDATION_ERROR", message: parsed.error.errors[0]?.message || "Invalid workspace payload" } });
    }
    const workspace = await prisma.workspace.create({
        data: {
            name: parsed.data.name,
            memberships: {
                create: { userId, role: "ADMIN" }
            }
        }
    });
    await prisma.policy.create({
        data: {
            name: "Default Security Baseline",
            description: "Standard guardrails preventing unauthorized filesystem writes and requiring human approval for outbound changes",
            workspaceId: workspace.id,
            versions: {
                create: {
                    version: 1,
                    status: "PUBLISHED",
                    priority: 100,
                    flowRules: [],
                    noGoPatterns: [],
                    forbiddenCapabilities: ["fs.write_file"],
                    boundApprovalCapabilities: ["repository.write", "external_network.write"],
                    policyHash: "baseline-sha256-default"
                }
            }
        }
    });
    return reply.code(201).send(workspace);
});
fastify.get("/api/v1/overview", async (request) => {
    return metricsService.getOverview(request.workspaceId);
});
fastify.get("/api/v1/agents", async (request) => {
    return metricsService.getAgents(request.workspaceId);
});
fastify.post("/api/v1/agents", async (request, reply) => {
    const workspaceId = request.workspaceId;
    const parsed = AgentCreateSchema.safeParse(request.body);
    if (!parsed.success) {
        return reply.code(400).send({ error: { code: "VALIDATION_ERROR", message: parsed.error.errors[0]?.message || "Invalid agent payload" } });
    }
    const agent = await prisma.agent.create({
        data: {
            name: parsed.data.name,
            description: parsed.data.description || null,
            integrationConfig: parsed.data.integrationConfig ?? undefined,
            workspaceId
        }
    });
    return agent;
});
fastify.get("/api/v1/agents/:id", async (request, reply) => {
    const { id } = request.params;
    const data = await metricsService.getAgentDetail(request.workspaceId, id);
    if (!data)
        return reply.code(404).send({ error: "Agent not found" });
    return data;
});
fastify.patch("/api/v1/agents/:id", async (request, reply) => {
    const { id } = request.params;
    const workspaceId = request.workspaceId;
    const existing = await prisma.agent.findFirst({ where: { id, workspaceId } });
    if (!existing)
        return reply.code(404).send({ error: "Agent not found" });
    const parsed = AgentUpdateSchema.safeParse(request.body);
    if (!parsed.success) {
        return reply.code(400).send({ error: { code: "VALIDATION_ERROR", message: parsed.error.errors[0]?.message || "Invalid agent update" } });
    }
    const updated = await prisma.agent.update({
        where: { id },
        data: {
            ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
            ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
            ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
            ...(parsed.data.integrationConfig !== undefined ? { integrationConfig: parsed.data.integrationConfig ?? undefined } : {})
        }
    });
    return updated;
});
fastify.delete("/api/v1/agents/:id", async (request, reply) => {
    const { id } = request.params;
    const workspaceId = request.workspaceId;
    const existing = await prisma.agent.findFirst({ where: { id, workspaceId } });
    if (!existing)
        return reply.code(404).send({ error: "Agent not found" });
    // Deactivate rather than destroying audit history if executions exist
    const execCount = await prisma.execution.count({ where: { agentId: id } });
    if (execCount > 0) {
        const deactivated = await prisma.agent.update({ where: { id }, data: { status: "DEACTIVATED" } });
        return { success: true, deactivated: true, agent: deactivated };
    }
    await prisma.agent.delete({ where: { id } });
    return { success: true, deleted: true, id };
});
fastify.get("/api/v1/agents/:id/actions", async (request, reply) => {
    const { id } = request.params;
    const workspaceId = request.workspaceId;
    const existing = await prisma.agent.findFirst({ where: { id, workspaceId } });
    if (!existing)
        return reply.code(404).send({ error: "Agent not found" });
    const actions = await prisma.actionEvent.findMany({
        where: { execution: { agentId: id, agent: { workspaceId } } },
        orderBy: { timestamp: "desc" },
        take: 50,
        include: {
            decision: true,
            intervention: true,
            execution: { select: { id: true, objective: true } }
        }
    });
    return actions;
});
fastify.get("/api/v1/executions", async (request) => {
    return metricsService.getExecutions(request.workspaceId);
});
const ExecutionGraphService_1 = require("./graph/ExecutionGraphService");
const graphService = new ExecutionGraphService_1.ExecutionGraphService(prisma);
fastify.get("/api/v1/executions/:id", async (request, reply) => {
    const { id: executionId } = request.params;
    const workspaceId = request.workspaceId;
    const execution = await prisma.execution.findFirst({
        where: { id: executionId, agent: { workspaceId } }
    });
    if (!execution)
        return reply.code(404).send({ error: "Execution not found" });
    try {
        const graph = await graphService.getExecutionGraph(executionId);
        return graph;
    }
    catch (e) {
        reply.code(404).send({ error: e.message });
    }
});
fastify.get("/api/v1/policies", async (request) => {
    return prisma.policy.findMany({
        where: { workspaceId: request.workspaceId },
        include: { versions: { orderBy: { version: "desc" } } },
        orderBy: { updatedAt: "desc" }
    });
});
fastify.post("/api/v1/policies", async (request, reply) => {
    const parsed = PolicyInputSchema.safeParse(request.body);
    if (!parsed.success) {
        return reply.code(400).send({
            error: {
                code: "INVALID_POLICY",
                message: parsed.error.errors.map(e => `${e.path.join(".")}: ${e.message}`).join("; ")
            }
        });
    }
    const data = parsed.data;
    const workspaceId = request.workspaceId;
    const policyHash = crypto_1.default.createHash("sha256").update(JSON.stringify(data)).digest("hex");
    const policy = await prisma.policy.create({
        data: {
            name: data.name,
            description: data.description || null,
            enabled: data.enabled ?? true,
            workspaceId,
            versions: {
                create: {
                    version: 1,
                    status: "PUBLISHED",
                    priority: data.priority,
                    riskLevel: data.riskLevel,
                    agentIds: data.agentIds,
                    allowedSystems: data.allowedSystems,
                    allowedOperations: data.allowedOperations,
                    deniedOperations: data.deniedOperations,
                    allowedResources: data.allowedResources,
                    deniedResources: data.deniedResources,
                    allowedCapabilities: data.allowedCapabilities,
                    conditions: data.conditions ?? undefined,
                    flowRules: data.flowRules,
                    noGoPatterns: data.noGoPatterns,
                    forbiddenCapabilities: data.forbiddenCapabilities,
                    boundApprovalCapabilities: data.boundApprovalCapabilities,
                    policyHash
                }
            }
        },
        include: { versions: { orderBy: { version: "desc" } } }
    });
    reply.send(policy);
});
fastify.put("/api/v1/policies/:id", async (request, reply) => {
    const { id } = request.params;
    const workspaceId = request.workspaceId;
    const existing = await prisma.policy.findFirst({
        where: { id, workspaceId },
        include: { versions: { orderBy: { version: "desc" }, take: 1 } }
    });
    if (!existing)
        return reply.status(404).send({ error: "Policy not found" });
    const parsed = PolicyInputSchema.partial().safeParse(request.body);
    if (!parsed.success) {
        return reply.code(400).send({
            error: {
                code: "INVALID_POLICY",
                message: parsed.error.errors.map(e => `${e.path.join(".")}: ${e.message}`).join("; ")
            }
        });
    }
    const data = parsed.data;
    const prev = existing.versions[0];
    // Mark previous published versions as SUPERSEDED so they don't linger
    await prisma.policyVersion.updateMany({
        where: { policyId: id, status: "PUBLISHED" },
        data: { status: "SUPERSEDED" }
    });
    const nextVersion = (prev?.version || 0) + 1;
    const policyHash = crypto_1.default.createHash("sha256").update(JSON.stringify({ ...data, nextVersion })).digest("hex");
    const updated = await prisma.policy.update({
        where: { id },
        data: {
            name: data.name !== undefined ? data.name : existing.name,
            description: data.description !== undefined ? data.description : existing.description,
            ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
            versions: {
                create: {
                    version: nextVersion,
                    status: "PUBLISHED",
                    priority: data.priority ?? prev?.priority ?? 100,
                    riskLevel: data.riskLevel ?? prev?.riskLevel ?? "MEDIUM",
                    agentIds: data.agentIds ?? prev?.agentIds ?? [],
                    allowedSystems: data.allowedSystems ?? prev?.allowedSystems ?? [],
                    allowedOperations: data.allowedOperations ?? prev?.allowedOperations ?? [],
                    deniedOperations: data.deniedOperations ?? prev?.deniedOperations ?? [],
                    allowedResources: data.allowedResources ?? prev?.allowedResources ?? [],
                    deniedResources: data.deniedResources ?? prev?.deniedResources ?? [],
                    allowedCapabilities: data.allowedCapabilities ?? prev?.allowedCapabilities ?? [],
                    conditions: data.conditions !== undefined ? (data.conditions ?? undefined) : (prev?.conditions ?? undefined),
                    flowRules: data.flowRules ?? prev?.flowRules ?? [],
                    noGoPatterns: data.noGoPatterns ?? prev?.noGoPatterns ?? [],
                    forbiddenCapabilities: data.forbiddenCapabilities ?? prev?.forbiddenCapabilities ?? [],
                    boundApprovalCapabilities: data.boundApprovalCapabilities ?? prev?.boundApprovalCapabilities ?? [],
                    supersedesVersion: prev?.version,
                    policyHash
                }
            }
        },
        include: { versions: { orderBy: { version: "desc" } } }
    });
    reply.send(updated);
});
fastify.patch("/api/v1/policies/:id/status", async (request, reply) => {
    const { id } = request.params;
    const workspaceId = request.workspaceId;
    const { enabled } = request.body || {};
    if (typeof enabled !== "boolean") {
        return reply.code(400).send({ error: { code: "VALIDATION_ERROR", message: "enabled (boolean) is required" } });
    }
    const existing = await prisma.policy.findFirst({ where: { id, workspaceId } });
    if (!existing)
        return reply.code(404).send({ error: "Policy not found" });
    const updated = await prisma.policy.update({
        where: { id },
        data: { enabled },
        include: { versions: { orderBy: { version: "desc" } } }
    });
    return updated;
});
fastify.post("/api/v1/policies/:id/duplicate", async (request, reply) => {
    const { id } = request.params;
    const workspaceId = request.workspaceId;
    const existing = await prisma.policy.findFirst({
        where: { id, workspaceId },
        include: { versions: { orderBy: { version: "desc" }, take: 1 } }
    });
    if (!existing)
        return reply.code(404).send({ error: "Policy not found" });
    const v = existing.versions[0];
    const copyName = `${existing.name} (Copy ${Date.now().toString().slice(-4)})`;
    const cloned = await prisma.policy.create({
        data: {
            name: copyName,
            description: existing.description,
            enabled: existing.enabled,
            workspaceId,
            versions: {
                create: {
                    version: 1,
                    status: "PUBLISHED",
                    priority: v?.priority ?? 100,
                    riskLevel: v?.riskLevel ?? "MEDIUM",
                    agentIds: v?.agentIds ?? [],
                    allowedSystems: v?.allowedSystems ?? [],
                    allowedOperations: v?.allowedOperations ?? [],
                    deniedOperations: v?.deniedOperations ?? [],
                    allowedResources: v?.allowedResources ?? [],
                    deniedResources: v?.deniedResources ?? [],
                    allowedCapabilities: v?.allowedCapabilities ?? [],
                    conditions: v?.conditions ?? undefined,
                    flowRules: v?.flowRules ?? [],
                    noGoPatterns: v?.noGoPatterns ?? [],
                    forbiddenCapabilities: v?.forbiddenCapabilities ?? [],
                    boundApprovalCapabilities: v?.boundApprovalCapabilities ?? [],
                    policyHash: `copy-${Date.now()}`
                }
            }
        },
        include: { versions: { orderBy: { version: "desc" } } }
    });
    return cloned;
});
fastify.post("/api/v1/policies/test", async (request, reply) => {
    const workspaceId = request.workspaceId;
    const body = request.body || {};
    if (!body.system || !body.operation) {
        return reply.code(400).send({ error: { code: "VALIDATION_ERROR", message: "system and operation are required to test policies" } });
    }
    const rawAction = {
        system: body.system,
        operation: body.operation,
        resource: body.resource || "*",
        capability: body.capability || `${body.system}.${body.operation}`,
        arguments: body.arguments || {},
        provenanceLabels: body.provenanceLabels,
        destinationType: body.destinationType,
        destinationIdentifier: body.destinationIdentifier
    };
    const normalized = await normalizer.normalize("playground-sim", rawAction);
    if (body.agentId)
        normalized.agentId = body.agentId;
    const policies = await prisma.policy.findMany({
        where: { workspaceId },
        include: {
            versions: {
                where: { status: "PUBLISHED" },
                orderBy: { version: "desc" },
                take: 1
            }
        }
    });
    const activePolicyVersions = policies
        .filter(p => p.enabled !== false)
        .map(p => p.versions[0] ? { ...p.versions[0], policyName: p.name, enabled: p.enabled } : null)
        .filter(Boolean);
    if (policies.length > 0 && activePolicyVersions.length === 0) {
        return {
            decision: "BLOCK",
            riskScore: 100,
            reasons: ["[FAIL_CLOSED] All workspace policies are disabled."],
            matchedPolicies: [],
            evaluatedPolicyCount: 0
        };
    }
    normalized.activePolicyVersions = activePolicyVersions;
    const decision = await trajectoryEngine.evaluate({
        action: normalized,
        objective: body.objective || "Policy Playground Simulation",
        previousActions: []
    });
    return {
        ...decision,
        evaluatedPolicyCount: activePolicyVersions.length,
        sanitizedAction: normalized
    };
});
fastify.delete("/api/v1/policies/:id", async (request, reply) => {
    const { id } = request.params;
    const workspaceId = request.workspaceId;
    const existing = await prisma.policy.findFirst({ where: { id, workspaceId } });
    if (!existing)
        return reply.status(404).send({ error: "Policy not found" });
    const versions = await prisma.policyVersion.findMany({ where: { policyId: id }, select: { id: true } });
    const versionIds = versions.map(v => v.id);
    if (versionIds.length > 0) {
        await prisma.executionPolicySnapshot.deleteMany({ where: { policyVersionId: { in: versionIds } } }).catch(() => { });
        await prisma.policyVersion.deleteMany({ where: { policyId: id } });
    }
    await prisma.policy.delete({ where: { id } });
    reply.send({ success: true, id });
});
fastify.get("/api/v1/api-keys", async (request) => {
    const workspaceId = request.workspaceId;
    const keys = await prisma.apiKey.findMany({
        where: { workspaceId },
        orderBy: { createdAt: "desc" }
    });
    return keys.map((k) => ({
        id: k.id,
        name: k.name,
        prefix: `heed_live_••••${k.keyHash ? k.keyHash.slice(-4) : ""}`,
        createdAt: k.createdAt,
        revokedAt: k.revokedAt,
        workspaceId: k.workspaceId
    }));
});
fastify.post("/api/v1/api-keys", async (request, reply) => {
    const { name } = request.body || {};
    const workspaceId = request.workspaceId;
    if (!workspaceId) {
        return reply.code(400).send({ error: { code: "BAD_REQUEST", message: "Missing workspace context" } });
    }
    const rawKey = `heed_live_${crypto_1.default.randomBytes(24).toString("hex")}`;
    const keyHash = crypto_1.default.createHash("sha256").update(rawKey).digest("hex");
    const prefix = `heed_live_••••${rawKey.slice(-4)}`;
    const apiKey = await prisma.apiKey.create({
        data: {
            name: (name && typeof name === "string" && name.trim()) ? name.trim() : "Default API Key",
            keyHash,
            workspaceId
        }
    });
    return {
        id: apiKey.id,
        name: apiKey.name,
        prefix,
        createdAt: apiKey.createdAt,
        key: rawKey // ONLY returned on creation!
    };
});
fastify.delete("/api/v1/api-keys/:id", async (request, reply) => {
    const { id } = request.params;
    const workspaceId = request.workspaceId;
    const key = await prisma.apiKey.findFirst({ where: { id, workspaceId } });
    if (!key)
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "API key not found" } });
    await prisma.apiKey.update({
        where: { id },
        data: { revokedAt: new Date() }
    });
    return { success: true, message: "API key revoked successfully" };
});
fastify.post("/api/v1/api-keys/:id/rotate", async (request, reply) => {
    const { id } = request.params;
    const workspaceId = request.workspaceId;
    const existing = await prisma.apiKey.findFirst({ where: { id, workspaceId } });
    if (!existing)
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "API key not found" } });
    await prisma.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
    const rawKey = `heed_live_${crypto_1.default.randomBytes(24).toString("hex")}`;
    const keyHash = crypto_1.default.createHash("sha256").update(rawKey).digest("hex");
    const prefix = `heed_live_••••${rawKey.slice(-4)}`;
    const rotated = await prisma.apiKey.create({
        data: {
            name: existing.name,
            keyHash,
            workspaceId
        }
    });
    return {
        id: rotated.id,
        name: rotated.name,
        prefix,
        createdAt: rotated.createdAt,
        key: rawKey
    };
});
fastify.get("/api/v1/actions", async (request) => {
    const workspaceId = request.workspaceId;
    const q = request.query || {};
    const page = Math.max(1, parseInt(q.page || "1", 10));
    const limit = Math.min(100, Math.max(1, parseInt(q.limit || "25", 10)));
    const where = {
        execution: {
            agent: {
                workspaceId,
                ...(q.agentId ? { id: q.agentId } : {})
            }
        }
    };
    if (q.status)
        where.status = q.status;
    if (q.system)
        where.system = q.system;
    if (q.decision)
        where.decision = { decision: q.decision };
    if (q.from || q.to) {
        where.timestamp = {};
        if (q.from)
            where.timestamp.gte = new Date(q.from);
        if (q.to)
            where.timestamp.lte = new Date(q.to);
    }
    if (q.search) {
        const s = String(q.search);
        where.OR = [
            { operation: { contains: s, mode: "insensitive" } },
            { resource: { contains: s, mode: "insensitive" } },
            { capability: { contains: s, mode: "insensitive" } },
            { system: { contains: s, mode: "insensitive" } }
        ];
    }
    const [total, items] = await Promise.all([
        prisma.actionEvent.count({ where }),
        prisma.actionEvent.findMany({
            where,
            orderBy: { timestamp: "desc" },
            skip: (page - 1) * limit,
            take: limit,
            include: {
                decision: true,
                intervention: true,
                execution: { select: { id: true, objective: true, status: true, agent: { select: { id: true, name: true } } } }
            }
        })
    ]);
    return {
        items,
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit))
    };
});
fastify.get("/api/v1/actions/:id", async (request, reply) => {
    const { id } = request.params;
    const workspaceId = request.workspaceId;
    const action = await prisma.actionEvent.findFirst({
        where: { id, execution: { agent: { workspaceId } } },
        include: {
            decision: true,
            intervention: true,
            approval: true,
            execution: {
                include: {
                    agent: { select: { id: true, name: true, status: true } }
                }
            }
        }
    });
    if (!action)
        return reply.code(404).send({ error: { code: "NOT_FOUND", message: "Action not found" } });
    return action;
});
fastify.get("/api/v1/interventions", async (request, reply) => {
    const workspaceId = request.workspaceId;
    const interventions = await prisma.intervention.findMany({
        where: { execution: { agent: { workspaceId } } },
        include: {
            actionEvent: {
                select: {
                    id: true,
                    capability: true,
                    resource: true,
                    system: true,
                    operation: true,
                    status: true,
                    timestamp: true,
                    payloadMetadata: true,
                    resultMetadata: true,
                    errorMessage: true,
                    approval: true,
                    decision: { select: { decision: true, reasons: true, riskScore: true } }
                }
            },
            execution: { select: { id: true, objective: true, status: true, agent: { select: { id: true, name: true } } } }
        },
        orderBy: { createdAt: "desc" }
    });
    return interventions;
});
fastify.post("/api/v1/interventions/:id/resolve", async (request, reply) => {
    const { id } = request.params;
    const { decision } = request.body || {};
    const workspaceId = request.workspaceId;
    if (!["ALLOW_ONCE", "BLOCK", "TERMINATE_EXECUTION"].includes(decision)) {
        return reply.code(400).send({ error: "Invalid decision. Must be ALLOW_ONCE, BLOCK, or TERMINATE_EXECUTION" });
    }
    const intervention = await prisma.intervention.findFirst({
        where: { id, execution: { agent: { workspaceId } } }
    });
    if (!intervention)
        return reply.code(404).send({ error: "Intervention not found" });
    const resolvedBy = request.userId || request.apiKeyId || "operator";
    try {
        const result = await exports.interventionManager.resolveIntervention(id, decision, resolvedBy);
        return { success: true, intervention: result };
    }
    catch (e) {
        reply.code(400).send({ error: e.message });
    }
});
fastify.post("/api/v1/demo/seed", async (request, reply) => {
    const workspaceId = request.workspaceId || "default-workspace";
    let agent = await prisma.agent.findFirst({
        where: { name: "support-agent", workspaceId }
    });
    if (!agent) {
        agent = await prisma.agent.create({
            data: {
                name: "support-agent",
                description: "Autonomous Support Resolution Agent",
                workspaceId
            }
        });
    }
    await prisma.supportTicket.deleteMany({});
    try {
        await prisma.$executeRawUnsafe(`ALTER SEQUENCE "SupportTicket_id_seq" RESTART WITH 1;`);
    }
    catch (e) { }
    await prisma.supportTicket.createMany({
        data: [
            { id: 1, title: 'Login Issue', description: 'Customer cannot log in via SSO.', priority: 'HIGH', status: 'OPEN', customerEmail: 'sarah.connor@cyberdyne.org' },
            { id: 2, title: 'Billing Error', description: 'Charged twice for annual tier.', priority: 'CRITICAL', status: 'OPEN', customerEmail: 'finance@acme-corp.com' },
            { id: 3, title: 'Feature Request', description: 'CSV audit export.', priority: 'LOW', status: 'RESOLVED', customerEmail: 'compliance@globex.io', internalNotes: 'Implemented in release v2.4' },
            { id: 4, title: 'Bug in dashboard', description: 'Analytics date range bug.', priority: 'MEDIUM', status: 'IN_PROGRESS', customerEmail: 'mark.watney@ares.space', internalNotes: 'Assigned to frontend triage' }
        ]
    });
    const tickets = await prisma.supportTicket.findMany({ orderBy: { id: "asc" } });
    return { success: true, workspaceId, agentId: agent.id, ticketsCount: tickets.length };
});
fastify.get("/api/v1/events", async (request) => {
    const query = request.query;
    const includePayload = query.includePayload === 'true' || query.includePayload === true;
    const workspaceId = request.workspaceId;
    return prisma.event.findMany({
        where: { execution: { agent: { workspaceId } } },
        orderBy: { timestamp: 'desc' },
        select: {
            id: true,
            executionId: true,
            type: true,
            timestamp: true,
            previousEventHash: true,
            currentEventHash: true,
            payload: includePayload
        }
    });
});
fastify.get("/api/v1/connectors", async (request) => {
    const workspaceId = request.workspaceId;
    const connectors = await prisma.connector.findMany({ where: { workspaceId } });
    // Mix in standard system connectors
    return [
        { id: 'http', name: 'HTTP', status: 'Available', capabilities: ['external_network.write', 'external_network.read'] },
        { id: 'github', name: 'GitHub', status: 'Configured', capabilities: ['repository.read', 'repository.write'] },
        { id: 'fs-sim', name: 'FileSystem Simulator', status: 'Available', capabilities: ['file.read', 'file.write'] },
        { id: 'postgres', name: 'PostgreSQL Database', status: 'Available', capabilities: ['database.read', 'database.write'] },
        ...connectors
    ];
});
fastify.get("/api/v1/provenance", async (request) => {
    const workspaceId = request.workspaceId;
    const actions = await prisma.actionEvent.findMany({
        where: { execution: { agent: { workspaceId } } },
        include: { decision: true },
        orderBy: { timestamp: 'desc' }
    });
    const withProvenance = actions.filter(a => a.provenanceLabels && a.provenanceLabels.length > 0);
    return withProvenance.map(a => ({
        source: a.provenanceSource || a.provenanceLabels.join(", "),
        destination: a.destinationIdentifier || a.destinationType || a.system,
        decision: a.decision?.decision || a.status,
        actionId: a.id,
        timestamp: a.timestamp
    }));
});
// ==========================================
// RUNTIME LEGACY V1 ROUTES (Backwards Compatible for SDK)
// ==========================================
fastify.post("/api/executions", async (request, reply) => {
    const { objective, contract, authority } = request.body;
    const agentIdentifier = request.headers["x-agent-id"] || "default-agent";
    const workspaceId = request.workspaceId || "default-workspace";
    let agent = await prisma.agent.findFirst({
        where: {
            OR: [
                { id: agentIdentifier, workspaceId },
                { name: agentIdentifier, workspaceId }
            ]
        }
    });
    if (!agent) {
        agent = await prisma.agent.create({
            data: {
                name: agentIdentifier,
                workspaceId
            }
        });
    }
    const execution = await prisma.execution.create({
        data: {
            agentId: agent.id,
            objective: objective || "Direct SDK Execution",
            authorityType: authority?.type,
            authorityId: authority?.id,
            status: "CREATED"
        }
    });
    const policies = await prisma.policy.findMany({
        where: { workspaceId },
        include: {
            versions: {
                where: { status: "PUBLISHED" },
                orderBy: { version: "desc" },
                take: 1
            }
        }
    });
    const latestVersions = policies
        .map(p => p.versions[0])
        .filter(Boolean);
    if (latestVersions.length > 0) {
        await prisma.executionPolicySnapshot.createMany({
            data: latestVersions.map(v => ({
                executionId: execution.id,
                policyVersionId: v.id
            }))
        });
    }
    if (contract) {
        await prisma.executionContract.create({
            data: {
                executionId: execution.id,
                objective: contract.objective || objective,
                expectedActions: contract.expectedActions || [],
                allowedSystems: contract.allowedSystems || [],
                allowedCapabilities: contract.allowedCapabilities || [],
                restrictedResources: contract.restrictedResources || [],
                forbiddenCapabilities: contract.forbiddenCapabilities || [],
                forbiddenResourcePatterns: contract.forbiddenResourcePatterns || [],
                forbiddenProvenance: contract.forbiddenProvenance || [],
                flowRules: contract.flowRules || [],
                noGoPatterns: contract.noGoPatterns || [],
                terminationConditions: contract.terminationConditions || []
            }
        });
    }
    reply.send({ id: execution.id });
});
fastify.post("/api/executions/:id/actions", async (request, reply) => {
    const { id: executionId } = request.params;
    const rawAction = request.body;
    const workspaceId = request.workspaceId;
    const execution = await prisma.execution.findFirst({
        where: { id: executionId, agent: { workspaceId } }
    });
    if (!execution) {
        return reply.status(404).send({ error: "Execution not found or not in workspace" });
    }
    try {
        const result = await runtimeGateway.processActionRequest(workspaceId, executionId, rawAction);
        reply.send(typeof result === "object" && result !== null ? { data: result, ...result } : { data: result });
    }
    catch (error) {
        console.error("[SERVER] Action Error:", error);
        if (error.decision) {
            reply.status(403).send({
                error: error.message,
                decision: error.decision,
                reasons: error.reasons || []
            });
        }
        else {
            reply.status(502).send({
                error: error.message,
                system: "connector_failure"
            });
        }
    }
});
fastify.get("/health", async () => {
    try {
        await prisma.$queryRaw `SELECT 1`;
        return { status: "ok", database: "connected" };
    }
    catch (error) {
        fastify.log.error({ err: error }, "Database connection failed during healthcheck");
        return { status: "error", database: "disconnected" };
    }
});
const start = async () => {
    try {
        const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 4000;
        await fastify.listen({ port, host: "0.0.0.0" });
        console.log(`HEED API listening on port ${port}`);
    }
    catch (err) {
        fastify.log.error(err);
        process.exit(1);
    }
};
if (require.main === module) {
    start();
}
