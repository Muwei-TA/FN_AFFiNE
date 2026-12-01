use sqlx::{PgPool, Row};
use uuid::Uuid;

use super::{
  RuntimeError, RuntimeResult, decision_time, issuance, lock_user,
  login::{canonical_email, lock_email},
  security,
  types::{InviteSignupResult, SessionIssueInput, SignupInvitation},
};
use crate::runtime::{
  BackendRuntimeConfig, Deployment,
  backend_runtime::strict_quota::{activate_seat, lock_workspace_for_seat, reserve_review_seat},
  types::{RuntimeSeatActivationInput, RuntimeSeatReviewInput},
};

pub(super) async fn complete(
  pool: &PgPool,
  config: &BackendRuntimeConfig,
  email: &str,
  name: &str,
  password: &str,
  invitation: SignupInvitation,
  issue: SessionIssueInput,
) -> RuntimeResult<(InviteSignupResult, Vec<String>)> {
  if config.deployment != Deployment::SelfHosted {
    return Err(RuntimeError::invalid_state("sign_up_forbidden"));
  }
  let email = canonical_email(email)?.to_ascii_lowercase();
  let password_hash = security::hash_password(password).await?;
  let workspace_id = invitation.workspace_id().to_string();
  let mut tx = pool
    .begin()
    .await
    .map_err(|error| RuntimeError::database("begin invite signup", error))?;
  lock_email(&mut tx, &email).await?;
  let users: Vec<String> = sqlx::query_scalar("SELECT id FROM users WHERE lower(email)=$1 LIMIT 2")
    .bind(&email)
    .fetch_all(&mut *tx)
    .await
    .map_err(|error| RuntimeError::database("find invite signup user", error))?;
  let (user_id, created) = match users.as_slice() {
    [] => {
      let id = Uuid::new_v4().to_string();
      sqlx::query("INSERT INTO users(id,name,email,registered,created_at) VALUES($1,$2,$3,false,clock_timestamp())")
        .bind(&id)
        .bind(name)
        .bind(&email)
        .execute(&mut *tx)
        .await
        .map_err(|error| RuntimeError::database("create invite signup user", error))?;
      (id, true)
    }
    [id] if matches!(&invitation, SignupInvitation::Email { .. }) => (id.clone(), false),
    _ => return Err(RuntimeError::invalid_state("email_already_used")),
  };
  let owner_id = lock_workspace_for_seat(&mut tx, &workspace_id, &user_id).await?;
  let account =
    sqlx::query("SELECT email, registered, disabled, password IS NOT NULL AS has_password FROM users WHERE id=$1")
      .bind(&user_id)
      .fetch_one(&mut *tx)
      .await
      .map_err(|error| RuntimeError::database("read invite signup user", error))?;
  if account.get::<bool, _>("registered")
    || account.get::<bool, _>("disabled")
    || account.get::<bool, _>("has_password")
    || !email.eq_ignore_ascii_case(account.get::<&str, _>("email"))
  {
    return Err(RuntimeError::invalid_state("email_already_used"));
  }

  // Complete membership admission, account registration and session issuance in one transaction.
  let invitation_id = match &invitation {
    SignupInvitation::Email { invite_id, .. } => {
      activate_seat(
        &mut tx,
        config.deployment,
        owner_id,
        &RuntimeSeatActivationInput {
          link: None,
          workspace_id: workspace_id.clone(),
          actor_user_id: user_id.clone(),
          target_user_id: user_id.clone(),
          require_manage_permission: false,
          invitation_id: Some(invite_id.clone()),
        },
        false,
        Some(&email),
      )
      .await?;
      invite_id.clone()
    }
    SignupInvitation::Link { inviter_user_id, .. } => {
      let inviter_user_id = sqlx::query_scalar("SELECT id FROM users WHERE id=$1")
        .bind(inviter_user_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|error| RuntimeError::database("find invite link creator", error))?
        .unwrap_or_else(|| owner_id.clone());
      reserve_review_seat(
        &mut tx,
        config.deployment,
        owner_id,
        &RuntimeSeatReviewInput {
          link: None,
          workspace_id,
          target_user_id: user_id.clone(),
          inviter_user_id,
        },
      )
      .await?
      .ok_or_else(|| RuntimeError::invalid_state("seat_limit"))?
    }
  };
  let now = decision_time(&mut tx).await?;
  let mut changed_workspaces = Vec::new();
  if !created {
    // The user lock also serializes seat reservations for this placeholder.
    sqlx::query(
      "UPDATE workspace_invitations SET status='revoked',updated_at=clock_timestamp() \
       WHERE invitee_user_id=$1 AND workspace_id<>$2 AND status IN ('pending','waiting_review','waiting_seat')",
    )
    .bind(&user_id)
    .bind(invitation.workspace_id())
    .execute(&mut *tx)
    .await
    .map_err(|error| RuntimeError::database("revoke other placeholder invitations", error))?;
    sqlx::query("DELETE FROM notifications WHERE user_id=$1 AND type='Invitation' AND body->>'workspaceId'<>$2")
      .bind(&user_id)
      .bind(invitation.workspace_id())
      .execute(&mut *tx)
      .await
      .map_err(|error| RuntimeError::database("remove other placeholder invitations from inbox", error))?;
    // The doc_grants DELETE trigger advances the affected workspaces' sync permission generation.
    changed_workspaces = sqlx::query_scalar(
      r#"WITH removed AS (
           DELETE FROM doc_grants WHERE principal_type='user' AND principal_id=$1 AND workspace_id<>$2 RETURNING workspace_id
         ) SELECT DISTINCT workspace_id FROM removed"#,
    )
    .bind(&user_id)
    .bind(invitation.workspace_id())
    .fetch_all(&mut *tx)
    .await
    .map_err(|error| RuntimeError::database("remove other placeholder doc grants", error))?;
    security::apply_locked(&mut tx, &user_id, "invite_signup", Some(&password_hash), None, now).await?;
  }
  sqlx::query("UPDATE users SET name=$2,password=$3,registered=true,email_verified=NULL WHERE id=$1")
    .bind(&user_id)
    .bind(name)
    .bind(&password_hash)
    .execute(&mut *tx)
    .await
    .map_err(|error| RuntimeError::database("complete invite signup user", error))?;
  let user = lock_user(&mut tx, &user_id).await?;
  let login = issuance::issue(&mut tx, config, &user_id, &user, issue, now, Some(created)).await?;
  if let SignupInvitation::Link { workspace_id, link, .. } = &invitation {
    // The revoker takes the same workspace row lock before deleting the Redis key.
    // Check just before commit so expiry or rotation during signup also rolls it back.
    super::super::invite_link::require_current_link(config, workspace_id, link).await?;
  }
  tx.commit()
    .await
    .map_err(|error| RuntimeError::database("commit invite signup", error))?;
  Ok((InviteSignupResult { login, invitation_id }, changed_workspaces))
}
