use super::{BackendRuntimeConfig, RuntimeError, RuntimeResult};
use crate::runtime::types::RuntimeInviteLink;

pub(super) async fn require_current_link(
  config: &BackendRuntimeConfig,
  workspace_id: &str,
  link: &RuntimeInviteLink,
) -> RuntimeResult<()> {
  let unavailable = || RuntimeError::invalid_state("invite_link_store_unavailable");
  let client = redis::Client::open(config.redis.url.as_deref().ok_or_else(unavailable)?).map_err(|_| unavailable())?;
  let value: Option<String> = tokio::time::timeout(std::time::Duration::from_secs(2), async {
    let mut connection = client.get_multiplexed_async_connection().await?;
    redis::cmd("GET")
      .arg(format!(
        "{}workspace:inviteLink:{workspace_id}",
        link.key_prefix.as_deref().unwrap_or_default()
      ))
      .query_async(&mut connection)
      .await
  })
  .await
  .map_err(|_| unavailable())?
  .map_err(|_: redis::RedisError| unavailable())?;
  let current = value.and_then(|value| serde_json::from_str::<serde_json::Value>(&value).ok());
  if current.as_ref().and_then(|v| v["inviteId"].as_str()) != Some(link.invite_id.as_str()) {
    return Err(RuntimeError::invalid_state("workspace_invitation_invalid"));
  }
  Ok(())
}
