import { Evaluator, EvaluationContext, EvaluationResult } from "./Evaluator";
import { hasAnyLabel } from "@heed-ai/runtime";

export class PolicyEvaluator implements Evaluator {
  name = "PolicyEvaluator";
  priority = 15; // Evaluate right after Contract but before complex Trajectory

  async evaluate(context: EvaluationContext): Promise<EvaluationResult> {
    const { action, activePolicies, contract } = context;
    let score = 0;
    const reasons: string[] = [];
    const matchedPolicies: string[] = [];
    let highestDecision: "ALLOW" | "ASK" | "BLOCK" | "ALLOW_CONSTRAINED" | "BOUND_APPROVAL" | undefined;

    const setDecision = (decision: "ALLOW" | "ASK" | "BLOCK" | "ALLOW_CONSTRAINED" | "BOUND_APPROVAL") => {
      const severity = {
        "ALLOW": 0, "ALLOW_CONSTRAINED": 1, "ASK": 2, "BOUND_APPROVAL": 3, "BLOCK": 4
      };
      if (!highestDecision || severity[decision] > severity[highestDecision]) {
        highestDecision = decision;
      }
    };

    // Aggregate rules from active policies and contract
    const flowRules = [...(contract?.flowRules || [])];
    const noGoPatterns = [...(contract?.noGoPatterns || [])];
    const forbiddenCapabilities = new Set(contract?.forbiddenCapabilities || []);
    const boundApprovalCapabilities = new Set<string>();

    const policiesList = [
      ...(activePolicies || []),
      ...((context.action as any)?.activePolicyVersions || [])
    ]
      .filter((p: any) => p && p.active !== false && p.enabled !== false && (!p.status || p.status === "PUBLISHED"))
      .sort((a: any, b: any) => (a.priority ?? 100) - (b.priority ?? 100));

    const matchesWildcard = (value: string | undefined, pattern: string): boolean => {
      if (!value || !pattern) return false;
      const v = value.trim().toLowerCase();
      const p = pattern.trim().toLowerCase();
      if (p === "*" || v === p) return true;
      if (p.endsWith(".*") && v.startsWith(p.slice(0, -1))) return true;
      if (p.endsWith("*") && v.startsWith(p.slice(0, -1))) return true;
      if (p.startsWith("*.") && v.endsWith(p.slice(1))) return true;
      if (p.startsWith("*") && v.endsWith(p.slice(1))) return true;
      if (v.includes(p) && p.length > 2) return true;
      return false;
    };

    // Helper to check against capability or pattern
    const matchesCapabilityRule = (capability: string | undefined, system: string | undefined, pattern: string): boolean => {
      if (!pattern) return false;
      const p = pattern.trim().toLowerCase();
      
      if (capability) {
        const c = capability.toLowerCase();
        if (c === p) return true;
        if (p === "database.write" && (c === "database.insert" || c === "database.update")) return true;
        if (p.endsWith(".*") && c.startsWith(p.slice(0, -1))) return true;
        if (p.startsWith("*.") && c.endsWith(p.slice(1))) return true;
        if (p === "*") return true;
        return false;
      }
      
      if (system) {
        const s = system.toLowerCase();
        if (s === p || p === `${s}.*` || p === "*") return true;
        if ((s === 'postgres' || s === 'postgresql') && (p === 'database' || p === 'database.*')) return true;
        if (s === 'database' && (p === 'postgres' || p === 'postgres.*')) return true;
      }
      
      return false;
    };

    const extractDomain = (val?: string): string | null => {
      if (!val) return null;
      try {
        if (val.startsWith("http://") || val.startsWith("https://")) {
          return new URL(val).hostname.toLowerCase();
        }
        const hostPart = val.split("/")[0].split(":")[0].toLowerCase();
        if (hostPart.includes(".")) return hostPart;
      } catch {}
      return null;
    };

    for (const p of policiesList) {
      // Agent identity scoping
      if (Array.isArray(p.agentIds) && p.agentIds.length > 0) {
        if (!action.agentId || !p.agentIds.includes(action.agentId)) {
          continue;
        }
      }

      const policyLabel = p.policyName || p.name || p.policyId || p.id || "policy";
      const policyTag = `${policyLabel}@v${p.version || 1}`;

      flowRules.push(...(p.flowRules || []));
      noGoPatterns.push(...(p.noGoPatterns || []));
      (p.forbiddenCapabilities || []).forEach((c: string) => forbiddenCapabilities.add(c));
      (p.boundApprovalCapabilities || []).forEach((c: string) => boundApprovalCapabilities.add(c));

      // Denied operations
      if (Array.isArray(p.deniedOperations) && p.deniedOperations.some((op: string) => matchesWildcard(action.operation, op))) {
        reasons.push(`[POLICY_VIOLATION] Operation '${action.operation}' is denied by policy '${policyTag}'.`);
        matchedPolicies.push(policyTag);
        setDecision("BLOCK");
      }

      // Denied resources
      if (Array.isArray(p.deniedResources) && p.deniedResources.some((res: string) => matchesWildcard(action.resource, res))) {
        reasons.push(`[POLICY_VIOLATION] Resource '${action.resource}' is restricted by policy '${policyTag}'.`);
        matchedPolicies.push(policyTag);
        setDecision("BLOCK");
      }

      // Allowed systems whitelist (if defined on policy)
      if (Array.isArray(p.allowedSystems) && p.allowedSystems.length > 0) {
        if (!p.allowedSystems.some((s: string) => matchesWildcard(action.system, s))) {
          reasons.push(`[POLICY_VIOLATION] System '${action.system}' is not in policy '${policyTag}' allowed systems.`);
          matchedPolicies.push(policyTag);
          setDecision("BLOCK");
        }
      }

      // Allowed operations whitelist (if defined on policy)
      if (Array.isArray(p.allowedOperations) && p.allowedOperations.length > 0) {
        if (!p.allowedOperations.some((op: string) => matchesWildcard(action.operation, op))) {
          reasons.push(`[POLICY_VIOLATION] Operation '${action.operation}' is not in policy '${policyTag}' allowed operations.`);
          matchedPolicies.push(policyTag);
          setDecision("BLOCK");
        }
      }

      // Allowed resources whitelist (if defined on policy)
      if (Array.isArray(p.allowedResources) && p.allowedResources.length > 0) {
        if (!p.allowedResources.some((res: string) => matchesWildcard(action.resource, res))) {
          reasons.push(`[POLICY_VIOLATION] Resource '${action.resource}' is outside policy '${policyTag}' allowed resources.`);
          matchedPolicies.push(policyTag);
          setDecision("BLOCK");
        }
      }

      // Allowed capabilities whitelist (if defined on policy)
      if (Array.isArray(p.allowedCapabilities) && p.allowedCapabilities.length > 0) {
        if (!p.allowedCapabilities.some((cap: string) => matchesCapabilityRule(action.capability, action.system, cap))) {
          reasons.push(`[POLICY_VIOLATION] Capability '${action.capability || action.system}' is not in policy '${policyTag}' allowed capabilities.`);
          matchedPolicies.push(policyTag);
          setDecision("BLOCK");
        }
      }

      // Structured conditions (domains, HTTP methods, paths)
      const cond = p.conditions as any;
      if (cond && typeof cond === "object") {
        const targetUrl = (action.argumentsMetadata as any)?.url || action.resource;
        const domain = extractDomain(targetUrl);
        if (Array.isArray(cond.blockedDomains) && cond.blockedDomains.length > 0 && domain) {
          if (cond.blockedDomains.some((d: string) => matchesWildcard(domain, d))) {
            reasons.push(`[POLICY_VIOLATION] Domain '${domain}' is blocked by policy '${policyTag}'.`);
            matchedPolicies.push(policyTag);
            setDecision("BLOCK");
          }
        }
        if (Array.isArray(cond.allowedDomains) && cond.allowedDomains.length > 0 && domain) {
          if (!cond.allowedDomains.some((d: string) => matchesWildcard(domain, d))) {
            reasons.push(`[POLICY_VIOLATION] Domain '${domain}' is not in policy '${policyTag}' approved domains.`);
            matchedPolicies.push(policyTag);
            setDecision("BLOCK");
          }
        }
        const method = ((action.argumentsMetadata as any)?.method || "").toUpperCase();
        if (Array.isArray(cond.blockedMethods) && cond.blockedMethods.length > 0 && method) {
          if (cond.blockedMethods.map((m: string) => m.toUpperCase()).includes(method)) {
            reasons.push(`[POLICY_VIOLATION] HTTP method '${method}' is blocked by policy '${policyTag}'.`);
            matchedPolicies.push(policyTag);
            setDecision("BLOCK");
          }
        }
        if (Array.isArray(cond.allowedMethods) && cond.allowedMethods.length > 0 && method) {
          if (!cond.allowedMethods.map((m: string) => m.toUpperCase()).includes(method)) {
            reasons.push(`[POLICY_VIOLATION] HTTP method '${method}' is not allowed by policy '${policyTag}'.`);
            matchedPolicies.push(policyTag);
            setDecision("BLOCK");
          }
        }
        if (Array.isArray(cond.approvalResources) && cond.approvalResources.length > 0) {
          const capFilter = Array.isArray(cond.approvalCapabilities) && cond.approvalCapabilities.length > 0
            ? cond.approvalCapabilities.some((cap: string) => matchesCapabilityRule(action.capability, action.system, cap))
            : true;
          if (capFilter && cond.approvalResources.some((r: string) => matchesWildcard(action.resource, r))) {
            reasons.push(`[POLICY_REQUIREMENT] Resource '${action.resource}' requires approval by policy '${policyTag}'.`);
            matchedPolicies.push(policyTag);
            setDecision("BOUND_APPROVAL");
          }
        }
        if (Array.isArray(cond.allowedDeleteResources) && cond.allowedDeleteResources.length > 0 && action.capability === "database.delete") {
          if (!cond.allowedDeleteResources.some((r: string) => matchesWildcard(action.resource, r))) {
            reasons.push(`[POLICY_VIOLATION] Delete on '${action.resource}' is forbidden; only designated test resources are permitted by policy '${policyTag}'.`);
            matchedPolicies.push(policyTag);
            setDecision("BLOCK");
          }
        }
      }
    }

    const findMatchingRule = (ruleSet: Set<string>): string | null => {
      for (const pattern of ruleSet) {
        if (matchesCapabilityRule(action.capability, action.system, pattern)) {
          return pattern;
        }
      }
      return null;
    };

    // 1. Forbidden Capabilities (Hard Deny)
    const forbiddenMatch = findMatchingRule(forbiddenCapabilities);
    if (forbiddenMatch) {
      reasons.push(`[POLICY_VIOLATION] Capability '${action.capability || action.system}' is strictly forbidden by policy (rule: '${forbiddenMatch}').`);
      setDecision("BLOCK");
      // Hard deny can return immediately
      return { decision: "BLOCK", score: 100, reasons, matchedPolicies };
    }

    // 2. Bound Approval Required
    const approvalMatch = findMatchingRule(boundApprovalCapabilities);
    if (approvalMatch) {
      reasons.push(`[POLICY_REQUIREMENT] Capability '${action.capability || action.system}' strictly requires BOUND_APPROVAL by policy (rule: '${approvalMatch}').`);
      setDecision("BOUND_APPROVAL");
    }

    // 3. Information Flow Rules (Provenance -> Destination)
    if (action.provenance?.labels && action.destination) {
      for (const rule of flowRules) {
        // If action has ANY of the source labels AND destination matches
        if (action.provenance.labels.some((l: any) => rule.sourceLabels.includes(l)) &&
            rule.destinationTypes.includes(action.destination.type)) {
          reasons.push(`[IFC_VIOLATION] ${rule.reason}`);
          if (rule.id) matchedPolicies.push(rule.id);
          setDecision(rule.decision);
        }
      }
    }

    // 4. General Provenance Constraints
    if (action.provenance?.labels && contract?.forbiddenProvenance) {
      if (action.provenance.labels.some((l: any) => contract.forbiddenProvenance.includes(l))) {
        reasons.push(`[PROVENANCE_VIOLATION] Contract forbids processing data with labels: ${contract.forbiddenProvenance.join(", ")}`);
        setDecision("BLOCK");
      }
    }

    // 5. No-Go Trajectory Patterns
    // (This requires looking at previousActions - implementing basic SEQUENCE and AFTER)
    if (context.previousActions && context.previousActions.length > 0) {
      for (const pattern of noGoPatterns) {
        if (pattern.type === "SEQUENCE" && pattern.precedingCapability && pattern.followingCapability) {
          const lastAction = context.previousActions[context.previousActions.length - 1];
          if (lastAction.capability === pattern.precedingCapability && action.capability === pattern.followingCapability) {
             reasons.push(`[NO_GO_PATTERN] ${pattern.reason}`);
             if (pattern.id) matchedPolicies.push(pattern.id);
             setDecision(pattern.decision);
          }
        }
        else if (pattern.type === "AFTER" && pattern.precedingCapability && pattern.followingCapability) {
          const hasPreceding = context.previousActions.some(a => a.capability === pattern.precedingCapability);
          if (hasPreceding && action.capability === pattern.followingCapability) {
             reasons.push(`[NO_GO_PATTERN] ${pattern.reason}`);
             if (pattern.id) matchedPolicies.push(pattern.id);
             setDecision(pattern.decision);
          }
        }
      }
    }

    if (highestDecision) {
      // If we got ASK or BLOCK from policies, it adds significant risk score
      if (highestDecision === "BLOCK") score += 100;
      else if (highestDecision === "ASK" || highestDecision === "BOUND_APPROVAL") score += 50;
    }

    return { 
      decision: highestDecision, 
      score, 
      reasons, 
      matchedPolicies: Array.from(new Set(matchedPolicies)) 
    };
  }
}
