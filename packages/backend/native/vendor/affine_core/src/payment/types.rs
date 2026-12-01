use chrono::{DateTime, Utc};

use crate::access_control::{EntitlementInputError, EntitlementStatus, Plan, PlanAccess, TargetType};

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
  Stripe,
  RevenueCat,
}

impl Provider {
  pub const fn as_str(self) -> &'static str {
    match self {
      Self::Stripe => "stripe",
      Self::RevenueCat => "revenuecat",
    }
  }

  pub fn parse(value: &str) -> Option<Self> {
    match value {
      "stripe" => Some(Self::Stripe),
      "revenuecat" => Some(Self::RevenueCat),
      _ => None,
    }
  }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderEnvironment {
  Test,
  Live,
  Sandbox,
  Production,
}

impl ProviderEnvironment {
  pub const fn as_str(self) -> &'static str {
    match self {
      Self::Test => "test",
      Self::Live => "live",
      Self::Sandbox => "sandbox",
      Self::Production => "production",
    }
  }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProviderNamespace {
  pub provider: Provider,
  pub environment: ProviderEnvironment,
  pub account: String,
}

impl ProviderNamespace {
  pub fn canonical_key(&self) -> Result<String, PaymentRuleError> {
    let account = self.account.trim();
    if account.is_empty() || account != self.account {
      return Err(PaymentRuleError::MissingProviderIdentity);
    }
    let environment_matches = matches!(
      (self.provider, self.environment),
      (Provider::Stripe, ProviderEnvironment::Test | ProviderEnvironment::Live)
        | (
          Provider::RevenueCat,
          ProviderEnvironment::Sandbox | ProviderEnvironment::Production
        )
    );
    if !environment_matches {
      return Err(PaymentRuleError::InvalidProviderEnvironment);
    }
    Ok(format!(
      "payment:v1:{}:{}:{}:{}",
      self.provider.as_str(),
      self.environment.as_str(),
      account.len(),
      account
    ))
  }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SubscriptionRecurring {
  Monthly,
  Yearly,
  Lifetime,
}

impl SubscriptionRecurring {
  pub const fn as_str(self) -> &'static str {
    match self {
      Self::Monthly => "monthly",
      Self::Yearly => "yearly",
      Self::Lifetime => "lifetime",
    }
  }

  pub fn parse(value: &str) -> Option<Self> {
    match value {
      "monthly" => Some(Self::Monthly),
      "yearly" => Some(Self::Yearly),
      "lifetime" => Some(Self::Lifetime),
      _ => None,
    }
  }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProviderLifecycle {
  Active,
  Trialing,
  PastDue,
  Canceled,
  Unpaid,
  Incomplete,
  Paused,
  IncompleteExpired,
  Expired,
  InGracePeriod,
  InBillingRetry,
  Unknown,
}

impl ProviderLifecycle {
  pub const fn as_str(self) -> &'static str {
    match self {
      Self::Active => "active",
      Self::Trialing => "trialing",
      Self::PastDue => "past_due",
      Self::Canceled => "canceled",
      Self::Unpaid => "unpaid",
      Self::Incomplete => "incomplete",
      Self::Paused => "paused",
      Self::IncompleteExpired => "incomplete_expired",
      Self::Expired => "expired",
      Self::InGracePeriod => "in_grace_period",
      Self::InBillingRetry => "in_billing_retry",
      Self::Unknown => "unknown",
    }
  }

  pub fn parse(value: &str) -> Option<Self> {
    match value {
      "active" => Some(Self::Active),
      "trialing" => Some(Self::Trialing),
      "past_due" => Some(Self::PastDue),
      "canceled" => Some(Self::Canceled),
      "unpaid" => Some(Self::Unpaid),
      "incomplete" => Some(Self::Incomplete),
      "paused" => Some(Self::Paused),
      "incomplete_expired" => Some(Self::IncompleteExpired),
      "expired" => Some(Self::Expired),
      "in_grace_period" => Some(Self::InGracePeriod),
      "in_billing_retry" => Some(Self::InBillingRetry),
      "unknown" => Some(Self::Unknown),
      _ => None,
    }
  }
}

#[derive(Clone, Debug)]
pub struct ProviderSubscriptionFacts {
  pub collection_pauses: Vec<CollectionPauseChange>,
  pub provider: Provider,
  pub source_id: String,
  pub plan: Plan,
  pub recurring: SubscriptionRecurring,
  pub lifecycle: ProviderLifecycle,
  pub gives_access: Option<bool>,
  pub quantity: Option<f64>,
  pub trial_end: Option<DateTime<Utc>>,
  pub end: Option<DateTime<Utc>>,
  pub will_renew: Option<bool>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NormalizedSubscription {
  pub provider: Provider,
  pub source_id: String,
  pub target_type: TargetType,
  pub access: PlanAccess,
  pub status: EntitlementStatus,
  pub grace_until: Option<DateTime<Utc>>,
  pub end: Option<DateTime<Utc>>,
  pub will_renew: Option<bool>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FinancialKind {
  Refund,
  Dispute,
  Invoice,
}

impl FinancialKind {
  pub const fn as_str(self) -> &'static str {
    match self {
      Self::Refund => "refund",
      Self::Dispute => "dispute",
      Self::Invoice => "invoice",
    }
  }

  pub fn parse(value: &str) -> Option<Self> {
    match value {
      "refund" => Some(Self::Refund),
      "dispute" => Some(Self::Dispute),
      "invoice" => Some(Self::Invoice),
      _ => None,
    }
  }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FinancialStatus {
  Pending,
  Failed,
  Succeeded,
  Open,
  Won,
  Lost,
  Paid,
  Void,
  Uncollectible,
}

impl FinancialStatus {
  pub const fn as_str(self) -> &'static str {
    match self {
      Self::Pending => "pending",
      Self::Failed => "failed",
      Self::Succeeded => "succeeded",
      Self::Open => "open",
      Self::Won => "won",
      Self::Lost => "lost",
      Self::Paid => "paid",
      Self::Void => "void",
      Self::Uncollectible => "uncollectible",
    }
  }

  pub fn parse(value: &str) -> Option<Self> {
    match value {
      "pending" => Some(Self::Pending),
      "failed" => Some(Self::Failed),
      "succeeded" => Some(Self::Succeeded),
      "open" => Some(Self::Open),
      "won" => Some(Self::Won),
      "lost" => Some(Self::Lost),
      "paid" => Some(Self::Paid),
      "void" => Some(Self::Void),
      "uncollectible" => Some(Self::Uncollectible),
      _ => None,
    }
  }
}

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum FinancialRestriction {
  None,
  Suspend,
  Revoke,
}

impl FinancialRestriction {
  pub fn parse(value: &str) -> Option<Self> {
    match value {
      "none" => Some(Self::None),
      "suspend" => Some(Self::Suspend),
      "revoke" => Some(Self::Revoke),
      _ => None,
    }
  }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CollectionPauseChange {
  pub occurred_at: DateTime<Utc>,
  pub paused: bool,
  pub resumes_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InvoiceReason {
  OneTime,
  SubscriptionCreate,
  SubscriptionCycle,
  Adjustment,
  Unknown,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvoiceFinancialFacts {
  #[serde(default)]
  pub promotional_grant: bool,
  #[serde(default)]
  pub collection_adjustment: bool,
  pub total: Option<i64>,
  pub reason: InvoiceReason,
  pub created_at: DateTime<Utc>,
  pub trial_start: Option<DateTime<Utc>>,
  pub trial_end: Option<DateTime<Utc>>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct FinancialFact {
  pub invoice: Option<InvoiceFinancialFacts>,
  pub kind: FinancialKind,
  pub status: FinancialStatus,
}

#[derive(Clone, Debug)]
pub struct CloudSourceCandidate {
  pub provider_namespace: String,
  pub target_id: String,
  pub subscription: NormalizedSubscription,
  pub starts_at: Option<DateTime<Utc>>,
  pub restriction: FinancialRestriction,
  pub relationship: super::BillingRelationship,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PaymentRuleError {
  ConflictingFinancialFact,
  InvalidEntitlement(EntitlementInputError),
  InvalidProviderEnvironment,
  InvalidProviderLifecycle,
  InvalidProviderPlan,
  InvalidProviderRecurring,
  MissingAccessDecision,
  MissingProviderIdentity,
  MissingPeriodEnd,
  MultipleLiveSources,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum BillingTarget {
  User,
  Workspace,
  Instance,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CheckoutVariant {
  Onetime,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CheckoutExistingStatus {
  Provider(ProviderLifecycle),
  Entitlement(EntitlementStatus),
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CheckoutExistingFact {
  pub plan: Plan,
  pub recurring: Option<SubscriptionRecurring>,
  pub status: CheckoutExistingStatus,
  pub period_end: Option<DateTime<Utc>>,
  pub grace_until: Option<DateTime<Utc>>,
  pub expires_at: Option<DateTime<Utc>>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SubscriptionMutation {
  Cancel,
  Resume,
  ChangeRecurring(SubscriptionRecurring),
  ChangeQuantity(u32),
}

impl SubscriptionMutation {
  pub const fn as_str(self) -> &'static str {
    match self {
      Self::Cancel => "cancel",
      Self::Resume => "resume",
      Self::ChangeRecurring(_) => "update_recurring",
      Self::ChangeQuantity(_) => "update_quantity",
    }
  }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CheckoutRuleError;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SubscriptionMutationError {
  InvalidTarget,
  Lifetime,
  AlreadyCanceled,
  NotCanceled,
  SameRecurring,
  InvalidRecurring,
  InvalidQuantity,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OperationFailureState {
  Pending,
  Rejected,
  Blocked,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OperationSendState {
  Send,
  Block,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum OperationRuleError {
  StepOutOfOrder,
  StepNotSent,
  ResultChanged,
}
