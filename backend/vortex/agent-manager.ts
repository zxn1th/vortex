import { DEPARTMENTS, routeToDepartment } from "./departments";

export const TOOL_RUNTIME_LAYERS = [
  { id: "repository", label: "Repository map", detail: "Safe read-only workspace scan" },
  { id: "tree-sitter", label: "Tree-sitter AST", detail: "WebAssembly TypeScript / JavaScript parser" },
  { id: "audit", label: "Append-only audit", detail: "PostgreSQL evidence log" },
  { id: "ollama", label: "Local model", detail: "Optional Ollama chat endpoint" },
  { id: "github", label: "GitHub search", detail: "Public REST search, rate-limited" },
] as const;

export function routeEngineeringTask(objective: string) {
  const selectedDepartment = routeToDepartment(objective);
  return {
    lead: selectedDepartment,
    core: DEPARTMENTS[0],
    collaborators: selectedDepartment.id === "engineering-core" ? [] : [DEPARTMENTS[0]],
  };
}
