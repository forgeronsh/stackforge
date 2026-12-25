//! How the guests of an app sign in at its public address (`/_sf/guest`): an address, then the
//! code sent there. What it answers is the same whether the address is a guest's or not. The
//! cloud's door does the same (`guest-door.ts`).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use axum::body::Body;
use axum::extract::Request;
use axum::http::{Method, Response, StatusCode};
use sf_front::{BoxFuture, GUEST_COOKIE, GUEST_PATH, GuestDoor, cookie, from_own_pages};
use sf_host::{GuestEntry, GuestMail, Host};

use crate::dev::{DevEvent, Sink};
use crate::manifest::AppBundle;
use crate::sign_in::{
    Org, code_field, encode, escape, field, framed_by, notice, page, parse_form, read_form,
    redirect, safe_return, server_mail, session_cookie, submit,
};

/// Lets in the guests of the host that serves now.
pub(crate) struct HostGuests {
    host: Box<dyn Fn() -> Option<Arc<Host>> + Send + Sync>,
}

impl HostGuests {
    pub(crate) fn new(host: impl Fn() -> Option<Arc<Host>> + Send + Sync + 'static) -> Self {
        Self {
            host: Box::new(host),
        }
    }

    /// The sign-in, which the sites that show the app in a frame show too.
    async fn framed(&self, host: Arc<Host>, visitor: String, request: Request) -> Response<Body> {
        let sites = tokio::task::block_in_place(|| host.embeds());
        let to = request.headers().get("sec-fetch-dest");
        let framed = !sites.is_empty() && to.is_some_and(|to| to == "iframe");
        let answer = self.sign_in(host, visitor, request, framed).await;
        if sites.is_empty() || answer.status().is_redirection() {
            return answer;
        }
        framed_by(answer, &sites)
    }

    async fn sign_in(
        &self,
        host: Arc<Host>,
        visitor: String,
        request: Request,
        framed: bool,
    ) -> Response<Body> {
        let app = host.guests_app().unwrap_or_default().to_owned();
        let at = |path: &str| path.strip_prefix(GUEST_PATH).unwrap_or(path).to_owned();
        let step = at(request.uri().path());
        if matches!(*request.method(), Method::GET | Method::HEAD) {
            if !step.is_empty() {
                return page(StatusCode::NOT_FOUND, "Not found", "");
            }
            let query = parse_form(request.uri().query().unwrap_or(""));
            return email_page(&app, &back_of(&query));
        }
        // No other site signs somebody in or out.
        if request.method() != Method::POST || !from_own_pages(&request) {
            return page(StatusCode::FORBIDDEN, "Not from this address", "");
        }
        let token = cookie(request.headers(), GUEST_COOKIE);
        let Some(form) = read_form(request).await else {
            return page(StatusCode::PAYLOAD_TOO_LARGE, "Too large", "");
        };
        let email = form.get("email").cloned().unwrap_or_default();
        let back = back_of(&form);
        match step.as_str() {
            "/code" => {
                let to = email.clone();
                // Not waited for: how long it takes would tell who is a guest.
                let _sent = tokio::task::spawn_blocking(move || host.guest_code(&to, &visitor));
                code_page(StatusCode::OK, &email, &back, None)
            }
            "/verify" => {
                let code = form.get("code").map_or("", String::as_str);
                match tokio::task::block_in_place(|| host.sign_in_guest(&email, code)) {
                    Ok(Some(session)) => {
                        let cookie = guest_cookie(&session.token, session.seconds, framed);
                        redirect(&back, Some(&cookie))
                    }
                    Ok(None) => {
                        let wrong = Some("This code is wrong or too old.");
                        code_page(StatusCode::BAD_REQUEST, &email, &back, wrong)
                    }
                    Err(_) => unavailable(),
                }
            }
            "/sign-out" => {
                if let Some(token) = token
                    && tokio::task::block_in_place(|| host.sign_out_guest(&token)).is_err()
                {
                    return unavailable();
                }
                redirect(GUEST_PATH, Some(&guest_cookie("", 0, framed)))
            }
            _ => page(StatusCode::NOT_FOUND, "Not found", ""),
        }
    }
}

impl GuestDoor for HostGuests {
    fn open(&self) -> Vec<String> {
        (self.host)().map_or_else(Vec::new, |host| {
            tokio::task::block_in_place(|| host.open_to_guests())
        })
    }

    fn known(&self, token: &str) -> Option<String> {
        let host = (self.host)()?;
        tokio::task::block_in_place(|| host.known_guest(token))
            .ok()
            .flatten()
    }

    fn link(&self, token: &str) -> Option<serde_json::Value> {
        let host = (self.host)()?;
        tokio::task::block_in_place(|| host.opened_link(token))
            .ok()
            .flatten()
    }

    fn answer(&self, visitor: String, request: Request) -> BoxFuture<'_, Response<Body>> {
        Box::pin(async move {
            match (self.host)() {
                Some(host) => self.framed(host, visitor, request).await,
                None => unavailable(),
            }
        })
    }
}

/// In a frame of another site, the browser keeps the session apart (`Partitioned`): it opens
/// inside that site alone, and is not the one of the app's own address.
fn guest_cookie(token: &str, seconds: i64, framed: bool) -> String {
    let cookie = session_cookie(GUEST_COOKIE, token, seconds);
    if framed {
        cookie.replace("SameSite=Lax", "SameSite=None; Partitioned")
    } else {
        cookie
    }
}

fn unavailable() -> Response<Body> {
    page(
        StatusCode::SERVICE_UNAVAILABLE,
        "Something went wrong",
        "<p>Try again in a moment.</p>",
    )
}

fn back_of(fields: &BTreeMap<String, String>) -> String {
    safe_return(fields.get("return").map(String::as_str))
}

fn hidden(name: &str, value: &str) -> String {
    let value = escape(value);
    format!("<input type=\"hidden\" name=\"{name}\" value=\"{value}\">")
}

fn email_page(app: &str, back: &str) -> Response<Body> {
    page(
        StatusCode::OK,
        &format!("Sign in to {app}"),
        &format!(
            "<form method=\"post\" action=\"{GUEST_PATH}/code\">{}{}{}</form><p class=\"fg-auth-hint\">No password: the code we mail you signs you in.</p>",
            hidden("return", back),
            field(
                "email",
                "Email",
                "type=\"email\" name=\"email\" autocomplete=\"email\" maxlength=\"254\" required autofocus"
            ),
            submit("Send me a code"),
        ),
    )
}

fn code_page(status: StatusCode, email: &str, back: &str, wrong: Option<&str>) -> Response<Body> {
    page(
        status,
        "Check your mail",
        &format!(
            "{}<p class=\"fg-muted\">If {} may sign in here, a 6-digit code is on its way.</p><form method=\"post\" action=\"{GUEST_PATH}/verify\">{}{}{}{}</form><p class=\"fg-auth-hint\">It works once, for 10 minutes. <a href=\"{GUEST_PATH}?return={}\">Use another address</a>.</p>",
            notice(wrong),
            escape(email),
            hidden("return", back),
            hidden("email", email),
            code_field(),
            submit("Sign in"),
            encode(back),
        ),
    )
}

/// The mails of a server to the guests of its app at `label`.
struct ServerMail {
    org: Arc<Org>,
    label: String,
}

impl GuestMail for ServerMail {
    fn origin(&self) -> String {
        self.org.origin(&format!("{}-public", self.label))
    }
    fn send(&self, to: &str, subject: &str, text: &str, ttl: i64) {
        self.org.mail(to, subject, text, ttl);
    }
}

fn entry_of(bundle: &AppBundle, mail: Arc<dyn GuestMail>) -> Option<GuestEntry> {
    let rules = bundle.guests.as_ref()?;
    Some(GuestEntry {
        app: bundle.name.clone(),
        open: rules.open,
        targets: rules.targets.clone(),
        mail,
    })
}

/// How the guests of an app of a server come in.
pub(crate) fn entry(org: &Arc<Org>, label: &str, bundle: &AppBundle) -> Option<GuestEntry> {
    let mail = ServerMail {
        org: Arc::clone(org),
        label: label.to_owned(),
    };
    entry_of(bundle, Arc::new(mail))
}

/// The mails of `stackforge dev` to the guests: files, told in the terminal.
struct DevMail {
    origin: String,
    folder: PathBuf,
    sink: Sink,
}

impl GuestMail for DevMail {
    fn origin(&self) -> String {
        self.origin.clone()
    }
    fn send(&self, to: &str, subject: &str, text: &str, _ttl: i64) {
        let mail = server_mail("no-reply@localhost", None, to, subject, text);
        let path = self.folder.join(format!("{}.eml", mail.message_id));
        let kept = std::fs::create_dir_all(&self.folder)
            .and_then(|()| std::fs::write(&path, mail.to_eml()))
            .is_ok();
        (self.sink)(DevEvent::Mail {
            message_id: mail.message_id,
            to: vec![to.to_owned()],
            subject: mail.subject,
            path: kept.then_some(path),
        });
    }
}

/// How the guests come in under `stackforge dev`, whose address is `url`.
pub(crate) fn dev_entry(
    bundle: &AppBundle,
    url: &str,
    data: &Path,
    sink: &Sink,
) -> Option<GuestEntry> {
    let name = bundle.id.rsplit('.').next().unwrap_or("app");
    let port = url.rsplit(':').next().unwrap_or_default();
    let mail = DevMail {
        origin: format!("http://{name}-public.localhost:{port}"),
        folder: data.join("mail"),
        sink: Arc::clone(sink),
    };
    entry_of(bundle, Arc::new(mail))
}
