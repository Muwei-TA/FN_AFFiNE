use affine_core::access_control::{
  AccessContext, AccessGrant, AclFacts, AuthorizationRequest, Deployment, QuotaUsage, SeatOperationPlan,
  SeatReservationKind, SeatReviewFacts, SeatReviewRequest, TargetType, WorkspaceAction, WorkspaceRole, authorize,
  evaluate_workspace_quota, plan_seat_review_reservation, resolve_entitlements,
};

fn grant(deployment: Deployment) -> AccessGrant {
  resolve_entitlements(
    &AccessContext {
      deployment,
      target_type: TargetType::Workspace,
      workspace_id: Some("test"),
      now: chrono::Utc::now(),
      license_public_key: None,
    },
    &[],
  )
}

#[test]
fn self_hosted_admission_is_independent_of_the_billing_quantity() {
  for (deployment, unmetered) in [(Deployment::Cloud, false), (Deployment::SelfHosted, true)] {
    let grant = grant(deployment);
    let usage = QuotaUsage {
      charged_seats: 1000,
      storage_bytes: 0,
    };
    assert_eq!(
      evaluate_workspace_quota(&grant, usage).overcapacity_member_count == 0,
      unmetered
    );
    for reservation in [SeatReservationKind::EmailInvite, SeatReservationKind::ReviewLink] {
      let result = plan_seat_review_reservation(
        SeatReviewRequest {
          reservation,
          requested_seats: 1,
          collision: false,
          authority_allowed: true,
        },
        SeatReviewFacts {
          grant: grant.clone(),
          usage,
        },
      );
      assert_eq!(matches!(result, SeatOperationPlan::Mutate(_)), unmetered);
    }
  }
}

#[test]
fn self_hosted_admins_manage_members_and_only_the_owner_assigns_admins() {
  let grant = grant(Deployment::SelfHosted);
  for (role, manage_members, manage_admins) in [
    (WorkspaceRole::Owner, true, true),
    (WorkspaceRole::Admin, true, false),
    (WorkspaceRole::Member, false, false),
  ] {
    let decision = authorize(
      &AuthorizationRequest {
        workspace_actions: vec![
          WorkspaceAction::UsersManage.into(),
          WorkspaceAction::AdministratorsManage.into(),
        ],
        doc_actions: vec![],
      },
      &AclFacts {
        workspace_exists: true,
        assigned_workspace_role: Some(role),
        active_member: true,
        workspace_public: false,
        sharing_enabled: false,
        url_preview_enabled: false,
        docs: vec![],
      },
      &grant,
    );
    assert_eq!(decision.effective_workspace_role, Some(role));
    assert_eq!(decision.workspace[0].allowed, manage_members);
    assert_eq!(decision.workspace[1].allowed, manage_admins);
  }
}

#[test]
fn self_hosted_invites_allow_a_fresh_workspace_to_invite_a_batch() {
  use affine_core::{
    access_control::Plan,
    rate_limit::{
      ActorFacts, InviteAbuseFacts, InviteActivityFacts, InviteInput, InviteOperation, InvitePolicyConfig,
      InvitePolicyDecision, QuotaFacts, SourceFacts, TargetDomain, WorkspaceFacts, plan_invite,
    },
  };

  let now = chrono::Utc::now();
  let input = InviteInput {
    operation: InviteOperation::InviteMembers,
    actor_user_id: "owner".into(),
    workspace_id: "new-workspace".into(),
    target_count: 25,
    target_domains: vec![
      TargetDomain {
        domain: "qq.com".into(),
        count: 15,
      },
      TargetDomain {
        domain: "163.com".into(),
        count: 10,
      },
    ],
    source: Some(SourceFacts {
      trusted: true,
      ip: Some("192.0.2.123".into()),
      asn: None,
    }),
  };
  let actor = ActorFacts {
    email: "admin@nas.home.lan".into(),
    created_at: now,
    registered: true,
    email_verified: false,
    disabled: false,
    quota_plan: None,
  };
  let quota = QuotaFacts {
    plan: Plan::SelfHostedFree.into(),
    owner_user_id: Some(input.actor_user_id.clone()),
    uses_owner_quota: true,
    seat_limit: 1,
    member_count: 1,
    known: true,
    stale: false,
    stale_after: None,
  };
  for deployment in [Deployment::SelfHosted, Deployment::Cloud] {
    let plan = plan_invite(
      deployment,
      &input,
      &actor,
      &WorkspaceFacts { created_at: now },
      Some(&quota),
      &InviteActivityFacts::default(),
      &InviteAbuseFacts {
        valid: true,
        active_subjects: vec![],
      },
      &InvitePolicyConfig {
        new_account_action_delay_seconds: 0,
        subject_hash_salt: "test",
      },
      now,
    )
    .unwrap();
    if deployment == Deployment::SelfHosted {
      assert!(matches!(plan.decision, InvitePolicyDecision::Reserve));
      assert!(plan.persistence.is_none());
      assert!(plan.scopes.iter().all(|scope| scope.limit >= input.target_count));
    } else {
      assert!(matches!(plan.decision, InvitePolicyDecision::Deny { .. }));
      assert!(plan.persistence.is_some());
    }
  }
}
