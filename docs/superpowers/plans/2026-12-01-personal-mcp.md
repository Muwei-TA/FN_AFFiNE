# Personal MCP and workspace membership implementation plan

Implement the [approved design](../specs/2026-12-01-workspace-mcp-and-members-design.md) in the current worktree using executing-plans. The NestJS server authenticates personal and workspace tokens separately. Personal tool calls use the caller's AFFiNE permissions. PostgreSQL, the Rust runtime and the React settings panel retain the existing user and membership model.

- [ ] Extend the Prisma credential model with a nullable workspace scope. Test that old tokens cannot authenticate as personal tokens. Reuse issuance, rotation and revocation.
- [ ] Register the personal HTTP endpoint, upstream v3.16.0 tool definitions, and member management tools. Bind tool calls to the authenticated user, check resource scope, and verify discovery and read-only filtering.
- [ ] Expose personal credentials in account settings with the correct address and explicit scope.
- [ ] Implement the self-hosted seat policy and multiple administrator roles, including invitation transitions and quota display. Cover the cloud and self-hosted differences.
- [ ] Run available tests and builds and review the complete change.
