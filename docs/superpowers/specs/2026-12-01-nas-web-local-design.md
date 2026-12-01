# NAS 本地优先的 AFFiNE 网页版设计方案

## 1. 背景与意图（Intent & Why）

用户希望彻底摆脱 AFFiNE 官方云端服务，以自己的 NAS 作为后端服务器，客户端通过浏览器网页访问，实现完全本地化管理。

当前自托管版本存在三处核心痛点：
1. **默认工作区割裂与“强推上云”体验**：服务端默认开启 `flags.allowGuestDemoWorkspace = true`，网页打开后默认创建仅存在浏览器 IndexedDB 中的 `local` 工作区；当用户进入成员管理尝试邀请协作者时，界面灰掉邀请按钮并弹出“启用 AFFiNE 同步 / Enable AFFiNE Cloud”。即便底层连接的是用户自己的 NAS，产品心智与文案仍将其包装为官方云。
2. **账号注册、改密与邀请强依赖 SMTP 邮件**：新用户无法在网页用密码注册，未注册邮箱强制走 Magic Link 邮件验证；已登录用户网页改密也依赖验证邮件；在未配置 SMTP 的 NAS 环境下，既不能自助完成受邀注册与改密，也缺少清晰的本地站内邀请与免邮件闭环。
3. **官方云残留与外部依赖**：服务端版本检查请求 `affine.pro`、GA4 遥测、前端 Sentry/Tracker、Typst 字体先请求 `cdn.affine.pro`（且中文回退缺失）、HTML 代码块预览依赖 `affine.run`、Rust 反滥用规则仍把 `qq.com`/`163.com` 当云端高风险域名甚至触发封禁删号，以及设置页和管理后台残留大量官方云/订阅/License/下载入口。

本次重构的目标是把 AFFiNE 变为**默认即 NAS 集中管理、无云同步割裂、支持无 SMTP 受控注册/自助改密/站内成员管理、彻底切断 AFFiNE 官方云外联，同时保留普通联网辅助能力与既有数据/个人 MCP 兼容**的本地网页知识库。

---

## 2. 目标、非目标与反目标

### 目标（Goals）
1. **NAS 本地优先工作区**：自托管模式下不再默认创建或允许新建浏览器孤立 `local` 工作区；网页登录即直接管理 NAS 服务端工作区，所有工作区天然支持成员邀请与权限管理；彻底移除“启用 AFFiNE Cloud / 同步到云端”弹窗与云端话术。
2. **历史浏览器本地工作区可恢复**：若用户浏览器中已存在历史 `local` 工作区，仅保留“迁移到当前 NAS”的恢复入口（不含“AFFiNE Cloud”文案），避免历史数据丢失。
3. **受控账号、无邮件邀请闭环与自助改密（方案 B + 1A + 2A）**：
   - 默认关闭公开自由注册，防止暴露域名后陌生人随意建号；
   - 管理员可在 `/admin` 直接创建带密码的本地账号（无需邮件验证）及生成重置密码链接；
   - 持有有效工作区邀请链接（7 天有效期的指定邮箱专属邀请，或通用工作区邀请链接）的未注册用户，可直接在网页填写昵称与密码完成注册并登录，全程不依赖 SMTP；
   - 邀请本 NAS 已有用户时，不依赖 SMTP 发信，直接生成站内邀请通知（并支持复制/刷新 7 天邀请链接），对方登录后在站内点“接受”即加入；
   - 已登录用户在无 SMTP 时，可在网页账号设置中通过“验证当前密码 → 设置新密码”自助改密。
4. **彻底去官方云与运行资源本地化（选项 2 边界）**：
   - 切断所有对 `affine.pro`、`cdn.affine.pro`、`affine.run`、Sentry、Google Analytics 的自动请求；
   - 解除自托管模式下官方云反滥用策略对国内常用邮箱域名和工作区命名的误杀；
   - 移除或隐藏 Web 与 `/admin` 中的官方云订阅、Pricing、Billing、License 购买、官方客户端下载、Discord/社区/隐私条款等商业化与云端入口；
   - Typst 预览直接加载同源本地字体并内置开源中文字体，HTML 代码块预览改为本地安全沙箱渲染。
5. **保留既有能力与普通联网辅助功能**：
   - 完整保留现有 PostgreSQL + Redis 数据兼容、工作区多管理员/无限席位权限及个人 MCP（兼容 `f3a6b802dc` 全部能力）；
   - 保留 NAS 自身发起的普通联网能力（粘贴外链自动生成书签预览卡片、图片代理，以及管理员自行配置的本地或第三方 AI/BYOK 接口）。

### 非目标（Non-Goals）
- 不改造桌面端（Electron）及原生 iOS/Android 客户端；移动端通过浏览器直接访问同一 NAS 网页站点。
- 不替换 PostgreSQL / Redis 存储架构，不重写 Yjs/CRDT 同步协议。
- 本次任务不直接操作生产飞牛 NAS（`192.168.50.28`）上的安装、升级或容器重启；交付范围为当前分支代码、构建产物及隔离实例上的完整验收证据。

### 反目标（Anti-Goals）
- **不得破坏存量升级兼容**：不可因强行重命名内部 `affine-cloud` 工作区/服务器持久化键导致既有 NAS 数据库、客户端缓存、工作区权限或个人 MCP 失效。
- **不得在无 SMTP 环境下阻塞核心流程**：管理员建号、发送成员邀请、站内接受邀请、受邀用户设密码注册加入、已登录用户自助改密均不得因未配置邮件服务而报错失败。
- **不得引入同源 XSS 风险**：本地化 HTML 代码块预览沙箱时，严禁同时授予 `allow-scripts` 与 `allow-same-origin`，防止文档内 HTML 读写 NAS 会话 Cookie 或 Storage。
- **不得遗留官方自动外联**：正常使用、登录、邀请、Typst/HTML 预览、设置页与 `/admin` 页面中，不得向官方域名或遥测服务发起自动请求。

---

## 3. 约束条件（Constraints）

- 工作分支为当前 worktree `Agent/full-localization`（基于 `f3a6b802dc`，包含个人 MCP、跨工作区实时权限、自托管无限席位与多管理员能力）。
- 沿用现有自托管部署栈（Web + Server + PostgreSQL + Redis）；候选验证在隔离本地/测试实例完成。
- 协作与验收约束：经用户指定，方案确认并拆解实施计划后，由 **GPT（Codex）** 独占执行代码实现与自测，由**主控模型**进行独立代码复审与隔离环境验收。

---

## 4. 方案对比（Approaches）

| 方案 | 核心做法 | 优点 | 代价与风险 | 结论 |
|---|---|---|---|---|
| **方案一：基于现有自托管内核做“NAS 本地优先”深度去云改造** | 沿用自托管 Web + Server + PG/Redis 与内部兼容键；关闭访客本地工作区、清除云端 UI/外联、本地化 Typst/HTML 沙箱、新增受邀密码注册、自助改密与无邮件站内邀请闭环。 | 改动边界清晰、完全兼容既有 NAS 数据与个人 MCP、后续仍能低成本跟进上游安全与编辑器更新。 | 仍依赖 PG + Redis；代码内部个别历史键名（如 `affine-cloud`）为保持数据兼容而保留（用户界面不可见）。 | **已选定**（用户确认采用） |
| **方案二：彻底剥离重构独立本地工作区与精简存储栈** | 删除多服务器、`local` 引擎、`Payment`/`OAuth` 框架，重写专属 `nas-local` flavour 与账号/存储层。 | 代码底层完全无历史云概念残留。 | 工程量与回归风险极大，破坏既有 NAS 与个人 MCP 平滑升级，难以合并上游更新。 | 未采纳 |
| **纯前端单机方案** | 数据仅存浏览器或本地静态文件，不经过 NAS 服务端。 | 架构最简单。 | 无法支持多设备网页同步、账号注册、成员邀请、权限隔离与个人 MCP。 | 已排除 |

---

## 5. 核心设计（Decided Design）

### 5.1 NAS 本地优先工作区与界面去云化
1. **关闭默认访客/浏览器本地工作区**：
   - 服务端在自托管模式下将 `flags.allowGuestDemoWorkspace` 默认值设为 `false`（仅自托管生效，仍允许显式配置覆盖），从而默认不下发 `ServerFeature.LocalWorkspace`。
   - **未初始化全新实例引导（架构师决定 / Our Call）**：当 `isSelfHosted && !serverConfig.initialized`（数据库尚无用户）时，访问根路径 `/` 自动跳转至 `/admin/setup`（与 `/admin` 既有行为一致），避免关闭访客工作区与自由注册后首访陷入空登录死胡同。
   - 网页首页（`packages/frontend/core/src/desktop/pages/index/index.tsx`）：实例已初始化、当 `!enableLocalWorkspace` 且未登录时自动跳转 `/sign-in`；登录成功后若账号尚无工作区，自动创建首个 NAS 服务端工作区（归属当前同源实例，使用服务端名称，不再以“AFFiNE Cloud”命名）并进入，不再停留在空选择器或创建浏览器 `local` 工作区。
2. **移动端浏览器统一走主 Web 包（架构师决定 / Our Call）**：
   - 在自托管模式下，`StaticFilesResolver` 与 `DocRendererController` 不再因 `AFFINE_ENV=dev` 将移动端 UA 分流到缺少 `/invite/:inviteId` 路由的 `static/mobile`，统一返回主 Web 包，并确保 `/sign-in` 与 `/invite/:inviteId` 表单在移动浏览器屏幕上正常自适应操作。
3. **禁止新建浏览器孤立工作区，兼容历史迁移**：
   - `CreateWorkspaceDialog` 与 `ServerSelector`：当自托管且 `!enableLocalWorkspace` 时，隐藏“本地工作区”选项；当仅存在当前 NAS 一个服务时隐藏服务器下拉选择，直接创建在当前 NAS。
   - 登录页与侧边栏：隐藏“跳过登录使用本地工作区”和“添加其他自托管服务器”入口。
   - 历史本地工作区兼容：若当前浏览器 `getLocalWorkspaceIds()` 中仍有历史 `local` 工作区，侧边栏仍允许访问它，但在设置/成员页中将原先的“启用 AFFiNE Cloud / 同步到云端”替换为**“迁移到当前 NAS”**操作（复用 `transformLocalToCloud` 迁移到当前同源 NAS 实例，无任何官方云话术）；若浏览器无历史本地工作区，界面中完全不出现本地工作区区块。
4. **品牌与状态文案去云化**：
   - 保持内部 server id `'affine-cloud'`（`baseUrl: location.origin`）不变以保证既有工作区与本地缓存无缝兼容，但前端展示层面在 `isSelfHosted` 时统一使用服务端配置名称（`serverConfig.name`，如 `AFFiNE Self-hosted` 或管理员自定义名称）与“本地服务器 / 当前 NAS”类表述，不再出现“通过 AFFiNE Cloud 同步”等文案。

### 5.2 受控账号注册、自助改密与无邮件邀请闭环（方案 B + 1A + 2A）
1. **默认关闭公开自由注册**：
   - 自托管模式下，`auth.allowSignup` 与 `auth.allowSignupForOauth` 默认改为 `false`（管理员可在 `/admin` 配置中显式开启）。
   - 未携带有效邀请凭证访问登录页时，仅允许已存在账号使用密码登录（以及管理员显式启用的其他登录方式），不展示自由注册入口；后端亦拒绝非受邀的公开注册请求。
2. **管理员后台建号（无 SMTP）**：
   - 保持 `/admin` 账号管理直接创建带密码的本地用户（`registered = true`），并确保新创建用户无需邮件验证即可立即使用密码登录，且保留管理员生成一次性重置密码链接与启停账号的能力。
3. **无 SMTP 网页端自助改密（用户确认：选项 1A）**：
   - 在 Rust `auth_session` 与服务端接口中新增**当前密码校验改密**流程：验证已登录用户的当前密码（Argon2）→ 校验新密码符合 `config.auth.passwordRequirements` → 哈希写入新密码并推进 `auth_epoch`（确保旧会话失效、仅保留/刷新当前会话，防止旧令牌残留）。
   - 服务端向前端暴露邮件服务是否已配置（如 `ServerFeature` 或 `serverConfig` 状态，或按自托管无邮件能力判断）；在 Web 账号设置（`account-setting` 与 `ChangePasswordDialog`）中：
     - 未配置 SMTP 时，“修改密码”弹窗直接采用**输入当前密码 + 新密码 + 确认新密码**表单完成改密，不再调用 `sendChangePasswordEmail`；
     - 未配置 SMTP 时隐藏或禁用强依赖发信的“验证邮箱 / 修改邮箱”按钮（若用户尚无密码，则提示联系管理员通过 `/admin` 重置链接设置初始密码）。
4. **单人邮箱邀请 7 天有效期与受邀免邮件密码注册（用户确认：选项 2A）**：
   - **7 天 TTL 与刷新机制**：
     - 在 Rust `reserve_workspace_seats_v1` 中，自托管/单人邮箱邀请写入 `expires_at = now + 7 days`（替换原先永不过期的 `NULL`）；
     - 修正成员列表及实时推送中的 `inviteId` 字段，使其返回真实的 `workspace_invitations.id`（而非 `user.id`），并仅对具备 `Workspace.Users.Manage` 权限的管理员/拥有者返回，避免普通成员拿到他人的注册邀请凭证；
     - 在成员管理后端新增“重新生成/刷新单人邀请链接”能力（作废旧 `inviteId` 或续期并生成新 7 天有效期），供待接受或已过期的单人邀请使用。
   - **新增受邀注册后端能力**（建议放在 `/api/auth` 下，包含“邀请预检”和“凭邀请注册并登录”）：
     - **校验范围**：接受两种未过期的有效 `inviteId`：
       1. **指定邮箱邀请**（`workspace_invitations` 表中 `status = Pending` 且未过 `expires_at` 的记录）；
       2. **通用工作区邀请链接**（Redis `workspace:inviteLinkId:${inviteId}` 中未过期且未撤销的记录）。
     - **预检行为**：对未登录访客返回邀请状态（有效/已过期/无效）、工作区名称、邀请类型（指定邮箱 vs 通用链接）；若是指定邮箱邀请，返回受邀邮箱以便表单锁定/回填，避免注册错邮箱导致 `INVITATION_ACCOUNT_MISMATCH`；若对应邮箱已注册且已有密码，则提示其直接密码登录并接受邀请。
     - **注册行为**：校验密码符合 `config.auth.passwordRequirements` 并施加标准限流；
       - 指定邮箱邀请：要求提交邮箱与受邀邮箱一致；若后端在发起邀请时已为该邮箱创建未设密码的占位用户，则原地补全昵称与密码并置为 `registered = true`、`emailVerifiedAt = now`；签发登录会话并自动完成 `acceptInvitationByEmail`（使该一次性邀请立即转为 `Accepted`，不可再次用于注册），直接进入工作区。
       - 通用工作区邀请链接：校验邮箱尚未被注册后创建新用户（`registered = true`、`emailVerifiedAt = now`），签发登录会话并提交加入申请（沿用现有 `acceptInvitationByLink` 的 `UnderReview` 审批流，发送站内审批通知给工作区拥有者/管理员）。
     - **前端流程**：未登录用户打开 `/invite/:inviteId` 时，不再机械跳回只能发 Magic Link 的登录页，而是直接展示“受邀加入 <工作区名>”：
       - 若邀请已过期或撤销，展示清晰提示；
       - 若为未注册受邀用户，直接显示**邮箱（指定邀请时锁定）、昵称、密码**注册表单，提交后完成注册与加入/申请；
       - 若已有本 NAS 账号，可一键切换为密码登录并继续完成加入。
5. **成员邀请站内闭环与解除云端反滥用误杀（架构师决定 / Our Call）**：
   - 在工作区“成员”页按邮箱邀请本 NAS 已有用户或未注册邮箱时，若未配置 SMTP（`!mailer.configured`），静默跳过外发邮件，不抛出 `EmailServiceNotConfigured`，正常创建 7 天有效 `Pending` 邀请并发送站内通知（对已有用户）。
   - 前端成员列表对 `Pending`（及过期）状态成员提供**“复制邀请链接”**（`${location.origin}/invite/${inviteId}`）与**“重新生成/刷新邀请链接”**按钮（仅管理员/拥有者可见），邀请成功后提示“已发送站内邀请，也可复制 7 天有效的邀请链接发给对方”。
   - **解除自托管云端反滥用误杀**：在 `Deployment::SelfHosted` 下，修改 vendored `packages/backend/native/vendor/affine_core/src/rate_limit/` 绕过针对 `qq.com`/`163.com`/`126.com`/`outlook.com` 等高风险域名的自动隔离/封禁删号策略（`evaluate_invite_abuse`）与极低的云端新号邀请限额（`base_invite_limits`），并在 `member.ts` 中对自托管跳过禁止工作区名含域名的 `assertWorkspaceNameCanInvite` 检查（保留基础单次批量上限防 DoS），重新编译 `@affine/server-native` 并补齐 Rust 单测。

### 5.3 彻底去官方云与前端运行资源本地化（选项 2）
1. **后端切断官方外联**：
   - `packages/backend/server/src/core/config/resolver.ts`：`availableUpgrade` 在自托管模式下直接返回 `null`，禁止访问 `https://affine.pro/api/worker/releases`。
   - `packages/backend/server/src/core/telemetry/`：自托管模式下禁用向 `https://www.google-analytics.com/mp/collect` 发送 GA4 遥测（接收端直接忽略或无出站）。
   - `packages/backend/server/src/core/doc-renderer/controller.ts`：默认 OG 图片不再回退到 `https://affine.pro/og.jpeg`，改为同源本地静态资源。
   - `packages/backend/server/src/mails/`：邮件模板中移除 `https://cdn.affine.pro/mail/...` 与硬编码 `https://app.affine.pro`，改用当前实例 `origin` 或内联/本地资源（即便管理员未来自配 SMTP 也不连官方 CDN）。
   - **保留能力**：`plugins/worker` 的外链书签元数据抓取与图片代理、以及管理员主动配置的第三方或内网 AI/Copilot/BYOK 提供商维持可用。
2. **前端 Web & Admin 去云与去遥测**：
   - `packages/frontend/core/src/bootstrap/telemetry.ts` 与 `packages/frontend/track`：自托管下默认彻底禁用 Sentry 初始化与 Tracker 上报，并在“关于”设置页隐藏遥测开关。
   - Web 设置与导航清理：自托管下隐藏或移除 `plans`、`billing`、`license` 商业升级卡片（保留无外链的配额信息展示）、“关于”页的 `affine.pro` 官网/Discord/隐私条款/服务条款链接、公开分享页底部 `affine.pro` 品牌推广、侧边栏 `release-note` 外链、`copy-as-image` 下载桌面端外链、以及 AI 幻灯片模板中硬编码的 `cdn.affine.pro` 图片（改为本地静态资源或移除外部依赖）。
   - Admin 后台（`packages/frontend/admin`）：`about.tsx` 移除 `docs.affine.pro`、`affine.pro/pricing` 外链与官方版本更新检查展示，仅显示当前本地实例版本与信息。
3. **Typst 预览本地化（含中文渲染）**：
   - 修改 `packages/frontend/core/src/modules/typst/renderer/runtime.ts`：不再先请求 `https://cdn.affine.pro/fonts/...`，改为直接加载同源 `/fonts/...` 本地字体。
   - 在 `packages/frontend/core/public/fonts/` 中随构建内置一款开源中文字体（需支持简体中文并与 Typst 兼容），更新默认字体加载列表与测试，确保无外网情况下中文与英文 Typst 均可正常渲染出 SVG。
4. **HTML 代码块预览沙箱本地化**：
   - 修改 `packages/frontend/core/src/blocksuite/view-extensions/code-block-preview/iframe-container.ts`：移除 `https://affine.run/static/container.html` 及对应的 `postMessage(..., 'https://affine.run')`，改为使用 `iframe.srcdoc` 本地渲染 HTML 内容。
   - 保持安全隔离：`sandbox` 仅保留 `allow-scripts`、`allow-forms`、`allow-popups`、`allow-popups-to-escape-sandbox`、`allow-downloads`、`allow-pointer-lock`，**明确移除 `allow-same-origin`**，确保预览代码无法访问父页面 DOM、Cookie 或 IndexedDB/localStorage。

---

## 6. 留给实现者的决定（What's Left to the Builder）

以下实现细节交由执行方（GPT）结合代码库现状自主决定，无需再次向用户确认：
1. 受邀注册预检、受邀注册提交、自助改密、刷新单人邀请链接的具体路由/GraphQL 命名、请求响应结构与错误码细化；
2. 内置开源中文字体的具体选型（需确认开源许可证合规、简体中文覆盖完整、产物大小合理）；
3. 成员列表中 `Pending`/已过期行“复制邀请链接”与“刷新邀请链接”按钮及提示文案的具体 UI 排布与中英文 i18n key 组织；
4. 现有单测的补充与新增 Rust/后端/前端/E2E 测试文件的拆分结构。

---

## 7. 验收标准（Acceptance Criteria）

以下标准将在 GPT 完成实现后，由**主控模型**基于固定提交在隔离自托管实例（PostgreSQL + Redis + 候选 Web/Server 构建，明确不配置 SMTP）上独立复核：

1. **NAS 本地优先、首访引导与历史兼容**：
   - 全新 0 用户实例打开 `/` 自动进入 `/admin/setup`；初始化后清空站点数据的浏览器打开 `/` 自动进入 `/sign-in`；
   - 登录后自动进入或新建 NAS 工作区，成员页可直接邀请与管理成员，界面全程不出现“启用 AFFiNE Cloud / 同步到云端 / 购买 License”引导；
   - 手机 UA 访问 `/` 与 `/invite/:inviteId` 均返回统一主 Web 包且表单可正常操作；
   - 模拟浏览器存在历史 IndexedDB `local` 工作区时，可见“迁移到当前 NAS”入口并能成功迁移，无官方云话术。
2. **方案 B + 1A + 2A 无 SMTP 全闭环**：
   - 公开登录页无法注册未受邀的新邮箱（服务端与前端双重拦截）；
   - 管理员在 `/admin` 创建账号后可直接以密码登录；该用户在网页账号设置中可通过“当前密码 → 新密码”自助改密，改密后旧密码与旧会话失效、新密码可正常登录；无 SMTP 时“修改/验证邮箱”入口被隐藏或禁用；
   - 已有用户受邀（含 `@qq.com`/`@163.com` 邮箱，批量邀请不触发云端误封）→ 无 SMTP 不报错 → 被邀请人在站内通知接受 → 成为成员并可跨会话实时协同编辑；
   - 未注册用户凭 7 天有效期的指定邮箱邀请链接打开 `/invite/:inviteId` → 设昵称密码注册并自动加入工作区（再次访问该链接不能重复注册）；过期邀请链接被拒绝且拥有者可在成员页刷新生成新链接；普通成员不可读取他人 `inviteId`；
   - 未注册用户凭通用工作区邀请链接打开 `/invite/:inviteId` → 设密码注册并提交申请 → 拥有者在成员页批准 → 成为成员。
3. **彻底去官方云与资源本地化**：
   - 覆盖首次加载、登录、文档编辑、含中文 Typst 预览、HTML 代码块预览、成员邀请、账号改密、设置页及 `/admin`：浏览器网络记录与服务端出站监控中对 `*.affine.pro`、`*.affine.run`、Sentry、Google Analytics 的请求数为 **0**；
   - 中文 Typst 代码块正常渲染出非空含中文的 SVG；
   - HTML 代码块正常预览，且内嵌脚本尝试读取 `document.cookie` / `localStorage` 被浏览器沙箱拦截；
   - Web 与 `/admin` 无官方云商业/订阅/升级外链残留。
4. **既有能力不回退**：
   - 外链书签预览与图片代理路径未被破坏；
   - 个人 MCP、跨工作区实时权限、无限席位及多管理员既有测试全部通过。
