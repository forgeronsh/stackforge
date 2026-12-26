//! The form of a call: the first two checks of the contract (op known, call well formed). The
//! arguments are read by the types generated from the contract's JSON Schema (sf-contract), so
//! that the Rust host refuses exactly what the schema refuses; the rules a Rust type cannot hold
//! (array lengths, number ranges, one of two fields) are checked here.

use serde::de::DeserializeOwned;
use serde_json::{Map, Value};
use sf_contract::host_api_ops as ops;
use sf_core::host::{self, ErrorKind, HostError, ResourceKind, limits};

use crate::telemetry;

/// A call that passed its form.
#[derive(Debug, Clone)]
pub struct Call {
    pub op: String,
    /// `None` for `host.hello`.
    pub kind: Option<ResourceKind>,
    pub resource: Option<String>,
    pub args: Value,
    pub request_id: Option<String>,
    pub ticket: Option<String>,
    /// How many apps led each other to this call: the host reads it from the ticket.
    pub hops: u32,
}

/// Reads a call, or the refusal the contract asks for.
///
/// # Errors
/// `unknown_op` or `malformed_call`.
pub fn parse(raw: &Value) -> Result<Call, HostError> {
    let op = raw
        .get("op")
        .and_then(Value::as_str)
        .filter(|op| host::op_kind(op).is_some())
        .ok_or_else(|| HostError::new(ErrorKind::UnknownOp, "The op is not part of host-api/1."))?;
    let kind = host::op_kind(op).flatten();
    let malformed = |at: &str| {
        HostError::new(
            ErrorKind::MalformedCall,
            format!("Invalid call to {op} at {at}."),
        )
    };
    let object = raw.as_object().ok_or_else(|| malformed("call"))?;
    if object
        .keys()
        .any(|k| !matches!(k.as_str(), "op" | "resource" | "args" | "ctx"))
    {
        return Err(malformed("call"));
    }
    let resource = match object.get("resource") {
        Some(Value::Null) if kind.is_none() => None,
        Some(Value::String(name))
            if kind == Some(ResourceKind::Secret) && host::is_secret_name(name) =>
        {
            Some(name.clone())
        }
        Some(Value::String(name))
            if kind.is_some_and(|k| k != ResourceKind::Secret) && host::is_resource_name(name) =>
        {
            Some(name.clone())
        }
        _ => return Err(malformed("resource")),
    };
    let args = object.get("args").cloned().unwrap_or(Value::Null);
    check_args(op, &args).map_err(|()| malformed("args"))?;
    let (request_id, ticket) = match object.get("ctx") {
        None => (None, None),
        Some(Value::Object(ctx)) => read_ctx(ctx).ok_or_else(|| malformed("ctx"))?,
        Some(_) => return Err(malformed("ctx")),
    };
    Ok(Call {
        op: op.to_owned(),
        kind,
        resource,
        args,
        request_id,
        ticket,
        hops: 0,
    })
}

fn read_ctx(ctx: &Map<String, Value>) -> Option<(Option<String>, Option<String>)> {
    if ctx.keys().any(|k| k != "request_id" && k != "ticket") {
        return None;
    }
    let request_id = ctx.get("request_id")?.as_str()?;
    if request_id.is_empty() || request_id.chars().count() > 128 {
        return None;
    }
    let ticket = match ctx.get("ticket") {
        None => None,
        Some(Value::String(t)) if !t.is_empty() && t.chars().count() <= 4096 => Some(t.clone()),
        Some(_) => return None,
    };
    Some((Some(request_id.to_owned()), ticket))
}

fn typed<T: DeserializeOwned>(args: &Value) -> Result<(), ()> {
    serde_json::from_value::<T>(args.clone())
        .map(drop)
        .map_err(drop)
}

fn int(args: &Value, key: &str) -> Option<i64> {
    args.get(key).and_then(Value::as_i64)
}

fn len(args: &Value, key: &str) -> usize {
    args.get(key).and_then(Value::as_array).map_or(0, Vec::len)
}

fn within(value: Option<i64>, min: i64, max: i64) -> bool {
    value.is_none_or(|v| (min..=max).contains(&v))
}

fn ok(rule: bool) -> Result<(), ()> {
    if rule { Ok(()) } else { Err(()) }
}

fn statement(args: &Value) -> Result<(), ()> {
    ok(len(args, "params") <= limits::SQL_PARAMS)
}

/// A table or a column, as `database.search` names them.
fn is_name(name: &str) -> bool {
    name.len() <= 128
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
        && !name.starts_with(|c: char| c.is_ascii_digit())
        && !name.is_empty()
}

fn message(args: &Value) -> Result<(), ()> {
    ok(within(
        int(args, "delay_seconds"),
        0,
        limits::QUEUE_DELAY_SECONDS,
    ))
}

fn list(args: &Value) -> Result<(), ()> {
    // A number that is not an integer is refused by the generated type.
    ok(within(int(args, "limit"), 1, 1000))
}

/// What a wait asks for: a time, an event, an approval or a compute, and never two of the last
/// three together; a compute has no time.
fn wait(wait: &Value) -> Result<(), ()> {
    let has = |key: &str| wait.get(key).is_some();
    let one = ["event", "approval", "compute"].map(has);
    let asked = one.iter().filter(|has| **has).count();
    ok(asked < 2 && (asked == 1 || has("at")) && !(has("compute") && has("at")))?;
    let Some(approval) = wait.get("approval") else {
        return Ok(());
    };
    ok((1..=50).contains(&len(approval, "to")))?;
    ok(within(int(approval, "need"), 1, 50))
}

fn check_args(op: &str, args: &Value) -> Result<(), ()> {
    match op {
        "host.hello" => typed::<ops::HostOpsHostHelloArgs>(args),
        "database.query" => {
            typed::<ops::HostOpsDatabaseQueryArgs>(args)?;
            let pending = args.get("pending").and_then(Value::as_array);
            let pending = pending.map(Vec::as_slice).unwrap_or_default();
            ok(pending.len() <= limits::BATCH_STATEMENTS)?;
            pending.iter().try_for_each(statement)?;
            statement(args)
        }
        "database.search" => {
            typed::<ops::HostOpsDatabaseSearchArgs>(args)?;
            let text = args.get("text").and_then(Value::as_str).unwrap_or_default();
            ok(text.encode_utf16().count() <= limits::SEARCH_TEXT)?;
            ok(within(int(args, "limit"), 1, limits::SEARCH_LIMIT))?;
            let fields = args.get("fields").and_then(Value::as_object).ok_or(())?;
            ok((1..=limits::SEARCH_FIELDS).contains(&fields.len()))?;
            ok(fields
                .values()
                .all(|weight| weight.as_f64().is_some_and(|w| w > 0.0 && w <= 1000.0)))?;
            let table = args
                .get("table")
                .and_then(Value::as_str)
                .unwrap_or_default();
            ok(is_name(table) && fields.keys().all(|field| is_name(field)))?;
            args.get("where").map_or(Ok(()), statement)?;
            let pending = args.get("pending").and_then(Value::as_array);
            let pending = pending.map(Vec::as_slice).unwrap_or_default();
            ok(pending.len() <= limits::BATCH_STATEMENTS)?;
            pending.iter().try_for_each(statement)
        }
        "database.batch" => {
            typed::<ops::HostOpsDatabaseBatchArgs>(args)?;
            let statements = args.get("statements").and_then(Value::as_array).ok_or(())?;
            let work = args.get("work");
            ok(statements.len() <= limits::BATCH_STATEMENTS)?;
            ok(!statements.is_empty() || work.is_some())?;
            if let Some(work) = work {
                ok(len(work, "cancel") <= limits::BATCH_RUNS)?;
                ok(len(work, "start") <= limits::BATCH_RUNS)?;
                let waits = work.get("waits").and_then(Value::as_array);
                waits.into_iter().flatten().try_for_each(wait)?;
            }
            statements.iter().try_for_each(statement)?;
            let reads = args.pointer("/reads/queries").and_then(Value::as_array);
            let reads = reads.map(Vec::as_slice).unwrap_or_default();
            ok(reads.len() <= limits::BATCH_READS)?;
            reads.iter().try_for_each(|read| {
                let after = read
                    .get("after")
                    .and_then(Value::as_u64)
                    .unwrap_or_default();
                ok(after <= limits::BATCH_STATEMENTS as u64)?;
                statement(read)
            })
        }
        "database.run" => typed::<ops::HostOpsDatabaseRunArgs>(args),
        "approval.list" => typed::<ops::HostOpsApprovalListArgs>(args),
        "approval.answer" => typed::<ops::HostOpsApprovalAnswerArgs>(args),
        "kv.get" => typed::<ops::HostOpsKvGetArgs>(args),
        "kv.put" => {
            typed::<ops::HostOpsKvPutArgs>(args)?;
            ok(within(int(args, "ttl_seconds"), 60, i64::MAX))?;
            ok(!(args.get("ttl_seconds").is_some() && args.get("expires_at").is_some()))
        }
        "kv.delete" => typed::<ops::HostOpsKvDeleteArgs>(args),
        "kv.list" => {
            typed::<ops::HostOpsKvListArgs>(args)?;
            list(args)
        }
        "blob.head" => typed::<ops::HostOpsBlobHeadArgs>(args),
        "blob.get" => {
            typed::<ops::HostOpsBlobGetArgs>(args)?;
            match args.get("range") {
                None => Ok(()),
                Some(range) => ok(within(int(range, "offset"), 0, i64::MAX)
                    && within(int(range, "length"), 1, i64::MAX)),
            }
        }
        "blob.put" => typed::<ops::HostOpsBlobPutArgs>(args),
        "blob.resize" => {
            typed::<ops::HostOpsBlobResizeArgs>(args)?;
            let side = |name| within(int(args, name), 1, limits::IMAGE_SIDE);
            ok(side("width") && side("height") && within(int(args, "quality"), 1, 100))
        }
        "blob.pdf" => {
            typed::<ops::HostOpsBlobPdfArgs>(args)?;
            let text = |name| {
                let text = args.get(name).and_then(Value::as_str);
                text.map_or(0, str::len)
            };
            let margin = args.get("margin").and_then(Value::as_f64).unwrap_or(15.0);
            let attached = args.get("attachments").and_then(Value::as_array);
            let attached = attached.map(Vec::as_slice).unwrap_or_default();
            ok(text("html") <= limits::DOCUMENT_HTML_BYTES
                && text("header") <= limits::DOCUMENT_BAND_BYTES
                && text("footer") <= limits::DOCUMENT_BAND_BYTES
                && (0.0..=100.0).contains(&margin)
                && len(args, "images") <= limits::DOCUMENT_FILES
                && len(args, "fonts") <= limits::DOCUMENT_FILES
                && attached.len() <= limits::DOCUMENT_ATTACHMENTS)
        }
        "blob.url" => {
            typed::<ops::HostOpsBlobUrlArgs>(args)?;
            match args.get("expires_seconds") {
                None => Ok(()),
                Some(_) => ok(within(
                    int(args, "expires_seconds"),
                    1,
                    i64::try_from(host::limits::BLOB_URL_SECONDS).unwrap_or(i64::MAX),
                )),
            }
        }
        "blob.upload" => {
            typed::<ops::HostOpsBlobUploadArgs>(args)?;
            ok(within(
                int(args, "size"),
                0,
                i64::try_from(limits::BLOB_FILE_BYTES).unwrap_or(i64::MAX),
            ) && within(
                int(args, "expires_seconds"),
                60,
                limits::BLOB_UPLOAD_SECONDS,
            ))
        }
        "blob.upload_status" => typed::<ops::HostOpsBlobUploadStatusArgs>(args),
        "blob.upload_part" => {
            typed::<ops::HostOpsBlobUploadPartArgs>(args)?;
            ok(within(
                int(args, "part"),
                1,
                i64::try_from(limits::BLOB_PARTS).unwrap_or(i64::MAX),
            ))
        }
        "blob.upload_complete" => typed::<ops::HostOpsBlobUploadCompleteArgs>(args),
        "blob.upload_abort" => typed::<ops::HostOpsBlobUploadAbortArgs>(args),
        "blob.delete" => {
            typed::<ops::HostOpsBlobDeleteArgs>(args)?;
            ok((1..=1000).contains(&len(args, "keys")))
        }
        "blob.list" => {
            typed::<ops::HostOpsBlobListArgs>(args)?;
            list(args)
        }
        "queue.send" => {
            typed::<ops::HostOpsQueueSendArgs>(args)?;
            message(args)
        }
        "queue.send_batch" => {
            typed::<ops::HostOpsQueueSendBatchArgs>(args)?;
            let messages = args.get("messages").and_then(Value::as_array).ok_or(())?;
            ok((1..=limits::QUEUE_BATCH).contains(&messages.len()))?;
            messages.iter().try_for_each(message)
        }
        "schedule.at" => typed::<ops::HostOpsScheduleAtArgs>(args),
        "schedule.cancel" => typed::<ops::HostOpsScheduleCancelArgs>(args),
        "secret.get" => typed::<ops::HostOpsSecretGetArgs>(args),
        "step.get" => typed::<ops::HostOpsStepGetArgs>(args),
        "step.put" => {
            typed::<ops::HostOpsStepPutArgs>(args)?;
            ok(args.get("value").is_some())
        }
        "realtime.publish" => typed::<ops::HostOpsRealtimePublishArgs>(args),
        "email.send" => {
            typed::<ops::HostOpsEmailSendArgs>(args)?;
            let (to, cc, bcc) = (len(args, "to"), len(args, "cc"), len(args, "bcc"));
            ok(to >= 1 && to + cc + bcc <= limits::EMAIL_RECIPIENTS)?;
            ok(len(args, "attachments") <= limits::EMAIL_ATTACHMENTS)?;
            // The mail of a message goes to one person.
            let alone = to == 1
                && args.pointer("/to/0/person").is_some()
                && args.get("cc").is_none()
                && args.get("bcc").is_none();
            ok(alone || args.get("message").is_none())?;
            ok(args.get("text").is_some() || args.get("html").is_some())
        }
        "email.get" => typed::<ops::HostOpsEmailGetArgs>(args),
        "email.address" => typed::<ops::HostOpsEmailAddressArgs>(args),
        "notification.send" => typed::<ops::HostOpsNotificationSendArgs>(args),
        "chat.send" => {
            typed::<ops::HostOpsChatSendArgs>(args)?;
            ok(len(args, "fields") <= 10)?;
            ok(args.get("title").is_some() || args.get("text").is_some())
        }
        "sms.send" => {
            typed::<ops::HostOpsSmsSendArgs>(args)?;
            // The text of a message goes to a person of the Organization.
            ok(args.pointer("/to/person").is_some() || args.get("message").is_none())
        }
        "sms.get" => typed::<ops::HostOpsSmsGetArgs>(args),
        "http.fetch" => {
            typed::<ops::HostOpsHttpFetchArgs>(args)?;
            let text = |key: &str| args.get(key).and_then(Value::as_str);
            ok(text("url").is_some_and(|url| crate::http::call_address(url).is_some()))?;
            ok(len(args, "headers") <= 100)?;
            ok(text("body").is_none() || !matches!(text("method"), None | Some("GET" | "HEAD")))
        }
        "connector.fetch" => {
            typed::<ops::HostOpsConnectorFetchArgs>(args)?;
            let text = |key: &str| args.get(key).and_then(Value::as_str);
            ok(len(args, "headers") <= 100)?;
            ok(text("body").is_none() || !matches!(text("method"), None | Some("GET" | "HEAD")))
        }
        "webhook.send" => typed::<ops::HostOpsWebhookSendArgs>(args),
        "connector.query" => {
            typed::<ops::HostOpsConnectorQueryArgs>(args)?;
            ok(len(args, "params") <= limits::CONNECTOR_PARAMS)
        }
        "connector.status" => typed::<ops::HostOpsConnectorStatusArgs>(args),
        "people.get" => {
            typed::<ops::HostOpsPeopleGetArgs>(args)?;
            ok((1..=limits::PEOPLE_IDS).contains(&len(args, "ids")))
        }
        "people.search" => {
            typed::<ops::HostOpsPeopleSearchArgs>(args)?;
            ok(within(
                int(args, "limit"),
                1,
                i64::try_from(limits::PEOPLE_SEARCH_LIMIT).unwrap_or(i64::MAX),
            ))
        }
        "teams.list" => typed::<ops::HostOpsTeamsListArgs>(args),
        "guests.invite" => typed::<ops::HostOpsGuestsInviteArgs>(args),
        "guests.get" => typed::<ops::HostOpsGuestsGetArgs>(args),
        "guests.list" => {
            typed::<ops::HostOpsGuestsListArgs>(args)?;
            ok(within(int(args, "limit"), 1, 100))
        }
        "guests.remove" => typed::<ops::HostOpsGuestsRemoveArgs>(args),
        "guests.link" => {
            typed::<ops::HostOpsGuestsLinkArgs>(args)?;
            ok(within(int(args, "seconds"), 60, 31_622_400))
        }
        "guests.unlink" => typed::<ops::HostOpsGuestsUnlinkArgs>(args),
        "bridge.call" => {
            typed::<ops::HostOpsBridgeCallArgs>(args)?;
            ok(args.get("input").is_some())
        }
        "bridge.publish" => {
            typed::<ops::HostOpsBridgePublishArgs>(args)?;
            ok(args.get("data").is_some())
        }
        "admin.members.list" => typed::<ops::HostOpsAdminMembersListArgs>(args),
        "admin.members.invite" => typed::<ops::HostOpsAdminMembersInviteArgs>(args),
        "admin.members.set_disabled" => typed::<ops::HostOpsAdminMembersSetDisabledArgs>(args),
        "admin.members.cancel_invitation" => {
            typed::<ops::HostOpsAdminMembersCancelInvitationArgs>(args)
        }
        "admin.members.renew_invitation" => {
            typed::<ops::HostOpsAdminMembersRenewInvitationArgs>(args)
        }
        "admin.members.sign_out" => typed::<ops::HostOpsAdminMembersSignOutArgs>(args),
        "admin.sign_in.get" => typed::<ops::HostOpsAdminSignInGetArgs>(args),
        "admin.sign_in.set" => typed::<ops::HostOpsAdminSignInSetArgs>(args),
        "admin.assistants.list" => typed::<ops::HostOpsAdminAssistantsListArgs>(args),
        "admin.assistants.disconnect" => typed::<ops::HostOpsAdminAssistantsDisconnectArgs>(args),
        "admin.teams.delete" => typed::<ops::HostOpsAdminTeamsDeleteArgs>(args),
        "admin.teams.list" => typed::<ops::HostOpsAdminTeamsListArgs>(args),
        "admin.teams.put" => typed::<ops::HostOpsAdminTeamsPutArgs>(args),
        "admin.teams.set_member" => typed::<ops::HostOpsAdminTeamsSetMemberArgs>(args),
        "admin.apps.list" => typed::<ops::HostOpsAdminAppsListArgs>(args),
        "admin.apps.set_access" => typed::<ops::HostOpsAdminAppsSetAccessArgs>(args),
        "admin.apps.versions" => typed::<ops::HostOpsAdminAppsVersionsArgs>(args),
        "admin.trust.get" => typed::<ops::HostOpsAdminTrustGetArgs>(args),
        "admin.trust.set" => typed::<ops::HostOpsAdminTrustSetArgs>(args),
        "admin.trust.check" => typed::<ops::HostOpsAdminTrustCheckArgs>(args),
        "admin.apps.approve" => typed::<ops::HostOpsAdminAppsApproveArgs>(args),
        "admin.apps.decline" => typed::<ops::HostOpsAdminAppsDeclineArgs>(args),
        "admin.apps.rollback" => typed::<ops::HostOpsAdminAppsRollbackArgs>(args),
        "admin.marketplace.list" => typed::<ops::HostOpsAdminMarketplaceListArgs>(args),
        "admin.marketplace.install" => typed::<ops::HostOpsAdminMarketplaceInstallArgs>(args),
        "admin.marketplace.request" => typed::<ops::HostOpsAdminMarketplaceRequestArgs>(args),
        "admin.marketplace.dismiss" => typed::<ops::HostOpsAdminMarketplaceDismissArgs>(args),
        "admin.secrets.list" => typed::<ops::HostOpsAdminSecretsListArgs>(args),
        "admin.secrets.set" => typed::<ops::HostOpsAdminSecretsSetArgs>(args),
        "admin.settings.list" => typed::<ops::HostOpsAdminSettingsListArgs>(args),
        "admin.settings.set" => typed::<ops::HostOpsAdminSettingsSetArgs>(args),
        "admin.settings.delete" => typed::<ops::HostOpsAdminSettingsDeleteArgs>(args),
        "admin.settings.order" => typed::<ops::HostOpsAdminSettingsOrderArgs>(args),
        "admin.secrets.delete" => typed::<ops::HostOpsAdminSecretsDeleteArgs>(args),
        "admin.connectors.list" => typed::<ops::HostOpsAdminConnectorsListArgs>(args),
        "admin.connectors.set" => typed::<ops::HostOpsAdminConnectorsSetArgs>(args),
        "admin.connectors.connect" => typed::<ops::HostOpsAdminConnectorsConnectArgs>(args),
        "admin.connectors.delete" => typed::<ops::HostOpsAdminConnectorsDeleteArgs>(args),
        "admin.oauth.list" => typed::<ops::HostOpsAdminOauthListArgs>(args),
        "admin.oauth.set" => typed::<ops::HostOpsAdminOauthSetArgs>(args),
        "admin.oauth.delete" => typed::<ops::HostOpsAdminOauthDeleteArgs>(args),
        "admin.agents.list" => typed::<ops::HostOpsAdminAgentsListArgs>(args),
        "admin.agents.create" => typed::<ops::HostOpsAdminAgentsCreateArgs>(args),
        "admin.agents.delete" => typed::<ops::HostOpsAdminAgentsDeleteArgs>(args),
        "admin.audit.search" => typed::<ops::HostOpsAdminAuditSearchArgs>(args),
        "admin.logs.search" => {
            typed::<ops::HostOpsAdminLogsSearchArgs>(args)?;
            ok(within(int(args, "limit"), 1, 200)
                && within(int(args, "after"), 0, i64::MAX)
                && within(int(args, "before"), 0, i64::MAX))
        }
        "admin.logs.run" => typed::<ops::HostOpsAdminLogsRunArgs>(args),
        "admin.metrics.get" => typed::<ops::HostOpsAdminMetricsGetArgs>(args),
        "admin.errors.list" => typed::<ops::HostOpsAdminErrorsListArgs>(args),
        "admin.ai.get" => typed::<ops::HostOpsAdminAiGetArgs>(args),
        "admin.ai.set" => {
            typed::<ops::HostOpsAdminAiSetArgs>(args)?;
            ok(len(args, "sources") <= 20 && len(args, "models") <= 50)
        }
        "admin.ai.usage" => typed::<ops::HostOpsAdminAiUsageArgs>(args),
        "ai.models" => typed::<ops::HostOpsAiModelsArgs>(args),
        "ai.generate" => {
            typed::<ops::HostOpsAiGenerateArgs>(args)?;
            let messages = args.get("messages").and_then(Value::as_array);
            let said = |message: &Value| len(message, "content") > 0;
            ok(within(int(args, "max_output"), 1, 128_000)
                && len(args, "tools") <= 128
                && (1..=2000).contains(&len(args, "messages"))
                && messages.is_some_and(|all| all.iter().all(said)))
        }
        "admin.quotas.get" => typed::<ops::HostOpsAdminQuotasGetArgs>(args),
        "admin.quotas.set" => {
            typed::<ops::HostOpsAdminQuotasSetArgs>(args)?;
            ok(within(int(args, "limit"), 0, i64::MAX))
        }
        "admin.embeds.get" => typed::<ops::HostOpsAdminEmbedsGetArgs>(args),
        "admin.embeds.set" => {
            typed::<ops::HostOpsAdminEmbedsSetArgs>(args)?;
            ok(len(args, "sites") <= 50)
        }
        "admin.mail.blocked" => {
            typed::<ops::HostOpsAdminMailBlockedArgs>(args)?;
            ok(within(int(args, "limit"), 1, 500))
        }
        "admin.mail.unblock" => typed::<ops::HostOpsAdminMailUnblockArgs>(args),
        "telemetry.write" => {
            typed::<ops::HostOpsTelemetryWriteArgs>(args)?;
            let spans = args.get("spans").and_then(Value::as_array);
            let timed = |span: &Value| span.get("ms").and_then(Value::as_f64) >= Some(0.0);
            ok(len(args, "lines") <= telemetry::BATCH
                && len(args, "spans") <= telemetry::BATCH
                && spans.is_none_or(|spans| spans.iter().all(timed)))
        }
        "person.preferences.get" => typed::<ops::HostOpsPersonPreferencesGetArgs>(args),
        "settings.read" => typed::<ops::HostOpsSettingsReadArgs>(args),
        "enclave.seal" => {
            typed::<ops::HostOpsEnclaveSealArgs>(args)?;
            let values = args.get("values").and_then(Value::as_object);
            ok(values.is_some_and(|values| (1..=20).contains(&values.len())))
        }
        "enclave.open" => {
            typed::<ops::HostOpsEnclaveOpenArgs>(args)?;
            ok((1..=20).contains(&len(args, "fields")))
        }
        "audit.record" => typed::<ops::HostOpsAuditRecordArgs>(args),
        "rate.take" => {
            typed::<ops::HostOpsRateTakeArgs>(args)?;
            ok(within(int(args, "max"), 1, i64::MAX))?;
            ok(within(
                int(args, "window_seconds"),
                1,
                limits::RATE_WINDOW_SECONDS,
            ))
        }
        "person.preferences.put" => {
            typed::<ops::HostOpsPersonPreferencesPutArgs>(args)?;
            ok(args.get("value").is_some())
        }
        _ => Err(()),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn kind(raw: Value) -> Option<ErrorKind> {
        parse(&raw).err().map(|e| e.kind)
    }

    #[test]
    fn refuses_what_the_schema_refuses() {
        assert_eq!(
            kind(json!({"op":"database.drop","resource":"main","args":{}})),
            Some(ErrorKind::UnknownOp)
        );
        assert_eq!(
            kind(json!({"op":"database.query","resource":"main","args":{"sql":""}})),
            Some(ErrorKind::MalformedCall)
        );
        assert_eq!(
            kind(json!({"op":"kv.put","resource":"c","args":{"key":"a","value":"b","x":1}})),
            Some(ErrorKind::MalformedCall)
        );
        assert_eq!(
            kind(
                json!({"op":"kv.put","resource":"c","args":{"key":"a","value":"b","ttl_seconds":30}})
            ),
            Some(ErrorKind::MalformedCall)
        );
        assert_eq!(
            kind(json!({"op":"host.hello","resource":"x","args":{}})),
            Some(ErrorKind::MalformedCall)
        );
        assert_eq!(
            kind(json!({"op":"secret.get","resource":"main","args":{}})),
            Some(ErrorKind::MalformedCall)
        );
        assert_eq!(
            kind(json!({"op":"kv.get","resource":"c","args":{"key":"a"},"ctx":{}})),
            Some(ErrorKind::MalformedCall)
        );
        assert_eq!(
            kind(json!({"op":"step.put","resource":"j","args":{"run_id":"r","step":"s"}})),
            Some(ErrorKind::MalformedCall)
        );
        assert_eq!(
            kind(json!({"op":"kv.list","resource":"c","args":{"limit":0}})),
            Some(ErrorKind::MalformedCall)
        );
        // A mail: no resource, a body, at least one recipient.
        assert_eq!(
            kind(
                json!({"op":"email.send","resource":"main","args":{"to":[{"email":"a@b.fr"}],"subject":"s","text":"t"}})
            ),
            Some(ErrorKind::MalformedCall)
        );
        assert_eq!(
            kind(
                json!({"op":"email.send","resource":null,"args":{"to":[{"email":"a@b.fr"}],"subject":"s"}})
            ),
            Some(ErrorKind::MalformedCall)
        );
        assert_eq!(
            kind(
                json!({"op":"email.send","resource":null,"args":{"to":[],"subject":"s","text":"t"}})
            ),
            Some(ErrorKind::MalformedCall)
        );
        assert_eq!(
            kind(
                json!({"op":"email.send","resource":null,"args":{"to":[{"email":"not an address"}],"subject":"s","text":"t"}})
            ),
            Some(ErrorKind::MalformedCall)
        );
        assert!(parse(&json!({"op":"email.send","resource":null,"args":{"to":[{"person":"usr_1"}],"subject":"s","html":"<p>t</p>"}})).is_ok());
    }

    /// Each op of the contract has its arguments read: one left out would be refused whatever it
    /// says (`admin.secrets.*` once was).
    #[test]
    fn knows_the_arguments_of_every_op() {
        let source = include_str!("check.rs");
        for (op, _) in host::OPS {
            assert!(source.contains(&format!("\"{op}\" =>")), "{op}");
        }
        assert!(
            parse(&json!({"op":"admin.secrets.list","resource":null,"args":{"app":"notes"}}))
                .is_ok()
        );
        assert!(parse(&json!({"op":"admin.secrets.set","resource":null,"args":{"app":"notes","name":"API_KEY","value":"v"}})).is_ok());
        assert!(parse(&json!({"op":"admin.secrets.delete","resource":null,"args":{"app":"notes","name":"API_KEY"}})).is_ok());
    }

    #[test]
    fn reads_a_good_call() {
        let call = parse(&json!({"op":"kv.get","resource":"cache","args":{"key":"a"},"ctx":{"request_id":"r1","ticket":"t"}})).unwrap();
        assert_eq!(call.kind, Some(ResourceKind::Kv));
        assert_eq!(call.ticket.as_deref(), Some("t"));
        assert!(parse(&json!({"op":"step.put","resource":"j","args":{"run_id":"r","step":"s","value":null}})).is_ok());
    }
}
