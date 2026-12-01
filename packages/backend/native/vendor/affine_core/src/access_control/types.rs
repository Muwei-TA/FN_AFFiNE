use chrono::{DateTime, Utc};

use super::LicenseError;

pub(crate) const MAX_SEAT_QUANTITY: i32 = 100_000;

const ONE_MB: i64 = 1024 * 1024;
const ONE_GB: i64 = 1024 * ONE_MB;
const ONE_DAY_SECONDS: i64 = 24 * 60 * 60;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Deployment {
  Cloud,
  SelfHosted,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TargetType {
  User,
  Workspace,
  Instance,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Plan {
  Free,
  Pro,
  LifetimePro,
  Ai,
  Team,
  SelfHostedFree,
  SelfHostedTeam,
}

impl Plan {
  pub fn parse(value: &str) -> Option<Self> {
    match value {
      "free" => Some(Self::Free),
      "pro" => Some(Self::Pro),
      "lifetime_pro" => Some(Self::LifetimePro),
      "ai" => Some(Self::Ai),
      "team" => Some(Self::Team),
      "selfhost_free" => Some(Self::SelfHostedFree),
      "selfhost_team" => Some(Self::SelfHostedTeam),
      _ => None,
    }
  }

  pub const fn as_str(self) -> &'static str {
    match self {
      Self::Free => "free",
      Self::Pro => "pro",
      Self::LifetimePro => "lifetime_pro",
      Self::Ai => "ai",
      Self::Team => "team",
      Self::SelfHostedFree => "selfhost_free",
      Self::SelfHostedTeam => "selfhost_team",
    }
  }

  pub(super) const fn priority(self) -> u8 {
    match self {
      Self::Team | Self::SelfHostedTeam => 4,
      Self::LifetimePro => 3,
      Self::Pro => 2,
      Self::Ai => 1,
      Self::Free | Self::SelfHostedFree => 0,
    }
  }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EntitlementSource {
  CloudSubscription,
  AdminGrant,
  SelfHostedLicense,
}

impl EntitlementSource {
  pub fn parse(value: &str) -> Option<Self> {
    match value {
      "cloud_subscription" => Some(Self::CloudSubscription),
      "admin_grant" => Some(Self::AdminGrant),
      "selfhost_license" => Some(Self::SelfHostedLicense),
      _ => None,
    }
  }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum EntitlementStatus {
  Active,
  Grace,
  Revoked,
  Expired,
}

impl EntitlementStatus {
  pub const fn as_str(self) -> &'static str {
    match self {
      Self::Active => "active",
      Self::Grace => "grace",
      Self::Revoked => "revoked",
      Self::Expired => "expired",
    }
  }

  pub fn parse(value: &str) -> Option<Self> {
    match value {
      "active" => Some(Self::Active),
      "grace" => Some(Self::Grace),
      _ => None,
    }
  }

  pub(super) const fn priority(self) -> u8 {
    match self {
      Self::Active => 2,
      Self::Grace => 1,
      Self::Revoked | Self::Expired => 0,
    }
  }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Rights {
  pub commercial: bool,
  pub copilot_byok: bool,
  pub unlimited_copilot: bool,
}

impl Rights {
  pub(super) const fn for_plan(plan: Plan) -> Self {
    Self {
      commercial: matches!(plan, Plan::Team | Plan::SelfHostedTeam),
      copilot_byok: matches!(
        plan,
        Plan::Pro | Plan::LifetimePro | Plan::Ai | Plan::Team | Plan::SelfHostedTeam
      ),
      unlimited_copilot: matches!(plan, Plan::Ai),
    }
  }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Limits {
  pub blob_limit: i64,
  pub storage_quota: i64,
  pub seat_limit: i32,
  pub seat_quota: Option<i64>,
  pub history_period: i64,
  pub copilot_action_limit: Option<i32>,
}

impl Limits {
  pub(super) fn for_plan(plan: Plan, quantity: Option<i32>) -> Self {
    let seats = quantity.unwrap_or(1);
    match plan {
      Plan::Pro => Self::fixed(100 * ONE_MB, 100 * ONE_GB, 10, 30, Some(10)),
      Plan::LifetimePro => Self::fixed(100 * ONE_MB, 1024 * ONE_GB, 10, 30, Some(10)),
      Plan::Ai | Plan::Free => Self::fixed(10 * ONE_MB, 10 * ONE_GB, 3, 7, Some(10)),
      Plan::Team | Plan::SelfHostedTeam => {
        let seat_quota = 20 * ONE_GB;
        Self {
          blob_limit: 500 * ONE_MB,
          storage_quota: i64::from(seats)
            .checked_mul(seat_quota)
            .and_then(|value| value.checked_add(100 * ONE_GB))
            .unwrap_or(i64::MAX),
          seat_limit: seats,
          seat_quota: Some(seat_quota),
          history_period: 30 * ONE_DAY_SECONDS,
          copilot_action_limit: None,
        }
      }
      Plan::SelfHostedFree => Self::fixed(100 * ONE_MB, 100 * ONE_GB, 10, 30, Some(10)),
    }
  }

  const fn fixed(
    blob_limit: i64,
    storage_quota: i64,
    seat_limit: i32,
    history_days: i64,
    copilot: Option<i32>,
  ) -> Self {
    Self {
      blob_limit,
      storage_quota,
      seat_limit,
      seat_quota: None,
      history_period: history_days * ONE_DAY_SECONDS,
      copilot_action_limit: copilot,
    }
  }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccessGrant {
  pub plan: Plan,
  pub rights: Rights,
  pub limits: Limits,
  pub quantity: Option<i32>,
  pub expires_at: Option<DateTime<Utc>>,
  pub diagnostics: Vec<AccessDiagnostic>,
}

impl AccessGrant {
  /// Self-hosted workspaces admit members independently of the billing quantity.
  pub fn unmetered_members(&self) -> bool {
    matches!(self.plan, Plan::SelfHostedFree | Plan::SelfHostedTeam)
  }

  pub fn supports_workspace_admins(&self) -> bool {
    self.unmetered_members() || self.rights.commercial
  }

  /// The existing GraphQL and realtime contracts expose a signed 32-bit integer.
  pub fn reported_member_limit(&self) -> i32 {
    if self.unmetered_members() {
      i32::MAX
    } else {
      self.limits.seat_limit
    }
  }

  pub(super) fn fallback(deployment: Deployment) -> Self {
    let plan = match deployment {
      Deployment::Cloud => Plan::Free,
      Deployment::SelfHosted => Plan::SelfHostedFree,
    };
    Self {
      plan,
      rights: Rights::default(),
      limits: Limits::for_plan(plan, None),
      quantity: None,
      expires_at: None,
      diagnostics: Vec::new(),
    }
  }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum AccessDiagnostic {
  InvalidSource,
  InvalidStatus,
  InvalidPlan,
  InvalidQuantity,
  IneligibleTarget,
  Inactive,
  InvalidLicense(LicenseError),
}

#[derive(Clone, Debug)]
pub struct AccessContext<'a> {
  pub deployment: Deployment,
  pub target_type: TargetType,
  pub workspace_id: Option<&'a str>,
  pub now: DateTime<Utc>,
  pub license_public_key: Option<&'a str>,
}

#[derive(Clone, Debug)]
pub struct EntitlementFact<'a> {
  pub source: &'a str,
  pub status: &'a str,
  pub plan: &'a str,
  pub quantity: Option<i32>,
  pub starts_at: Option<DateTime<Utc>>,
  pub expires_at: Option<DateTime<Utc>>,
  pub grace_until: Option<DateTime<Utc>>,
  pub signed_payload: Option<&'a [u8]>,
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum WorkspaceRole {
  External,
  Member,
  Admin,
  Owner,
}

impl WorkspaceRole {
  pub fn parse(value: &str) -> Option<Self> {
    match value {
      "external" => Some(Self::External),
      "member" => Some(Self::Member),
      "admin" => Some(Self::Admin),
      "owner" => Some(Self::Owner),
      _ => None,
    }
  }
  pub const fn as_str(self) -> &'static str {
    match self {
      Self::External => "external",
      Self::Member => "member",
      Self::Admin => "admin",
      Self::Owner => "owner",
    }
  }
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum DocRole {
  None,
  External,
  Reader,
  Commenter,
  Editor,
  Manager,
  Owner,
}

impl DocRole {
  pub fn parse(value: &str) -> Option<Self> {
    match value {
      "none" => Some(Self::None),
      "external" => Some(Self::External),
      "reader" => Some(Self::Reader),
      "commenter" => Some(Self::Commenter),
      "editor" => Some(Self::Editor),
      "manager" => Some(Self::Manager),
      "owner" => Some(Self::Owner),
      _ => None,
    }
  }
  pub const fn as_str(self) -> &'static str {
    match self {
      Self::None => "none",
      Self::External => "external",
      Self::Reader => "reader",
      Self::Commenter => "commenter",
      Self::Editor => "editor",
      Self::Manager => "manager",
      Self::Owner => "owner",
    }
  }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RequestedWorkspaceAction {
  Known(super::WorkspaceAction),
  Unknown(String),
}

impl RequestedWorkspaceAction {
  pub fn parse(value: &str) -> Self {
    super::WorkspaceAction::parse(value)
      .map(Self::Known)
      .unwrap_or_else(|| Self::Unknown(value.to_string()))
  }
  pub fn as_str(&self) -> &str {
    match self {
      Self::Known(value) => value.as_str(),
      Self::Unknown(value) => value,
    }
  }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RequestedDocAction {
  Known(super::DocAction),
  Unknown(String),
}

impl RequestedDocAction {
  pub fn parse(value: &str) -> Self {
    super::DocAction::parse(value)
      .map(Self::Known)
      .unwrap_or_else(|| Self::Unknown(value.to_string()))
  }
  pub fn as_str(&self) -> &str {
    match self {
      Self::Known(value) => value.as_str(),
      Self::Unknown(value) => value,
    }
  }
}

#[derive(Clone, Debug)]
pub struct DocAclFacts {
  pub doc_id: String,
  pub explicit_user_role: Option<DocRole>,
  pub member_default_role: Option<DocRole>,
  pub public_role: Option<DocRole>,
  pub visibility_public: bool,
  pub sharing_enabled: bool,
  pub preview_enabled: bool,
}

#[derive(Clone, Debug)]
pub struct AclFacts {
  pub workspace_exists: bool,
  pub assigned_workspace_role: Option<WorkspaceRole>,
  pub active_member: bool,
  pub workspace_public: bool,
  pub sharing_enabled: bool,
  pub url_preview_enabled: bool,
  pub docs: Vec<DocAclFacts>,
}

#[derive(Clone, Debug)]
pub struct AuthorizationRequest {
  pub workspace_actions: Vec<RequestedWorkspaceAction>,
  pub doc_actions: Vec<DocAuthorizationRequest>,
}

#[derive(Clone, Debug)]
pub struct DocAuthorizationRequest {
  pub doc_id: String,
  pub actions: Vec<RequestedDocAction>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DecisionSource {
  WorkspaceMember,
  WorkspacePolicy,
  WorkspacePreviewPolicy,
  InheritedWorkspaceRole,
  DocGrant,
  MemberDefaultPolicy,
  PublicPolicy,
  DocPreviewPolicy,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DenialReason {
  UnknownAction,
  WorkspaceNotFound,
  SharingDisabled,
  CommercialEntitlementRequired,
  ActiveMemberRequired,
  WorkspaceAdminRequired,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Decision {
  pub action: String,
  pub allowed: bool,
  pub source: Option<DecisionSource>,
  pub denial_reason: Option<DenialReason>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DocAuthorizationDecision {
  pub doc_id: String,
  pub effective_role: Option<DocRole>,
  pub preview: Option<super::DocPreviewDecision>,
  pub decisions: Vec<Decision>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuthorizationDecision {
  pub effective_workspace_role: Option<WorkspaceRole>,
  pub workspace_preview: Option<super::DocPreviewDecision>,
  pub workspace: Vec<Decision>,
  pub docs: Vec<DocAuthorizationDecision>,
}
