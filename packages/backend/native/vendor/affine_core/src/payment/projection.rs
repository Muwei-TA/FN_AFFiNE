use std::cmp::Ordering;

use chrono::{DateTime, Utc};

use super::{CloudSourceCandidate, FinancialRestriction, PaymentRuleError, ProviderLifecycle, cloud_plan_family};
use crate::access_control::{EntitlementStatus, Plan};

impl CloudSourceCandidate {
  pub fn identity(&self) -> (&str, &str) {
    (&self.provider_namespace, &self.subscription.source_id)
  }

  pub fn authorizes(&self, now: DateTime<Utc>) -> bool {
    self.restriction == FinancialRestriction::None
      && self.subscription.end.is_none_or(|end| end > now)
      && self.subscription.grace_until.is_none_or(|end| end > now)
      && matches!(
        self.subscription.status,
        EntitlementStatus::Active | EntitlementStatus::Grace
      )
  }

  pub fn occupies_or_authorizes(&self, now: DateTime<Utc>) -> bool {
    self.authorizes(now)
      || self
        .relationship
        .occupies_purchase(self.subscription.access.plan, self.restriction, now)
  }

  pub fn paid_ai_from(&self, trial_end: Option<DateTime<Utc>>, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    (self.subscription.access.plan == Plan::Ai
      && self.relationship.lifecycle == ProviderLifecycle::Active
      && self.subscription.status == EntitlementStatus::Active
      && self.authorizes(now))
    .then_some(trial_end.unwrap_or(now))
  }
}

pub fn resolve_cloud_binding<'a>(
  candidates: &'a [CloudSourceCandidate],
  bound: Option<(&str, &str)>,
  conflicted: bool,
  now: DateTime<Utc>,
) -> (Option<&'a CloudSourceCandidate>, bool) {
  let previous = candidates.iter().find(|candidate| Some(candidate.identity()) == bound);
  if conflicted {
    return (previous, true);
  }
  let mut current = candidates
    .iter()
    .filter(|candidate| candidate.occupies_or_authorizes(now));
  let provider = current.next().map(|candidate| candidate.subscription.provider);
  if current.any(|candidate| Some(candidate.subscription.provider) != provider) {
    return (
      previous.filter(|candidate| candidate.authorizes(now) && candidate.starts_at.is_none_or(|start| start <= now)),
      true,
    );
  }
  let next = select_cloud_source(candidates, now).or_else(|| {
    previous
      .filter(|candidate| candidate.occupies_or_authorizes(now))
      .or_else(|| {
        candidates
          .iter()
          .filter(|candidate| candidate.occupies_or_authorizes(now))
          .max_by(|left, right| compare_candidates(left, right))
      })
  });
  (next, false)
}

pub fn settle_cloud_binding(
  candidates: &[CloudSourceCandidate],
  now: DateTime<Utc>,
) -> Result<Option<&CloudSourceCandidate>, PaymentRuleError> {
  let mut remaining = candidates
    .iter()
    .filter(|candidate| candidate.occupies_or_authorizes(now));
  let bound = remaining.next();
  if remaining.next().is_some() {
    return Err(PaymentRuleError::MultipleLiveSources);
  }
  Ok(bound)
}

pub fn select_cloud_source(
  candidates: &[CloudSourceCandidate],
  now: chrono::DateTime<chrono::Utc>,
) -> Option<&CloudSourceCandidate> {
  let first = candidates.first()?;
  if candidates.iter().any(|candidate| {
    candidate.target_id != first.target_id
      || candidate.subscription.target_type != first.subscription.target_type
      || cloud_plan_family(candidate.subscription.access.plan) != cloud_plan_family(first.subscription.access.plan)
  }) {
    return None;
  }
  candidates
    .iter()
    .filter(|candidate| candidate.authorizes(now))
    .max_by(|left, right| compare_candidates(left, right))
}

fn compare_candidates(left: &CloudSourceCandidate, right: &CloudSourceCandidate) -> Ordering {
  let rank = |candidate: &CloudSourceCandidate| {
    let subscription = &candidate.subscription;
    (
      match subscription.status {
        EntitlementStatus::Active => 2,
        EntitlementStatus::Grace => 1,
        EntitlementStatus::Revoked | EntitlementStatus::Expired => 0,
      },
      plan_rank(subscription.access.plan),
      subscription.end,
    )
  };
  rank(left)
    .cmp(&rank(right))
    .then_with(|| right.provider_namespace.cmp(&left.provider_namespace))
    .then_with(|| right.subscription.source_id.cmp(&left.subscription.source_id))
}

const fn plan_rank(plan: Plan) -> u8 {
  match plan {
    Plan::Team | Plan::SelfHostedTeam => 4,
    Plan::LifetimePro => 3,
    Plan::Pro => 2,
    Plan::Ai => 1,
    Plan::Free | Plan::SelfHostedFree => 0,
  }
}
