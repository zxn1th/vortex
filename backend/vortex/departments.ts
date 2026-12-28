export const DEPARTMENTS = [
  {
    id: "engineering-core",
    shortName: "Core",
    name: "Engineering Core",
    description: "Central reasoning, conflict resolution, single engineering plan.",
    keywords: [],
  },
  {
    id: "requirements-lab",
    shortName: "Requirements",
    name: "Requirements Lab",
    description: "Objectives, technical specifications, and acceptance criteria.",
    keywords: ["requirement", "acceptance", "objective", "specification", "scope"],
  },
  {
    id: "architecture-lab",
    shortName: "Architecture",
    name: "Architecture Lab",
    description: "System design, API contracts, and migration plans.",
    keywords: ["architecture", "design", "system", "contract", "migration", "schema"],
  },
  {
    id: "frontend-engineering",
    shortName: "Frontend",
    name: "Frontend Engineering",
    description: "React, Next.js, accessible interfaces, and responsive UI.",
    keywords: ["frontend", "react", "next.js", "ui", "component", "css", "browser"],
  },
  {
    id: "backend-engineering",
    shortName: "Backend",
    name: "Backend Engineering",
    description: "APIs, service logic, and secure server-side integrations.",
    keywords: ["backend", "api", "endpoint", "server", "service", "route", "fastapi"],
  },
  {
    id: "database-engineering",
    shortName: "Database",
    name: "Database Engineering",
    description: "PostgreSQL, SQLite, migrations, indexes, and query tuning.",
    keywords: ["database", "postgres", "postgresql", "sqlite", "drizzle", "query", "table"],
  },
  {
    id: "ai-ml-engineering",
    shortName: "AI / ML",
    name: "AI/ML Engineering",
    description: "Local LLM pipelines, retrieval, and agent workflows.",
    keywords: ["llm", "model", "ollama", "ai", "rag", "embedding", "agent"],
  },
  {
    id: "devops-engineering",
    shortName: "DevOps",
    name: "DevOps Engineering",
    description: "Containers, Git, CI/CD, networking, and zero-cost deployment.",
    keywords: ["docker", "deploy", "deployment", "ci/cd", "pipeline", "infra", "git"],
  },
  {
    id: "security-engineering",
    shortName: "Security",
    name: "Security Engineering",
    description: "Threat modeling, secure defaults, and secret exposure prevention.",
    keywords: ["security", "secret", "credential", "auth", "vulnerability", "permission"],
  },
  {
    id: "testing-laboratory",
    shortName: "Testing",
    name: "Testing Laboratory",
    description: "Automated tests, browser journeys, coverage, and failure analysis.",
    keywords: ["test", "testing", "pytest", "playwright", "jest", "e2e", "verify"],
  },
  {
    id: "performance-laboratory",
    shortName: "Performance",
    name: "Performance Laboratory",
    description: "Profiling, latency optimization, and resource efficiency.",
    keywords: ["performance", "latency", "optimize", "profil", "throughput", "memory"],
  },
  {
    id: "documentation-release",
    shortName: "Docs / Release",
    name: "Documentation & Release",
    description: "Technical documentation, changelogs, and release readiness.",
    keywords: ["documentation", "docs", "readme", "release", "changelog", "deliver"],
  },
] as const;

export type DepartmentId = (typeof DEPARTMENTS)[number]["id"];
export type DepartmentProfile = (typeof DEPARTMENTS)[number];

export function routeToDepartment(objective: string): DepartmentProfile {
  const normalized = objective.toLowerCase();
  let best: DepartmentProfile = DEPARTMENTS[0];
  let bestScore = 0;

  for (const department of DEPARTMENTS.slice(1)) {
    const score = department.keywords.reduce(
      (total, keyword) => total + (normalized.includes(keyword) ? 1 : 0),
      0,
    );
    if (score > bestScore) {
      best = department;
      bestScore = score;
    }
  }

  return best;
}
