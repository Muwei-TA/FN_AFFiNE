# NAS 本地优先的 AFFiNE 网页版 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Transform AFFiNE self-hosted web & server into a NAS-first, official-cloud-free web knowledge base with no-SMTP invite-gated registration, in-app member management, self-service password change, local Typst/HTML preview assets, and full compatibility with existing NAS data and personal MCP.

**Architecture:** Build directly on the existing self-hosted Web + NestJS Server + Rust `@affine/server-native` (`affine_core`) + PostgreSQL + Redis stack without breaking existing workspace IDs or internal `'affine-cloud'` storage keys. Change self-hosted defaults (`allowGuestDemoWorkspace = false`, `allowSignup = false`, `allowSignupForOauth = false`), add Rust + NestJS invite-gated signup, direct password change, 7-day per-email invite TTL + refresh, and self-hosted invite-abuse exemption; localize frontend/admin UI, Typst CJK fonts, and `srcdoc` HTML preview while keeping NAS link-preview/image-proxy and admin-configured AI intact.

**Tech Stack:** Rust (`sqlx`, `napi-rs`, `argon2`, `affine_core`), TypeScript, NestJS, GraphQL, Prisma, PostgreSQL, Redis, React, Vite/Webpack, Vitest, `@myriaddreamin/typst.ts`.

**Spec:** `docs/superpowers/specs/2026-12-01-nas-web-local-design.md`

## Global Constraints

- Preserve backward compatibility with existing PostgreSQL/Redis workspaces, user accounts, permissions, and personal MCP (`f3a6b802dc`); do NOT rename internal `'affine-cloud'` flavour/server storage IDs.
- All core flows (admin create user, invite existing/new members, in-app accept/approve, invite-gated password registration, self-service password change) MUST succeed with zero SMTP configuration (`!mailer.configured`).
- Zero automatic outbound requests to `*.affine.pro`, `*.affine.run`, Sentry, or Google Analytics in self-hosted mode across Web, Admin, and Server.
- Retain NAS-initiated `worker` link preview / image proxy and admin-configured Copilot/BYOK AI providers.
- HTML code-block preview sandbox MUST NOT include `allow-same-origin` alongside `allow-scripts`.
- Do NOT touch the production fnOS NAS (`192.168.50.28`); all builds and verification run locally in this worktree / isolated environment.

## Review Focus

1. **One-time & TTL enforcement on per-email invites:** Reusing an accepted, revoked, or expired (`> 7d`) per-email `inviteId` to preflight or register MUST be rejected (pinned in Tasks 1 & 3).
2. **Privilege isolation on `inviteId` exposure:** A regular workspace member without `Workspace.Users.Manage` querying `workspace.members` MUST NOT receive pending `inviteId` bearer links (pinned in Task 3).
3. **Session invalidation on direct password change:** Direct current→new password change MUST reject wrong current password, bump `auth_epoch` to invalidate old sessions/tokens, and issue a fresh session for the current client (pinned in Tasks 1 & 3).
4. **Chinese email batch invite & domain workspace name in self-hosted mode:** Inviting 15+ `@qq.com`/`@163.com` addresses into a fresh self-hosted workspace named `nas.home.lan` MUST succeed without quarantine, account ban, or URL-name rejection (pinned in Tasks 1 & 3).
5. **Sandbox isolation & zero CDN leak in previews:** HTML preview iframe MUST omit `allow-same-origin` so inline scripts cannot read cookies/storage, and Chinese Typst rendering MUST load only same-origin `/fonts/...` with zero requests to `cdn.affine.pro` (pinned in Task 6).

---

### Task 1: Rust `affine_core` & `server-native` — Self-Hosted Policy, 7-Day Invite TTL, Invite Signup & Direct Password Change

**Files:**
- Modify: `packages/backend/native/vendor/affine_core/src/rate_limit/invite.rs`
- Modify: `packages/backend/native/src/runtime/config/types.rs`
- Modify: `packages/backend/native/src/runtime/config/auth.rs`
- Modify: `packages/backend/native/src/runtime/config/mod.rs` (wherever `AuthRuntimeConfig` initializes per `Deployment`)
- Modify: `packages/backend/native/src/runtime/backend_runtime/strict_quota/seat.rs`
- Modify: `packages/backend/native/src/runtime/backend_runtime/auth_session/types.rs`
- Modify: `packages/backend/native/src/runtime/backend_runtime/auth_session/mod.rs`
- Modify: `packages/backend/native/src/runtime/backend_runtime/auth_session/login.rs`
- Modify: `packages/backend/native/src/runtime/backend_runtime/auth_session/security.rs`
- Test: `packages/backend/native/tests/self_hosted_members.rs` & unit tests in `affine_core` / `auth_session/tests.rs`

**Interfaces:**
- Produces (Rust `AuthSessionCommand` variants via `execute_auth_session_command_v1`):
  - `ChangePasswordWithCurrent { user_id: String, current_password: String, new_password: String, issue: Option<SessionIssueInput> }` -> verifies current Argon2 password, hashes `new_password`, increments `auth_epoch`, revokes prior sessions, and optionally issues a fresh session for caller.
  - `CompleteInvitePasswordSignup { email: String, name: String, password: String, allow_existing_unregistered: bool, issue: SessionIssueInput }` -> creates a new verified password user (`registered = true`, `email_verified_at = now()`) OR upgrades an existing placeholder user (`password IS NULL && registered = false`) when `allow_existing_unregistered = true`, returning `NativeLoginResult`.
- Produces (Rust seat/invitation runtime):
  - `reserve_workspace_seats_v1` sets `expires_at = clock_timestamp() + interval '7 days'` on inserted `workspace_invitations` rows in self-hosted mode (and/or adds a dedicated `refresh_workspace_invitation_v1` NAPI method that rotates `id` and resets `expires_at = clock_timestamp() + interval '7 days'` for a pending/expired email invitation).
  - Self-hosted default `AuthRuntimeConfig`: `allow_signup = false`, `allow_signup_for_oauth = false` when `Deployment::SelfHosted` (unless overridden in DB/app config).
  - `affine_core` rate limit policy: when `Deployment::SelfHosted`, `evaluate_invite_abuse` returns `Ok(None)` and `base_invite_limits` uses generous non-blocking local limits (no 3/hr / 5/day cap, no high-risk domain quarantine/ban for `qq.com`/`163.com`/`126.com`).

- [ ] **Step 1: Write failing Rust unit & integration tests**
  - In `affine_core` rate-limit tests: assert `Deployment::SelfHosted` with 25 `qq.com`/`163.com` targets returns `Ok(None)` from `evaluate_invite_abuse` and allows the batch in `base_invite_limits`.
  - In `auth_session/tests.rs` (or `self_hosted_members.rs`):
    - Test `AuthRuntimeConfig` defaults to `allow_signup = false`, `allow_signup_for_oauth = false` for `Deployment::SelfHosted`.
    - Test `ChangePasswordWithCurrent`: rejects wrong current password (`wrong_sign_in_credentials`), succeeds with correct current password, updates hash, bumps `auth_epoch`, and allows login with new password while rejecting old password.
    - Test `CompleteInvitePasswordSignup`: succeeds for fresh email and for placeholder unregistered user (`password IS NULL`), sets `registered = true` and `email_verified_at IS NOT NULL`, rejects an already-registered user with password.
    - Test `reserve_workspace_seats_v1` sets `expires_at` ~7 days ahead, and `refresh_workspace_invitation_v1` replaces `invitation_id` and resets `expires_at` +7 days while invalidating the old `invitation_id`.

- [ ] **Step 2: Run cargo test to confirm failures**
  - Run: `cargo test -p affine_core` and `cargo test -p affine_server_native --lib`
  - Expected: FAIL on new assertions / missing commands.

- [ ] **Step 3: Implement Rust changes and rebuild native addon**
  - Update `affine_core/src/rate_limit/invite.rs` to exempt `Deployment::SelfHosted` from cloud high-risk domain abuse actions and tight cloud new-account invite caps.
  - Update self-hosted `AuthRuntimeConfig` defaults to `allow_signup = false`, `allow_signup_for_oauth = false` while respecting explicit DB/config overrides.
  - Update `strict_quota/seat.rs` to write `expires_at = clock_timestamp() + interval '7 days'` on email invitations, reject expired invitations in activation, and expose `refresh_workspace_invitation_v1` NAPI method.
  - Implement `ChangePasswordWithCurrent` and `CompleteInvitePasswordSignup` in `auth_session/`.
  - Rebuild `@affine/server-native` (`yarn affine @affine/server-native build` or project's native build script).

- [ ] **Step 4: Run Rust tests to verify pass**
  - Run: `cargo test -p affine_core` and `cargo test -p affine_server_native`
  - Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add packages/backend/native
  git commit -m "feat(native): add selfhosted invite signup, direct password change, 7d invite ttl, and local invite policy"
  ```

---

### Task 2: Backend Server — Self-Hosted Defaults, Zero Official Outbound, Unified Mobile SPA & Mailer Exposure

**Files:**
- Modify: `packages/backend/server/src/core/config/config.ts`
- Modify: `packages/backend/server/src/core/config/types.ts`
- Modify: `packages/backend/server/src/core/config/service.ts`
- Modify: `packages/backend/server/src/core/config/resolver.ts`
- Modify: `packages/backend/server/src/core/telemetry/service.ts`
- Modify: `packages/backend/server/src/core/telemetry/ga4-client.ts`
- Modify: `packages/backend/server/src/core/doc-renderer/controller.ts`
- Modify: `packages/backend/server/src/core/static-files/static.ts`
- Modify: `packages/backend/server/src/core/mail/sender.ts`
- Modify: `packages/backend/server/src/mails/common.ts`
- Modify: `packages/backend/server/src/mails/components/footer.tsx`
- Modify: `packages/backend/server/src/mails/components/template.tsx`
- Modify: `packages/backend/server/src/mails/workspaces/*.tsx` & `packages/backend/server/src/mails/users/*.tsx` (remove `affine.pro` / `cdn.affine.pro` hardcodes)
- Modify: `packages/backend/server/src/core/workspaces/service.ts` (ensure `trySendWorkspaceMail` / invite notifications never fail when `!mailer.configured`)
- Test: `packages/backend/server/src/core/config/__tests__/` & `packages/backend/server/src/core/telemetry/__tests__/` & `packages/backend/server/src/core/static-files/__tests__/`

**Interfaces:**
- Produces:
  - `flags.allowGuestDemoWorkspace` defaults to `!env.selfhosted` (i.e., `false` in self-hosted unless explicitly overridden).
  - `ServerFeature.Mail` (or `ServerConfigType` field `mailConfigured` / `ServerFeature` enum member — update `schema.gql` & `packages/common/graphql` consistently) exposing whether SMTP `MailSender.configured` is active (excluding fake Ethereal dev account in self-hosted mode).
  - `ServerConfigResolver.availableUpgrade()` returns `null` in self-hosted mode without calling `fetch('https://affine.pro/...')`.
  - `TelemetryService` skips all GA4 outbound HTTP calls in self-hosted mode.
  - `StaticFilesResolver` & `DocRendererController` always serve main desktop web SPA (`static/`) to mobile UAs when `env.selfhosted` is true, and `DocRendererController` fallback OG image uses local同源 path (`/favicon-192.png` or local asset) instead of `https://affine.pro/og.jpeg`.
  - `MailSender.setup()` skips `nodemailer.createTestAccount()` (which hits `api.nodemailer.com`) when `env.selfhosted` is true.
  - `plugins/worker` (link preview / image proxy) and admin-configured Copilot/BYOK remain intact.

- [ ] **Step 1: Write failing backend unit tests**
  - Test `ServerConfigResolver.availableUpgrade()` returns `null` and does not invoke global `fetch` when `selfhosted = true`.
  - Test `TelemetryService` does not call `ga4Client` when `env.selfhosted = true`.
  - Test `StaticFilesResolver` / `DocRendererController` routes mobile UA to main `static/` bundle when `env.selfhosted = true` even under `canary`/`dev` namespace, and fallback OG image does not contain `affine.pro`.
  - Test `flags.allowGuestDemoWorkspace` defaults to `false` when `env.selfhosted = true`, and `MailSender` does not call `createTestAccount` in self-hosted dev mode.

- [ ] **Step 2: Run server tests to confirm failures**
  - Run targeted vitest/ava specs in `packages/backend/server`.
  - Expected: FAIL.

- [ ] **Step 3: Implement backend config, outbound cutoff, static SPA unification, and mail template cleanup**
  - Apply changes across the listed files; keep `plugins/worker` untouched.
  - Update GraphQL schema & generated client types if adding a `ServerFeature` or config field (`yarn affine @affine/graphql build` / codegen).

- [ ] **Step 4: Run server unit tests to verify pass**
  - Run targeted tests + existing mail/config/telemetry/worker specs.
  - Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add packages/backend/server packages/common/graphql
  git commit -m "feat(server): disable official cloud outbound calls, default NAS-only workspaces, and unify mobile web SPA"
  ```

---

### Task 3: Backend Server — Invite-Gated Password Registration, Direct Password Change, Member `inviteId` Security & Refresh APIs

**Files:**
- Modify: `packages/backend/server/src/core/auth/controller.ts`
- Modify: `packages/backend/server/src/core/auth/service.ts`
- Modify: `packages/backend/server/src/core/auth/input.ts`
- Modify: `packages/backend/server/src/core/workspaces/resolvers/member.ts`
- Modify: `packages/backend/server/src/core/realtime/registry.ts` (verify `inviteId` exposure matches `Workspace.Users.Manage` and real `workspace_invitations.id`)
- Modify: `packages/backend/server/src/models/workspace-user.ts` (ensure `workspace_invitations.id` and `expiresAt` are returned cleanly for pending/expired rows)
- Modify: `packages/backend/server/src/schema.gql` & `packages/common/graphql/`
- Test: `packages/backend/server/src/core/auth/__tests__/` & `packages/backend/server/src/core/workspaces/__tests__/`

**Interfaces:**
- Consumes: Task 1 Rust commands (`ChangePasswordWithCurrent`, `CompleteInvitePasswordSignup`, `refresh_workspace_invitation_v1`) and Task 2 `MailSender.configured`.
- Produces (REST `/api/auth/*` + GraphQL mutations):
  - `GET /api/auth/invite/:inviteId` (`@Public()`, rate-limited): validates `inviteId` against (a) `workspace_invitations` (`status = Pending` and `expires_at > now`) or (b) Redis `workspace:inviteLinkId:${inviteId}`. Returns `{ valid: boolean, expired?: boolean, kind?: 'email' | 'link', workspaceName?: string, email?: string, registeredWithPassword?: boolean }`.
  - `POST /api/auth/sign-up-with-invite` (`@Public()`, strict throttle): accepts `{ inviteId, email, name, password }`:
    - Validates `inviteId` is active & unexpired, checks password length against `config.auth.passwordRequirements`;
    - For `kind === 'email'`: asserts normalized `email` matches invitation email; runs `CompleteInvitePasswordSignup(allow_existing_unregistered: true)` -> sets auth cookies -> auto-accepts invitation (`acceptInvitationByEmail`) so the invite transitions to `Accepted` (one-time) -> returns `{ user, workspaceId, status: 'accepted' }`;
    - For `kind === 'link'`: asserts email is not registered -> runs `CompleteInvitePasswordSignup(allow_existing_unregistered: false)` -> sets auth cookies -> submits join review (`acceptInvitationByLink` -> `UnderReview`) -> returns `{ user, workspaceId, status: 'under_review' }`.
    - Rejects expired, revoked, already-accepted, mismatched-email, or already-registered-with-password requests.
  - `POST /api/auth/change-password` (authenticated, strict throttle): accepts `{ currentPassword, newPassword }` -> validates `newPassword` against `config.auth.passwordRequirements` -> invokes `ChangePasswordWithCurrent` -> sets refreshed session cookie -> returns `{ ok: true }`.
  - `WorkspaceMemberResolver`:
    - `assertWorkspaceNameCanInvite`: skipped when `env.selfhosted` is true (so names like `nas.home.lan` work).
    - `members`: returns real `workspace_invitations.id` ONLY when caller has `Workspace.Users.Manage` permission (otherwise `''` / `null`), plus invitation expiry metadata if needed.
    - New GraphQL mutation `refreshMemberInvitation(workspaceId: String!, userId: String!): InviteResult!` (requires `Workspace.Users.Manage`): invokes `refresh_workspace_invitation_v1`, emits `workspace.members.updated`, returns `{ email, inviteId }`.

- [ ] **Step 1: Write failing backend tests covering all Review Focus #1–#4 cases**
  - Test `GET /api/auth/invite/:inviteId` and `POST /api/auth/sign-up-with-invite`:
    - Email invite happy path: creates/activates user, sets cookies, accepts invite, second call with same `inviteId` fails;
    - Expired email invite fails preflight (`expired: true`) and signup;
    - Generic workspace invite link happy path: registers new user, enters `UnderReview`, owner can approve;
    - Non-invited signup when `allowSignup = false` is rejected.
  - Test `POST /api/auth/change-password`: rejects wrong current password, succeeds on valid current password, invalidates old session token, new password logs in.
  - Test `WorkspaceMemberResolver.members`: owner/admin receives real `workspace_invitations.id`; regular member (`Workspace.Users.Read` only) does NOT receive other members' `inviteId`.
  - Test `refreshMemberInvitation`: rotates `inviteId` and resets 7d TTL; old `inviteId` rejected.
  - Test `inviteMembers` in self-hosted workspace named `nas.home.lan` with 15 `@qq.com`/`@163.com` addresses succeeds without SMTP configured.

- [ ] **Step 2: Run tests to confirm failures**
  - Run targeted server tests.
  - Expected: FAIL.

- [ ] **Step 3: Implement auth controller/service endpoints & member resolver updates**
  - Implement endpoints, GraphQL mutation, schema regeneration (`packages/common/graphql`), and ensure `workspace.members.invite` never throws when SMTP is unconfigured.

- [ ] **Step 4: Run tests to verify pass**
  - Run all targeted auth/member/realtime tests + existing personal MCP tests.
  - Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add packages/backend/server packages/common/graphql
  git commit -m "feat(server): add invite-gated password signup, direct password change, and secure member invite links"
  ```

---

### Task 4: Frontend Web — NAS-First Workspace Flow, Uninitialized `/admin/setup` Redirect, Legacy Local Migration & De-Cloud UI

**Files:**
- Modify: `packages/frontend/core/src/desktop/pages/index/index.tsx`
- Modify: `packages/frontend/core/src/desktop/dialogs/create-workspace/index.tsx`
- Modify: `packages/frontend/core/src/desktop/dialogs/create-workspace/server-selector.tsx`
- Modify: `packages/frontend/core/src/desktop/dialogs/setting/workspace-setting/preference/enable-cloud.tsx`
- Modify: `packages/frontend/core/src/desktop/dialogs/setting/workspace-setting/preference/labels.tsx`
- Modify: `packages/frontend/core/src/components/hooks/affine/use-enable-cloud.tsx`
- Modify: `packages/frontend/core/src/components/workspace-selector/user-with-workspace-list/add-workspace/index.tsx`
- Modify: `packages/frontend/core/src/components/workspace-selector/user-with-workspace-list/workspace-list/index.tsx`
- Modify: `packages/frontend/core/src/components/sign-in/sign-in.tsx`
- Modify: `packages/frontend/core/src/desktop/dialogs/setting/index.tsx` & `workspace-setting/index.tsx` & `general-setting/about/index.tsx` & `workspace-setting/license/self-host-team-card.tsx`
- Modify: `packages/frontend/core/src/desktop/pages/workspace/share/share-page.tsx` & `share-footer.tsx`
- Modify: `packages/frontend/core/src/components/root-app-sidebar/index.tsx`
- Modify: `packages/frontend/core/src/blocksuite/view-extensions/editor-config/toolbar/copy-as-image.ts`
- Modify: `packages/frontend/i18n/src/resources/en.json` & `zh-Hans.json` & `zh-Hant.json` & `i18n.gen.ts`
- Test: frontend Vitest specs for index routing, create-workspace dialog, legacy local migration wording, and settings tabs.

**Interfaces:**
- Consumes: Task 2 `serverConfig` (`initialized`, `type === Selfhosted`, `features` without `LocalWorkspace`, `name`).
- Produces:
  - Root `/` in `isSelfHosted`:
    - If `!serverConfig.initialized`: redirects browser (`window.location.replace`) to `/admin/setup`.
    - If `initialized && !loggedIn && !enableLocalWorkspace`: redirects to `/sign-in`.
    - If `initialized && loggedIn && list.length === 0 && !enableLocalWorkspace`: automatically creates first NAS workspace on `'affine-cloud'` (same-origin NAS server) using `serverConfig.name` (NOT `'AFFiNE Cloud'`) and navigates into it.
  - `CreateWorkspaceDialog`: hides server/local selector when `isSelfHosted && !enableLocalWorkspace && servers.length === 1`; never offers `'local'`.
  - Legacy `local` workspace handling: if `getLocalWorkspaceIds()` is non-empty, still renders those workspaces in sidebar and replaces `EnableCloudPanel` / `useEnableCloud` copy in self-hosted mode with "迁移到当前 NAS / Migrate to this NAS" (reusing `transformLocalToCloud`), with zero mention of "AFFiNE Cloud". When empty, hides local workspace section completely.
  - De-cloud UI in `isSelfHosted`: hides `plans`, `billing`, commercial `license` upgrade card (`affine.pro/pricing`), `about` official links (`affine.pro`, Discord, privacy, terms, telemetry toggle), share-page `affine.pro` footer, sidebar release-note link, `copy-as-image` download link, and sign-in "Skip & use local" / "Add self-hosted server". Keeps personal MCP settings intact.

- [ ] **Step 1: Write failing frontend Vitest specs**
  - Test root index redirects to `/admin/setup` when `isSelfHosted && !initialized`, redirects to `/sign-in` when unauthenticated, and auto-creates NAS workspace when authenticated with 0 workspaces.
  - Test `CreateWorkspaceDialog` hides `'local'` option in self-hosted mode without `LocalWorkspace`.
  - Test `EnableCloudPanel` / `useEnableCloud` displays NAS migration wording instead of "AFFiNE Cloud" in self-hosted mode.
  - Test settings/about/sign-in hide official cloud/pricing/download/telemetry links in self-hosted mode while keeping personal MCP tab visible.

- [ ] **Step 2: Run Vitest to confirm failures**
  - Run: `yarn vitest run <new/updated spec paths>`
  - Expected: FAIL.

- [ ] **Step 3: Implement frontend NAS-first workspace flow & de-cloud UI**
  - Update components and regenerate i18n keys (`en.json`, `zh-Hans.json`, `zh-Hant.json`, `i18n.gen.ts`).

- [ ] **Step 4: Run Vitest to verify pass**
  - Run: `yarn vitest run <spec paths>`
  - Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add packages/frontend/core packages/frontend/i18n
  git commit -m "feat(web): make self-hosted web NAS-first and remove official AFFiNE Cloud UI"
  ```

---

### Task 5: Frontend Web — Scheme B Invite Registration (`/invite/:inviteId`), No-SMTP Self-Service Password Change & Member Link Copy/Refresh

**Files:**
- Modify: `packages/frontend/core/src/desktop/pages/invite/index.tsx`
- Create: `packages/frontend/core/src/desktop/pages/invite/invite-auth-form.tsx` (responsive invite-gated registration + password sign-in card)
- Modify: `packages/frontend/core/src/components/sign-in/sign-in.tsx` (clear hint when `allowSignup=false` and email not registered; no Magic Link dead-end when `!mailConfigured`)
- Modify: `packages/frontend/core/src/desktop/dialogs/change-password/index.tsx`
- Modify: `packages/frontend/core/src/desktop/dialogs/setting/account-setting/index.tsx`
- Modify: `packages/frontend/core/src/desktop/dialogs/setting/workspace-setting/members/cloud-members-panel.tsx`
- Modify: `packages/frontend/core/src/desktop/dialogs/setting/workspace-setting/members/member-list.tsx`
- Modify: `packages/frontend/core/src/desktop/dialogs/setting/workspace-setting/members/member-option.tsx`
- Modify: `packages/frontend/core/src/modules/permissions/` (wire `refreshMemberInvitation` mutation + real `inviteId`)
- Modify: `packages/frontend/i18n/src/resources/*.json` & `i18n.gen.ts`
- Test: `packages/frontend/core/src/desktop/pages/invite/__tests__/` & `change-password/__tests__/` & `members/cloud-members-panel.spec.tsx`

**Interfaces:**
- Consumes: Task 2 mailer availability flag + Task 3 `GET /api/auth/invite/:inviteId`, `POST /api/auth/sign-up-with-invite`, `POST /api/auth/change-password`, `refreshMemberInvitation`.
- Produces:
  - `/invite/:inviteId` unauthenticated UX (mobile-responsive):
    - Calls `GET /api/auth/invite/:inviteId`;
    - Shows clear expired/invalid state when invalid/expired;
    - For valid invites: defaults to password registration form (email locked for `kind === 'email'`, editable for `kind === 'link'`, plus display name + password + confirm password) if user isn't registered with password, with toggle to "已有账号？密码登录" (existing password sign-in -> returns to accept invite).
  - Web Account Settings (`!mailConfigured`):
    - "Change password" opens `ChangePasswordDialog` in direct **current password → new password → confirm password** mode calling `POST /api/auth/change-password` (for users without password, displays guidance to ask an admin to issue a reset link in `/admin`).
    - Hides/disables SMTP-dependent "Verify email" and "Change email" actions.
  - `CloudWorkspaceMembersPanel` & `MemberList`:
    - On `Pending` / expired member rows (visible only to Owner/Admin when `inviteId` is present): provides **"复制邀请链接"** (`${location.origin}/invite/${inviteId}`) and **"刷新邀请链接"** (`refreshMemberInvitation` -> updates link and copies/notifies).
    - Invite success toast reflects in-app notification + copyable 7-day invite link (no misleading "check your email" when SMTP is off).

- [ ] **Step 1: Write failing frontend Vitest specs**
  - Test `/invite/:inviteId` unauthenticated view: locks email on email invite, submits `POST /api/auth/sign-up-with-invite`, renders expired message on expired invite, supports switching to existing-account password login.
  - Test `ChangePasswordDialog` & `AccountSetting` when `!mailConfigured`: submits `POST /api/auth/change-password` with current+new password, hides email-change/verify buttons.
  - Test `CloudWorkspaceMembersPanel` / `MemberList`: renders copy & refresh invite link buttons for Owner/Admin on pending rows, copies `${origin}/invite/${inviteId}`, invokes `refreshMemberInvitation`.

- [ ] **Step 2: Run Vitest to confirm failures**
  - Run: `yarn vitest run <spec paths>`
  - Expected: FAIL.

- [ ] **Step 3: Implement invite auth form, direct password change dialog, and member link actions**
  - Implement responsive components, service bindings, and i18n copy.

- [ ] **Step 4: Run Vitest to verify pass**
  - Run: `yarn vitest run <spec paths>`
  - Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add packages/frontend/core packages/frontend/i18n
  git commit -m "feat(web): add invite password signup, no-SMTP password change, and member invite link controls"
  ```

---

### Task 6: Frontend Web & Admin — Local Typst CJK Fonts, Sandboxed `srcdoc` HTML Preview, Zero Telemetry & Admin De-Cloud

**Files:**
- Add: Open-source Simplified Chinese font asset in `packages/frontend/core/public/fonts/` (verify license compatibility & reasonable bundle size, e.g., Noto Sans SC / WenQuanYi / Sarasa subset)
- Modify: `packages/frontend/core/src/modules/typst/renderer/runtime.ts`
- Modify: `packages/frontend/core/src/modules/typst/renderer/runtime.spec.ts`
- Modify: `packages/frontend/core/src/blocksuite/view-extensions/code-block-preview/iframe-container.ts`
- Modify: `packages/frontend/core/src/blocksuite/ai/slides/template.ts` (remove/localize `https://cdn.affine.pro/...` template images)
- Modify: `packages/frontend/core/src/bootstrap/telemetry.ts`
- Modify: `packages/frontend/track/src/sentry.ts` & `tracker.ts` & `telemetry.ts`
- Modify: `packages/frontend/admin/src/modules/about/about.tsx` (remove `docs.affine.pro`, `affine.pro/pricing`, and official upgrade check panel in self-hosted mode)
- Test: `runtime.spec.ts`, new `iframe-container.spec.ts`, `telemetry.spec.ts`, and admin about check.

**Interfaces:**
- Produces:
  - `DEFAULT_TYPST_FONT_URLS`: resolves directly to same-origin `/fonts/...` (including local CJK font), zero `cdn.affine.pro` URLs.
  - `linkIframe(iframe, html)`: sets `iframe.srcdoc = html`, removes `iframe.src = 'https://affine.run/...'`, sets `iframe.sandbox` WITHOUT `allow-same-origin` (`allow-scripts`, `allow-forms`, `allow-popups`, `allow-popups-to-escape-sandbox`, `allow-downloads`, `allow-pointer-lock`).
  - `bootstrap/telemetry.ts` & `@affine/track`: when `environment.isSelfHosted` is true, neither Sentry nor Tracker initializes or sends any outbound requests.
  - `packages/frontend/admin/src/modules/about/about.tsx`: renders local version & instance info only, zero `affine.pro` external links.

- [ ] **Step 1: Write failing tests (Review Focus #5)**
  - In `runtime.spec.ts`: assert `DEFAULT_TYPST_FONT_URLS` contains zero `cdn.affine.pro` URLs, includes a local CJK font under `/fonts/`, and Chinese Typst snippet renders non-empty SVG without any external network fetch.
  - In `iframe-container.spec.ts`: assert `linkIframe` sets `iframe.srcdoc`, does NOT set `iframe.src` to `affine.run`, and `iframe.sandbox.contains('allow-same-origin') === false` while `allow-scripts` is present.
  - In telemetry test: assert `environment.isSelfHosted === true` prevents `sentry.init()` and `tracker` event dispatch.

- [ ] **Step 2: Run Vitest to confirm failures**
  - Run: `yarn vitest run packages/frontend/core/src/modules/typst/renderer/runtime.spec.ts ...`
  - Expected: FAIL.

- [ ] **Step 3: Bundle local CJK font and implement Typst, HTML `srcdoc`, telemetry cutoff, slides CDN cleanup & Admin de-cloud**
  - Place verified open-source CJK font in `packages/frontend/core/public/fonts/` and ensure Vite/Webpack static copy includes it in built Web `static/fonts/`.
  - Update `runtime.ts`, `iframe-container.ts`, `template.ts`, `bootstrap/telemetry.ts`, `packages/frontend/track`, and `packages/frontend/admin/src/modules/about/about.tsx`.

- [ ] **Step 4: Run Vitest to verify pass**
  - Run targeted tests + Typst integration test if runnable in environment.
  - Expected: PASS.

- [ ] **Step 5: Commit**
  ```bash
  git add packages/frontend/core packages/frontend/track packages/frontend/admin
  git commit -m "feat(web,admin): localize Typst CJK fonts, sandbox HTML preview with srcdoc, and disable self-hosted telemetry"
  ```

---

### Task 7: Full Build & Automated Regression Verification

**Files:**
- Verify generated/built outputs & clean git tree (`git status`).

- [ ] **Step 1: Static scan for residual official cloud outbound paths**
  - Run targeted `grep`/`rg` across `packages/backend/server/src`, `packages/frontend/core/src`, `packages/frontend/admin/src`, `packages/frontend/track/src` (excluding `__tests__`/`*.spec.*`) verifying no active auto-outbound calls to `affine.pro`, `cdn.affine.pro`, `affine.run`, or `google-analytics.com` remain in self-hosted execution paths.

- [ ] **Step 2: Build Rust native, Server, Web, and Admin bundles**
  - Run the repository build commands for `@affine/server-native`, `@affine/server`, `@affine/web`, and `@affine/admin` so candidate static assets & server build are up to date and error-free.

- [ ] **Step 3: Run regression test suites**
  - Run Rust tests (`cargo test -p affine_core`, `cargo test -p affine_server_native`).
  - Run backend unit/integration tests for auth, workspaces/members, config, telemetry, static-files, and personal MCP (`packages/backend/server/src/plugins/copilot/mcp/__tests__/personal-tools.test.mjs`).
  - Run frontend Vitest tests for all modified modules.

- [ ] **Step 4: Final clean commit & handoff summary**
  - Ensure `git status` is clean, report exact HEAD commit SHA, modified file summary, font license/size choice, and exact verification command outputs for independent acceptance testing by the coordinator.
