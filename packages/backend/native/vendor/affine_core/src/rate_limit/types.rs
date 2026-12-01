use chrono::{DateTime, Utc};
use serde_json::Value;
use thiserror::Error;

use crate::access_control::Plan;

pub(super) const MAIL_DELIVERY_PURPOSE: &str = "mail_delivery";
pub(super) const WORKSPACE_INVITE_PURPOSE: &str = "workspace_invite";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RateLimitScope {
  pub scope_key: String,
  pub window_seconds: i32,
  pub bucket_seconds: i64,
  pub limit: i32,
  pub requested: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MailClass {
  Auth,
  WorkspaceInvitation,
  CollaborationNotice,
  WorkspaceLifecycle,
  BillingLicense,
}

impl MailClass {
  pub const fn as_str(self) -> &'static str {
    match self {
      Self::Auth => "auth",
      Self::WorkspaceInvitation => "workspace_invitation",
      Self::CollaborationNotice => "collaboration_notice",
      Self::WorkspaceLifecycle => "workspace_lifecycle",
      Self::BillingLicense => "billing_license",
    }
  }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct SourceFacts {
  pub trusted: bool,
  pub ip: Option<String>,
  pub asn: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MailMetadata {
  pub actor_user_id: Option<String>,
  pub workspace_id: Option<String>,
  pub abuse_subject_key: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MailInput {
  pub mail_name: String,
  pub recipient_email: String,
  pub metadata: MailMetadata,
  pub source: Option<SourceFacts>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MailPolicyPlan {
  pub class: MailClass,
  pub purpose: &'static str,
  pub scopes: Vec<RateLimitScope>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InvitePlan {
  plan: Plan,
}

impl InvitePlan {
  pub(super) const fn is_paid_team(self) -> bool {
    matches!(self.plan, Plan::Team | Plan::SelfHostedTeam)
  }

  pub(super) const fn is_team(self) -> bool {
    matches!(self.plan, Plan::Team | Plan::SelfHostedTeam)
  }

  pub(super) const fn is_pro(self) -> bool {
    matches!(self.plan, Plan::Pro | Plan::LifetimePro)
  }

  pub(super) const fn uses_team_ceiling(self) -> bool {
    self.is_paid_team()
  }

  pub(super) const fn exempts_individual_delay(self) -> bool {
    matches!(self.plan, Plan::Pro | Plan::LifetimePro | Plan::Ai)
  }

  pub(super) const fn exempts_workspace_delay(self) -> bool {
    self.exempts_individual_delay() || self.is_paid_team()
  }
}

impl From<Plan> for InvitePlan {
  fn from(plan: Plan) -> Self {
    Self { plan }
  }
}

#[derive(Clone, Debug)]
pub struct InvitePolicyConfig<'a> {
  pub new_account_action_delay_seconds: i64,
  pub subject_hash_salt: &'a str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TargetDomain {
  pub domain: String,
  pub count: i32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InviteInput {
  pub operation: InviteOperation,
  pub actor_user_id: String,
  pub workspace_id: String,
  pub target_count: i32,
  pub target_domains: Vec<TargetDomain>,
  pub source: Option<SourceFacts>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InviteOperation {
  InviteMembers,
  CreateInviteLink,
}

#[derive(Clone, Debug)]
pub struct ActorFacts {
  pub email: String,
  pub created_at: DateTime<Utc>,
  pub registered: bool,
  pub email_verified: bool,
  pub disabled: bool,
  pub quota_plan: Option<InvitePlan>,
}

#[derive(Clone, Debug)]
pub struct QuotaFacts {
  pub plan: InvitePlan,
  pub owner_user_id: Option<String>,
  pub uses_owner_quota: bool,
  pub seat_limit: i32,
  pub member_count: i32,
  pub known: bool,
  pub stale: bool,
  pub stale_after: Option<DateTime<Utc>>,
}

#[derive(Clone, Debug)]
pub struct WorkspaceFacts {
  pub created_at: DateTime<Utc>,
}

#[derive(Clone, Debug, Default)]
pub struct InviteActivityFacts {
  pub actor_created_7d: i32,
  pub actor_accepted_7d: i32,
  pub workspace_pending: i32,
  pub workspace_created_7d: i32,
  pub workspace_accepted_7d: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InviteAbuseAction {
  QuarantineActor,
  BanActor,
  QuarantineWorkspace,
  QuarantineSourceCohort,
}

impl InviteAbuseAction {
  pub const fn as_str(self) -> &'static str {
    match self {
      Self::QuarantineActor => "quarantine_actor",
      Self::BanActor => "ban_actor",
      Self::QuarantineWorkspace => "quarantine_workspace",
      Self::QuarantineSourceCohort => "quarantine_source_cohort",
    }
  }

  pub(super) fn from_persisted(value: &str) -> Option<Self> {
    match value {
      "quarantine_actor" => Some(Self::QuarantineActor),
      "ban_actor" => Some(Self::BanActor),
      "quarantine_workspace" => Some(Self::QuarantineWorkspace),
      "quarantine_source_cohort" => Some(Self::QuarantineSourceCohort),
      _ => None,
    }
  }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InviteAbuseReason {
  UnverifiedHighRiskDomainBurst,
  WorkspaceHighRiskDomainBurst,
  SourceHighRiskDomainBurst,
  HighRiskDomainBurst,
}

impl InviteAbuseReason {
  pub const fn as_str(self) -> &'static str {
    match self {
      Self::UnverifiedHighRiskDomainBurst => "unverified_high_risk_domain_burst",
      Self::WorkspaceHighRiskDomainBurst => "workspace_high_risk_domain_burst",
      Self::SourceHighRiskDomainBurst => "source_high_risk_domain_burst",
      Self::HighRiskDomainBurst => "high_risk_domain_burst",
    }
  }

  pub(super) fn from_persisted(value: &str) -> Option<Self> {
    match value {
      "unverified_high_risk_domain_burst" => Some(Self::UnverifiedHighRiskDomainBurst),
      "workspace_high_risk_domain_burst" => Some(Self::WorkspaceHighRiskDomainBurst),
      "source_high_risk_domain_burst" => Some(Self::SourceHighRiskDomainBurst),
      "high_risk_domain_burst" => Some(Self::HighRiskDomainBurst),
      _ => None,
    }
  }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InviteAbuseSubjectKind {
  ActorEmail,
  Workspace,
  SourcePrefixDomain,
}

impl InviteAbuseSubjectKind {
  pub const fn as_str(self) -> &'static str {
    match self {
      Self::ActorEmail => "actor_email",
      Self::Workspace => "workspace",
      Self::SourcePrefixDomain => "source_prefix_domain",
    }
  }

  pub(super) fn from_persisted(value: &str) -> Option<Self> {
    match value {
      "actor_email" => Some(Self::ActorEmail),
      "workspace" => Some(Self::Workspace),
      "source_prefix_domain" => Some(Self::SourcePrefixDomain),
      _ => None,
    }
  }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum InviteAbuseStatus {
  Quarantined,
  Banned,
}

impl InviteAbuseStatus {
  pub const fn as_str(self) -> &'static str {
    match self {
      Self::Quarantined => "quarantined",
      Self::Banned => "banned",
    }
  }

  pub(super) fn from_persisted(value: &str) -> Option<Self> {
    match value {
      "quarantined" => Some(Self::Quarantined),
      "banned" => Some(Self::Banned),
      _ => None,
    }
  }
}

pub(super) const fn invite_abuse_status(
  kind: InviteAbuseSubjectKind,
  action: InviteAbuseAction,
  reason: InviteAbuseReason,
) -> Option<InviteAbuseStatus> {
  match (kind, action, reason) {
    (
      InviteAbuseSubjectKind::ActorEmail,
      InviteAbuseAction::QuarantineActor,
      InviteAbuseReason::UnverifiedHighRiskDomainBurst | InviteAbuseReason::HighRiskDomainBurst,
    )
    | (
      InviteAbuseSubjectKind::Workspace,
      InviteAbuseAction::QuarantineWorkspace,
      InviteAbuseReason::WorkspaceHighRiskDomainBurst,
    )
    | (
      InviteAbuseSubjectKind::SourcePrefixDomain,
      InviteAbuseAction::QuarantineSourceCohort,
      InviteAbuseReason::SourceHighRiskDomainBurst,
    ) => Some(InviteAbuseStatus::Quarantined),
    (InviteAbuseSubjectKind::ActorEmail, InviteAbuseAction::BanActor, InviteAbuseReason::HighRiskDomainBurst) => {
      Some(InviteAbuseStatus::Banned)
    }
    _ => None,
  }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InviteAbuseSubject {
  pub kind: InviteAbuseSubjectKind,
  pub key: String,
  pub status: InviteAbuseStatus,
}

#[derive(Clone, Debug)]
pub struct InviteAbuseFacts {
  pub valid: bool,
  pub active_subjects: Vec<InviteAbuseSubject>,
}

impl Default for InviteAbuseFacts {
  fn default() -> Self {
    Self {
      valid: true,
      active_subjects: Vec::new(),
    }
  }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InviteEvidencePlan {
  pub actor_email_hash: String,
  pub actor_domain: String,
  pub source_prefix_hash: Option<String>,
  pub source_asn: Option<i64>,
  pub target_domains: Vec<TargetDomain>,
  pub requested: i32,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InviteAbusePersistencePlan {
  pub reason: InviteAbuseReason,
  pub action: InviteAbuseAction,
  pub subject: InviteAbuseSubject,
  pub subject_user_id: Option<String>,
  pub evidence: InviteEvidencePlan,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PersistedInviteAbuseRecord {
  pub subject_key: String,
  pub subject_kind: String,
  pub subject_status: String,
  pub subject_action: Option<String>,
  pub subject_reason: Option<String>,
  pub subject_user_id: Option<String>,
  pub subject_actor_email_hash: Option<String>,
  pub subject_email_domain: Option<String>,
  pub evidence_subject_key: Option<String>,
  pub evidence_workspace_id: Option<String>,
  pub evidence_user_id: Option<String>,
  pub evidence_actor_email_hash: Option<String>,
  pub evidence_source_prefix_hash: Option<String>,
  pub evidence_source_asn: Option<i64>,
  pub evidence_target_domains: Option<Value>,
  pub evidence_counters: Option<Value>,
  pub evidence_action: Option<String>,
  pub evidence_reason: Option<String>,
  pub action_action: Option<String>,
}

#[derive(Clone, Debug, Error, PartialEq, Eq)]
pub enum PersistedInviteAbuseError {
  #[error("persisted invite abuse record is missing {0}")]
  Missing(&'static str),
  #[error("persisted invite abuse record has invalid {0}")]
  Invalid(&'static str),
  #[error("persisted invite abuse record has inconsistent {0}")]
  Inconsistent(&'static str),
  #[error("persisted invite abuse counter overflow")]
  CounterOverflow,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RateLimitDenialReason {
  AbuseSubject,
  AbuseWorkspace,
  AbuseSourceCohort,
  QuotaStateUnavailable,
  QuotaProjectionStale,
  NewAccountActionDelay,
  QuotaSubject,
  MailClass,
  UnmappedMailName,
  InvalidEmail,
  PolicyStateInvalid,
  UnverifiedHighRiskDomainBurst,
  WorkspaceHighRiskDomainBurst,
  SourceHighRiskDomainBurst,
  HighRiskDomainBurst,
}

impl RateLimitDenialReason {
  pub const fn as_str(self) -> &'static str {
    match self {
      Self::AbuseSubject => "abuse_subject",
      Self::AbuseWorkspace => "abuse_workspace",
      Self::AbuseSourceCohort => "abuse_source_cohort",
      Self::QuotaStateUnavailable => "quota_state_unavailable",
      Self::QuotaProjectionStale => "quota_projection_stale",
      Self::NewAccountActionDelay => "new_account_action_delay",
      Self::QuotaSubject => "quota_subject",
      Self::MailClass => "mail_class",
      Self::UnmappedMailName => "unmapped_mail_name",
      Self::InvalidEmail => "invalid_email",
      Self::PolicyStateInvalid => "policy_state_invalid",
      Self::UnverifiedHighRiskDomainBurst => "unverified_high_risk_domain_burst",
      Self::WorkspaceHighRiskDomainBurst => "workspace_high_risk_domain_burst",
      Self::SourceHighRiskDomainBurst => "source_high_risk_domain_burst",
      Self::HighRiskDomainBurst => "high_risk_domain_burst",
    }
  }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InvitePolicyDecision {
  Allow,
  Reserve,
  Deny {
    reason: RateLimitDenialReason,
    scope_key: Option<String>,
    retry_after_seconds: Option<i32>,
  },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InvitePolicyPlan {
  pub decision: InvitePolicyDecision,
  pub purpose: &'static str,
  pub scopes: Vec<RateLimitScope>,
  pub persistence: Option<InviteAbusePersistencePlan>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InviteCommitUsage {
  pub target_count: i32,
  pub target_domains: Vec<TargetDomain>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InviteCommitPlan {
  pub scope_usage: Vec<i32>,
}

#[derive(Clone, Debug, Error, PartialEq, Eq)]
pub enum RateLimitPolicyError {
  #[error("unmapped mail name")]
  UnmappedMailName,
  #[error("invalid email address")]
  InvalidEmail,
  #[error("invite subject hash salt is required")]
  MissingSubjectHashSalt,
  #[error("target_count must be positive")]
  InvalidTargetCount,
  #[error("rate-limit count must not be negative")]
  NegativeCount,
  #[error("rate-limit arithmetic overflow")]
  ArithmeticOverflow,
  #[error("target domain counts must equal target_count")]
  InconsistentTargetCount,
  #[error("unknown invite quota scope identity")]
  InvalidScopeIdentity,
}
