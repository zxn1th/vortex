import type { AegisInbound, OperationalMode } from "./contracts";

export type ClarificationRequest = {
  question: string;
  reason: string;
  requiresExplicitApproval: boolean;
};

export type RequirementBrief = {
  objective: string;
  mode: OperationalMode;
  constraints: string[];
  acceptanceCriteria: string[];
  autonomyLevel: AegisInbound["autonomy_level"];
  missingAcceptanceCriteria: boolean;
};

export function resolveOperationalMode(input: AegisInbound): OperationalMode {
  if (input.mode) return input.mode;
  const objective = input.objective.toLowerCase();

  if (/\b(audit|review|assess|security scan|architecture review)\b/.test(objective)) {
    return "AUDIT";
  }
  if (/\b(deploy|deployment|docker|ci\/cd|infrastructure|server config)\b/.test(objective)) {
    return "INFRA";
  }
  if (/\b(error|bug|broken|failing|regression|stack trace|debug)\b/.test(objective)) {
    return "DEBUG";
  }
  if (/\b(from scratch|greenfield|new project|scaffold|initialize)\b/.test(objective)) {
    return "NEW";
  }
  return "EXISTING";
}

export function normalizeRequirement(input: AegisInbound): RequirementBrief {
  return {
    objective: input.objective.trim(),
    mode: resolveOperationalMode(input),
    constraints: input.constraints,
    acceptanceCriteria: input.acceptance_criteria,
    autonomyLevel: input.autonomy_level,
    missingAcceptanceCriteria: input.acceptance_criteria.length === 0,
  };
}

export function assessForClarification(input: AegisInbound): ClarificationRequest | null {
  const objective = input.objective.toLowerCase();
  const constraints = input.constraints.join(" ").toLowerCase();
  const asksForChange = /\b(implement|modify|edit|change|write|remove|delete|replace|refactor)\b/.test(
    objective,
  );
  const readOnlyConstraint = /\b(read[- ]only|do not (?:modify|change|edit)|no file changes)\b/.test(
    constraints,
  );

  if (asksForChange && readOnlyConstraint) {
    return {
      question:
        "The objective requests a change, while a constraint prohibits file changes. Which instruction should take precedence?",
      reason: "Conflicting objective and permission boundary.",
      requiresExplicitApproval: true,
    };
  }

  const criticalOperation =
    /\b(drop\s+(?:table|database)|truncate|delete\s+(?:all|the database|production)|force[- ]push|rewrite.{0,20}history|publish.{0,20}release|production.{0,20}(?:deploy|infrastructure)|rotate.{0,20}credentials|expose.{0,20}secrets)\b/.test(
      objective,
    );

  if (criticalOperation) {
    return {
      question:
        "This objective may delete data, rewrite shared history, expose credentials, or affect production. Confirm the exact target, rollback plan, and authorization before any execution.",
      reason: "Critical operation requires explicit human authorization.",
      requiresExplicitApproval: true,
    };
  }

  const underspecified =
    /\b(make it better|fix it|improve this|do the thing|make it work)\b/.test(objective) &&
    Object.keys(input.specifications).length === 0 &&
    input.acceptance_criteria.length === 0;

  if (underspecified) {
    return {
      question:
        "What should change, and what observable result will count as fixed? Add the affected area and one or more acceptance criteria.",
      reason: "The request does not identify an affected area or a verifiable outcome.",
      requiresExplicitApproval: false,
    };
  }

  return null;
}
