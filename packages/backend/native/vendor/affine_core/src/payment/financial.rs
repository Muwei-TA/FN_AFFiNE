use super::{FinancialFact, FinancialKind, FinancialRestriction, FinancialStatus};

pub fn is_official_billing_email(email: &str) -> bool {
  email.rsplit_once('@').is_some_and(|(local, domain)| {
    !local.is_empty()
      && !local.contains('@')
      && (domain.eq_ignore_ascii_case("toeverything.info") || domain.eq_ignore_ascii_case("affine.pro"))
  })
}

pub fn decide_subscription(
  source: super::ProviderSubscriptionFacts,
  facts: &[FinancialFact],
  billing_email: Option<&str>,
  now: chrono::DateTime<chrono::Utc>,
) -> Result<(super::NormalizedSubscription, FinancialRestriction), super::PaymentRuleError> {
  let pauses = source.collection_pauses.clone();
  let denied = source.gives_access == Some(false);
  let selfhost = source.plan == crate::access_control::Plan::SelfHostedTeam;
  let mut subscription = super::normalize_provider_subscription(source)?;
  let official = billing_email.is_some_and(is_official_billing_email);
  let restriction = facts
    .iter()
    .map(|fact| financial_restriction(*fact, official, &pauses))
    .max()
    .unwrap_or(FinancialRestriction::None);
  use crate::access_control::EntitlementStatus;
  if restriction == FinancialRestriction::Revoke {
    subscription.status = EntitlementStatus::Revoked;
  } else if restriction == FinancialRestriction::Suspend
    || denied
    || subscription.end.is_some_and(|end| end <= now)
    || subscription.grace_until.is_some_and(|end| end <= now)
    || (selfhost && subscription.status != EntitlementStatus::Active)
  {
    subscription.status = EntitlementStatus::Expired;
  }
  Ok((subscription, restriction))
}

fn financial_restriction(
  fact: FinancialFact,
  official: bool,
  pauses: &[super::CollectionPauseChange],
) -> FinancialRestriction {
  if fact.kind == FinancialKind::Invoice {
    let Some(invoice) = fact.invoice else {
      return FinancialRestriction::Revoke;
    };
    if official
      && (invoice.collection_adjustment || collection_paused_at(invoice.created_at, pauses))
      && matches!(
        fact.status,
        FinancialStatus::Open | FinancialStatus::Void | FinancialStatus::Uncollectible
      )
    {
      return FinancialRestriction::None;
    }
    if fact.status == FinancialStatus::Paid {
      if invoice.total.is_none() {
        return FinancialRestriction::Revoke;
      }
      let trial = invoice
        .trial_start
        .zip(invoice.trial_end)
        .is_some_and(|(start, end)| start <= invoice.created_at && invoice.created_at < end);
      match invoice.reason {
        super::InvoiceReason::Adjustment => {}
        super::InvoiceReason::SubscriptionCreate | super::InvoiceReason::SubscriptionCycle if trial => {}
        super::InvoiceReason::Unknown => return FinancialRestriction::Revoke,
        _ if invoice.total.is_none_or(|amount| amount <= 0)
          && !official
          && !(invoice.promotional_grant && invoice.total == Some(0)) =>
        {
          return FinancialRestriction::Revoke;
        }
        _ => {}
      }
    }
  }
  effective_financial_restriction(&[fact])
}

pub fn effective_financial_restriction(facts: &[FinancialFact]) -> FinancialRestriction {
  facts
    .iter()
    .map(|fact| match (fact.kind, fact.status) {
      (FinancialKind::Refund, FinancialStatus::Pending | FinancialStatus::Failed)
      | (FinancialKind::Dispute, FinancialStatus::Won)
      | (FinancialKind::Invoice, FinancialStatus::Pending | FinancialStatus::Open | FinancialStatus::Paid) => {
        FinancialRestriction::None
      }
      (FinancialKind::Dispute, FinancialStatus::Open) => FinancialRestriction::Suspend,
      (FinancialKind::Refund, FinancialStatus::Succeeded)
      | (FinancialKind::Dispute, FinancialStatus::Lost)
      | (FinancialKind::Invoice, FinancialStatus::Void | FinancialStatus::Uncollectible) => {
        FinancialRestriction::Revoke
      }
      _ => FinancialRestriction::Revoke,
    })
    .max()
    .unwrap_or(FinancialRestriction::None)
}

pub fn merge_financial_fact(
  stored: FinancialFact,
  stored_observed_at: chrono::DateTime<chrono::Utc>,
  mut incoming: FinancialFact,
  observed_at: chrono::DateTime<chrono::Utc>,
) -> Result<Option<FinancialFact>, super::PaymentRuleError> {
  if stored.kind != incoming.kind {
    return Err(super::PaymentRuleError::ConflictingFinancialFact);
  }
  if observed_at < stored_observed_at {
    return Ok(None);
  }
  if observed_at == stored_observed_at {
    if incoming != stored {
      return Err(super::PaymentRuleError::ConflictingFinancialFact);
    }
    return Ok(None);
  }
  if let (Some(stored_invoice), Some(incoming_invoice)) = (stored.invoice, incoming.invoice.as_mut()) {
    incoming_invoice.promotional_grant |= stored_invoice.promotional_grant;
    incoming_invoice.collection_adjustment |= stored_invoice.collection_adjustment;
  }
  Ok(Some(incoming))
}

fn collection_paused_at(at: chrono::DateTime<chrono::Utc>, changes: &[super::CollectionPauseChange]) -> bool {
  let Some(latest) = changes
    .iter()
    .filter(|change| change.occurred_at <= at)
    .max_by_key(|change| change.occurred_at)
  else {
    return false;
  };
  latest.occurred_at < at
    && latest.paused
    && latest.resumes_at.is_none_or(|end| at < end)
    && changes
      .iter()
      .filter(|change| change.occurred_at == latest.occurred_at)
      .count()
      == 1
}
