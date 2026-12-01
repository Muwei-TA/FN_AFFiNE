use chrono::{DateTime, Utc};

use super::{FinancialRestriction, Provider, ProviderLifecycle, SubscriptionRecurring};
use crate::access_control::Plan;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum UserPlanFamily {
  Pro,
  Ai,
}

impl UserPlanFamily {
  pub const fn from_plan(plan: Plan) -> Option<Self> {
    match plan {
      Plan::Pro | Plan::LifetimePro => Some(Self::Pro),
      Plan::Ai => Some(Self::Ai),
      _ => None,
    }
  }

  pub const fn as_str(self) -> &'static str {
    match self {
      Self::Pro => "pro",
      Self::Ai => "ai",
    }
  }
}

#[derive(Clone, Copy, Debug)]
pub struct BillingRelationship {
  pub provider: Provider,
  pub lifecycle: ProviderLifecycle,
  pub period_end: Option<DateTime<Utc>>,
  pub canceled_at: Option<DateTime<Utc>>,
}

impl BillingRelationship {
  pub fn occupies(self, now: DateTime<Utc>) -> bool {
    match self.lifecycle {
      ProviderLifecycle::Active | ProviderLifecycle::Trialing => {
        self.period_end.is_none_or(|end| end > now) || self.canceled_at.is_none()
      }
      ProviderLifecycle::PastDue | ProviderLifecycle::InGracePeriod | ProviderLifecycle::InBillingRetry => true,
      ProviderLifecycle::Incomplete => self.provider == Provider::Stripe,
      _ => false,
    }
  }

  pub fn occupies_purchase(self, plan: Plan, restriction: FinancialRestriction, now: DateTime<Utc>) -> bool {
    (plan != Plan::LifetimePro || restriction != FinancialRestriction::Revoke) && self.occupies(now)
  }
}

#[derive(Clone, Copy, Debug)]
pub struct PurchaseRelationship {
  pub plan: Plan,
  pub recurring: SubscriptionRecurring,
  pub restriction: FinancialRestriction,
  pub billing: BillingRelationship,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PurchaseAdmission {
  Allowed,
  Existing(Provider),
  InProgress,
  NeedsVerification,
}

pub fn purchase_admission(
  family: UserPlanFamily,
  provider: Provider,
  recurring: SubscriptionRecurring,
  now: DateTime<Utc>,
  relationships: &[PurchaseRelationship],
  attempt: bool,
  binding_conflict: bool,
) -> PurchaseAdmission {
  let occupying = relationships.iter().filter(|relationship| {
    UserPlanFamily::from_plan(relationship.plan) == Some(family)
      && relationship
        .billing
        .occupies_purchase(relationship.plan, relationship.restriction, now)
  });
  let has_stripe = occupying
    .clone()
    .any(|relationship| relationship.billing.provider == Provider::Stripe);
  let has_revenuecat = occupying
    .clone()
    .any(|relationship| relationship.billing.provider == Provider::RevenueCat);
  if binding_conflict || (has_stripe && has_revenuecat) {
    return PurchaseAdmission::NeedsVerification;
  }
  let other = match provider {
    Provider::Stripe if has_revenuecat => Some(Provider::RevenueCat),
    Provider::RevenueCat if has_stripe => Some(Provider::Stripe),
    _ => None,
  };
  if let Some(other) = other {
    return PurchaseAdmission::Existing(other);
  }
  if attempt {
    return PurchaseAdmission::InProgress;
  }
  if occupying.clone().any(|relationship| {
    provider != Provider::Stripe
      || recurring != SubscriptionRecurring::Lifetime
      || relationship.recurring == SubscriptionRecurring::Lifetime
  }) {
    PurchaseAdmission::Existing(provider)
  } else {
    PurchaseAdmission::Allowed
  }
}
