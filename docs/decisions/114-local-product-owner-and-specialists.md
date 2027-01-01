# ADR-114: Project-Local Product Owner and Specialist Agents

## Status

Accepted

## Context

Feature requests often arrive in user or business language and need translation before implementation. The project also needs explicit ownership for frontend and backend work. OMP discovers project agents from `.omp/agents/*.md`; named task dispatch is available, while the interactive `ask` tool is not available to headless agents. Vibe mode only exposes its bundled `fast` and `good` workers.

## Decision

Use project-local `product-owner`, `frontend-specialist`, and `backend-specialist` agents. The product owner translates prompts, returns `NEEDS_CLARIFICATION` and questions only when material ambiguity blocks implementation, and otherwise proceeds with explicit harmless assumptions. It coordinates non-overlapping specialist work; when clarification is needed, the main agent obtains answers before resuming it. Frontend specialists own presentation under `frontend/app/**`, UI, components, and hooks, excluding all Route Handler files (`route.ts` and `route.js`). Backend specialists own all such handlers anywhere under `frontend/app/**`, including `frontend/app/api/**` and auth callbacks outside `app/api`, plus Server Actions, server data/validation/auth modules, `supabase/**`, `backend/**`, and `mcp-server/**`. Work is contract-first.

Set recursion depth to 2 so Main can delegate to the product owner and the product owner can delegate to specialists. Specialists must not spawn further agents. This is project-only routing; it does not change global agent behavior, application runtime, security, or database schemas.

## Alternatives Considered

- Main agent handles all translation and specialist routing: rejected because responsibilities and clarification flow remain implicit.
- One unrestricted general-purpose project agent: rejected because frontend/backend ownership would overlap.
- Depth 1: rejected because the product owner could not coordinate specialist agents.
- Interactive clarification from headless product owner: rejected because `ask` requires an interactive UI; questions must return to the main agent and user.
- Vibe workers for custom agents: rejected because vibe mode only selects bundled workers; users must leave vibe mode before named-agent dispatch.

## Consequences

Requests gain a consistent translation and routing path without requiring approval for every prompt. Only material ambiguity adds a main-agent/user clarification round trip. Depth 2 permits the intended two-level delegation but requires explicit specialist spawn restrictions. Local agent discovery refreshes at dispatch, so adding or editing project agent files does not require a blanket restart. The setup remains limited to project documentation and OMP routing files; it introduces no application or security changes.
