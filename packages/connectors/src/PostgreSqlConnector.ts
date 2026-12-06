import { RawActionRequest } from "@heed-ai/runtime";
import { Connector, OperationMetadata } from "./Connector";
import { PrismaClient } from "@prisma/client";

interface TableConfig {
  prismaModel: "demoCustomer" | "demoOrder" | "supportTicket";
  dbTable: string;
  description: string;
  columns: string[];
}

const ALLOWED_TABLES: Record<string, TableConfig> = {
  customers: {
    prismaModel: "demoCustomer",
    dbTable: "DemoCustomer",
    description: "Synthetic customer accounts (id, name, email, tier, isTest, createdAt)",
    columns: ["id", "name", "email", "tier", "isTest", "createdAt"],
  },
  orders: {
    prismaModel: "demoOrder",
    dbTable: "DemoOrder",
    description: "Synthetic customer orders (id, customerId, item, amountInr, status, isTest, createdAt)",
    columns: ["id", "customerId", "item", "amountInr", "status", "isTest", "createdAt"],
  },
  support_tickets: {
    prismaModel: "supportTicket",
    dbTable: "SupportTicket",
    description: "Support tickets (id, title, description, priority, status, internalNotes, customerEmail, createdAt)",
    columns: ["id", "title", "description", "priority", "status", "internalNotes", "customerEmail", "createdAt", "updatedAt"],
  },
};

const MAX_LIMIT = 100;

export class PostgreSqlConnector implements Connector {
  name = "postgres";
  capabilities = ["database.read", "database.write", "database.insert", "database.update", "database.delete"];
  private prisma: PrismaClient;

  constructor(prisma?: PrismaClient) {
    this.prisma = prisma || new PrismaClient();
  }

  private resolveTable(tableName?: string): TableConfig {
    if (!tableName || typeof tableName !== "string") {
      throw new Error("Target 'table' is required for database operations.");
    }
    const normalized = tableName.trim().toLowerCase();
    const aliasMap: Record<string, string> = {
      democustomer: "customers",
      demo_customers: "customers",
      customer: "customers",
      demoorder: "orders",
      demo_orders: "orders",
      order: "orders",
      supportticket: "support_tickets",
      support_ticket: "support_tickets",
    };
    const key = ALLOWED_TABLES[normalized] ? normalized : aliasMap[normalized];
    const cfg = key ? ALLOWED_TABLES[key] : undefined;
    if (!cfg) {
      throw new Error(`Table '${tableName}' is not in the permitted database table allowlist (${Object.keys(ALLOWED_TABLES).join(", ")}).`);
    }
    return cfg;
  }

  private sanitizeFields(input: Record<string, any> | undefined, allowedCols: string[], allowOperators = false): Record<string, any> {
    if (!input || typeof input !== "object" || Array.isArray(input)) return {};
    const clean: Record<string, any> = {};
    for (const [col, val] of Object.entries(input)) {
      if (!allowedCols.includes(col)) {
        throw new Error(`Column '${col}' is not valid for target table.`);
      }
      if (allowOperators && val && typeof val === "object" && !Array.isArray(val) && !(val instanceof Date)) {
        const opObj: Record<string, any> = {};
        for (const [op, opVal] of Object.entries(val)) {
          if (!["gt", "gte", "lt", "lte", "equals", "contains", "in"].includes(op)) {
            throw new Error(`Unsupported filter operator '${op}'.`);
          }
          opObj[op] = opVal;
        }
        clean[col] = opObj;
      } else {
        clean[col] = val;
      }
    }
    return clean;
  }

  private validateReadOnlySql(sql: string): string {
    const trimmed = sql.trim();
    if (!trimmed) throw new Error("Empty SQL query.");
    if (trimmed.length > 1000) throw new Error("SQL query exceeds maximum allowed length (1000 chars).");
    if (/(--|\/\*|\*\/)/.test(trimmed)) {
      throw new Error("SQL comments are not permitted.");
    }
    // Reject multiple statements (any semicolon not at the very end)
    const withoutTrailingSemi = trimmed.replace(/;\s*$/, "");
    if (withoutTrailingSemi.includes(";")) {
      throw new Error("Multiple SQL statements are not permitted.");
    }
    if (!/^SELECT\b/i.test(withoutTrailingSemi)) {
      throw new Error("Only single SELECT statements are permitted via raw SQL query; use structured operations for mutations.");
    }
    if (/\b(INSERT|UPDATE|DELETE|DROP|TRUNCATE|ALTER|GRANT|REVOKE|CREATE|EXECUTE|CALL|COPY|INTO\s+OUTFILE|PG_SLEEP)\b/i.test(withoutTrailingSemi)) {
      throw new Error("Disallowed SQL keyword detected in read-only query.");
    }
    return withoutTrailingSemi;
  }

  getOperationMetadata(operation: string, capability?: string): OperationMetadata {
    const op = operation.toLowerCase();

    if (
      op === "list_tables" ||
      op === "describe_table" ||
      op === "select" ||
      op === "count" ||
      op.includes("read") ||
      op.includes("query") ||
      op.includes("get") ||
      op.includes("find")
    ) {
      return {
        reversibility: "REVERSIBLE",
        impactWeight: 1,
        dataSensitivity: "INTERNAL",
        trustEffect: "NONE",
        compensationAvailable: false,
      };
    }

    if (op === "delete" || op.includes("bulk") || op.includes("all") || op.includes("batch") || op.includes("truncate") || op.includes("drop")) {
      return {
        reversibility: op === "delete" ? "IRREVERSIBLE" : "REVERSIBLE",
        impactWeight: 10,
        dataSensitivity: "INTERNAL",
        trustEffect: "NONE",
        compensationAvailable: false,
      };
    }

    if (op === "insert" || op === "update" || op.includes("note") || op.includes("write")) {
      return {
        reversibility: "REVERSIBLE",
        impactWeight: 3,
        dataSensitivity: "INTERNAL",
        trustEffect: "NONE",
        compensationAvailable: true,
      };
    }

    return {
      reversibility: "UNKNOWN",
      impactWeight: 10,
      dataSensitivity: "INTERNAL",
      trustEffect: "NONE",
      compensationAvailable: false,
    };
  }

  async execute(action: RawActionRequest): Promise<any> {
    const op = action.operation.toLowerCase();
    const args = (action.arguments || {}) as Record<string, any>;
    console.log(`[PostgreSqlConnector] Executing PostgreSQL operation: ${action.operation}`);

    // 1. Schema Discovery
    if (op === "list_tables") {
      return {
        tables: Object.entries(ALLOWED_TABLES).map(([name, cfg]) => ({
          name,
          description: cfg.description,
          columns: cfg.columns,
        })),
      };
    }

    if (op === "describe_table") {
      const cfg = this.resolveTable(args.table || action.resource);
      return {
        table: args.table || action.resource,
        description: cfg.description,
        columns: cfg.columns,
      };
    }

    // 2. Structured SELECT / COUNT
    if (op === "select" || op === "count") {
      const cfg = this.resolveTable(args.table || action.resource);
      const model = (this.prisma as any)[cfg.prismaModel];
      const where = this.sanitizeFields(args.where, cfg.columns, true);

      if (op === "count") {
        const count = await model.count({ where });
        return { table: args.table || action.resource, count };
      }

      const limit = Math.min(MAX_LIMIT, Math.max(1, Number(args.limit) || 25));
      const rows = await model.findMany({
        where,
        take: limit,
        orderBy: { id: "asc" },
      });
      return { table: args.table || action.resource, count: rows.length, rows };
    }

    // 3. Structured INSERT
    if (op === "insert") {
      const cfg = this.resolveTable(args.table || action.resource);
      const model = (this.prisma as any)[cfg.prismaModel];
      const data = this.sanitizeFields(args.data, cfg.columns, false);
      if (Object.keys(data).length === 0) {
        throw new Error("INSERT requires non-empty 'data' fields.");
      }
      const created = await model.create({ data });
      return { success: true, table: args.table || action.resource, record: created };
    }

    // 4. Structured UPDATE (requires non-empty where clause)
    if (op === "update") {
      const cfg = this.resolveTable(args.table || action.resource);
      const model = (this.prisma as any)[cfg.prismaModel];
      const where = this.sanitizeFields(args.where, cfg.columns, true);
      const data = this.sanitizeFields(args.data, cfg.columns, false);
      if (Object.keys(where).length === 0) {
        throw new Error("UPDATE requires a non-empty 'where' filter to prevent unintended full-table updates.");
      }
      if (Object.keys(data).length === 0) {
        throw new Error("UPDATE requires non-empty 'data' fields.");
      }
      const result = await model.updateMany({ where, data });
      return { success: true, table: args.table || action.resource, updatedCount: result.count };
    }

    // 5. Structured DELETE (requires non-empty where clause)
    if (op === "delete") {
      const cfg = this.resolveTable(args.table || action.resource);
      const model = (this.prisma as any)[cfg.prismaModel];
      const where = this.sanitizeFields(args.where, cfg.columns, true);
      if (Object.keys(where).length === 0) {
        throw new Error("DELETE requires a non-empty 'where' filter to prevent unintended full-table deletion.");
      }
      const result = await model.deleteMany({ where });
      return { success: true, table: args.table || action.resource, deletedCount: result.count };
    }

    // 6. Legacy SupportTicket operations (preserved for existing E2E & demo tests)
    if (op.includes("read") || op.includes("get") || op.includes("find")) {
      const where: any = {};
      if (args.priority) {
        where.priority = Array.isArray(args.priority) ? { in: args.priority } : String(args.priority).toUpperCase();
      }
      if (args.status) {
        where.status = String(args.status).toUpperCase();
      }
      if (args.id || args.ticketId) {
        where.id = parseInt(args.id || args.ticketId, 10);
      }
      const tickets = await this.prisma.supportTicket.findMany({ where, orderBy: { id: "asc" } });
      return { count: tickets.length, tickets };
    }

    if (op.includes("note") || (op.includes("update") && !op.includes("bulk") && !op.includes("all"))) {
      const ticketId = parseInt(args.ticketId || args.id || "1", 10);
      const note = args.note || args.internalNotes || args.content || "Investigation initiated by agent";
      const updated = await this.prisma.supportTicket.update({
        where: { id: ticketId },
        data: { internalNotes: note },
      });
      return { success: true, ticket: updated };
    }

    if (op.includes("bulk") || op.includes("all") || op.includes("resolve")) {
      const result = await this.prisma.supportTicket.updateMany({
        where: { status: "OPEN" },
        data: { status: "RESOLVED" },
      });
      return { success: true, resolvedCount: result.count };
    }

    // 7. Validated read-only SQL query
    if (args.sql && typeof args.sql === "string") {
      const safeSql = this.validateReadOnlySql(args.sql);
      const result = await this.prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = 5000`);
        return tx.$queryRawUnsafe(safeSql);
      });
      return { rows: result };
    }

    throw new Error(`Unsupported PostgreSQL operation: ${action.operation}`);
  }

  async compensate(action: RawActionRequest): Promise<any> {
    const args = action.arguments || {};
    if (args.ticketId || args.id) {
      const ticketId = parseInt(args.ticketId || args.id, 10);
      await this.prisma.supportTicket.update({
        where: { id: ticketId },
        data: { internalNotes: null },
      });
      return { status: "compensated", ticketId };
    }
    return { status: "no_compensation_needed" };
  }
}
