mod admission;
mod financial;
mod projection;
mod rules;
mod types;

pub use admission::{BillingRelationship, PurchaseAdmission, PurchaseRelationship, UserPlanFamily, purchase_admission};
pub use financial::{
  decide_subscription, effective_financial_restriction, is_official_billing_email, merge_financial_fact,
};
pub use projection::{resolve_cloud_binding, select_cloud_source, settle_cloud_binding};
pub use rules::{
  AI_TRIAL_DAYS, REVENUECAT_PROVISIONAL_SECONDS, checkout_has_conflict, cloud_plan_family,
  normalize_provider_subscription, operation_failure_state, operation_result_allowed, operation_send_state,
  trial_eligible, validate_checkout, validate_subscription_mutation, validate_subscription_mutation_target,
};
pub use types::{
  BillingTarget, CheckoutExistingFact, CheckoutExistingStatus, CheckoutRuleError, CheckoutVariant,
  CloudSourceCandidate, CollectionPauseChange, FinancialFact, FinancialKind, FinancialRestriction, FinancialStatus,
  InvoiceFinancialFacts, InvoiceReason, NormalizedSubscription, OperationFailureState, OperationRuleError,
  OperationSendState, PaymentRuleError, Provider, ProviderEnvironment, ProviderLifecycle, ProviderNamespace,
  ProviderSubscriptionFacts, SubscriptionMutation, SubscriptionMutationError, SubscriptionRecurring,
};

#[cfg(test)]
#[path = "../tests/payment/tests.rs"]
mod tests;
