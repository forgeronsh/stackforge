//! The rules of a session (C10): an Organization session made at sign-in, and one session per
//! app made from it by the handshake. Times are seconds since the epoch, read by the caller:
//! sf-core does not read the clock. The store keeps only the sha256 of a session's token.

/// How a person proved who they are.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Passkey,
    EmailCode,
    /// Company sign-in (OIDC).
    Company,
}

impl Method {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Passkey => "passkey",
            Self::EmailCode => "email_code",
            Self::Company => "company",
        }
    }

    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        Some(match text {
            "passkey" => Self::Passkey,
            "email_code" => Self::EmailCode,
            "company" => Self::Company,
            _ => return None,
        })
    }
}

/// How and when a person last proved who they are: what the ticket carries (C9).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Assurance {
    pub method: Method,
    pub at: i64,
}

/// The durations an Organization runs with. The defaults are C10's; the admin may change them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionPolicy {
    /// A session not used for this long ends: 14 days.
    pub idle: i64,
    /// No session lasts longer than this from sign-in: 30 days.
    pub absolute: i64,
    /// The store moves the end of a session forward at most this often, not at every request:
    /// one hour.
    pub touch_every: i64,
    /// An action with `confirm: "passkey"` needs a passkey this recent: 5 minutes.
    pub step_up: i64,
}

const MINUTE: i64 = 60;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;

impl Default for SessionPolicy {
    fn default() -> Self {
        Self {
            idle: 14 * DAY,
            absolute: 30 * DAY,
            touch_every: HOUR,
            step_up: 5 * MINUTE,
        }
    }
}

/// Why a session no longer lets a person in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SessionRefusal {
    /// Past its end, idle or absolute.
    Expired,
    /// Signed out, ended by an admin, or the person removed.
    Revoked,
    /// The person is disabled.
    PersonDisabled,
}

impl SessionRefusal {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Expired => "expired",
            Self::Revoked => "revoked",
            Self::PersonDisabled => "person_disabled",
        }
    }
}

/// An Organization session, as the store keeps it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OrgSession {
    pub created: i64,
    pub assurance: Assurance,
    /// When the store last moved `expires`.
    pub touched: i64,
    pub expires: i64,
    pub revoked: bool,
}

impl OrgSession {
    /// A session made at sign-in.
    #[must_use]
    pub fn start(policy: &SessionPolicy, method: Method, now: i64) -> Self {
        Self {
            created: now,
            assurance: Assurance { method, at: now },
            touched: now,
            expires: now.saturating_add(policy.idle.min(policy.absolute)),
            revoked: false,
        }
    }

    /// The latest a session can last, whatever its use.
    #[must_use]
    pub const fn hard_end(&self, policy: &SessionPolicy) -> i64 {
        self.created.saturating_add(policy.absolute)
    }

    /// Whether the session lets its person in at `now`.
    ///
    /// # Errors
    /// Why it does not, revocation first.
    pub fn check(
        &self,
        policy: &SessionPolicy,
        person_active: bool,
        now: i64,
    ) -> Result<(), SessionRefusal> {
        if self.revoked {
            return Err(SessionRefusal::Revoked);
        }
        if !person_active {
            return Err(SessionRefusal::PersonDisabled);
        }
        if now >= self.expires || now >= self.hard_end(policy) {
            return Err(SessionRefusal::Expired);
        }
        Ok(())
    }

    /// The new end of a session used at `now`, when the store should write it: not more often
    /// than `touch_every`, never past the absolute end. `None`: nothing to write.
    #[must_use]
    pub fn touch(&self, policy: &SessionPolicy, now: i64) -> Option<i64> {
        if now.saturating_sub(self.touched) < policy.touch_every {
            return None;
        }
        let expires = now.saturating_add(policy.idle).min(self.hard_end(policy));
        (expires > self.expires).then_some(expires)
    }

    /// Whether an action that asks for a recent passkey may run: SF4017 `step_up_required`
    /// otherwise, and the front asks for the passkey and replays the call.
    #[must_use]
    pub fn fresh_passkey(&self, policy: &SessionPolicy, now: i64) -> bool {
        self.assurance.method == Method::Passkey
            && now.saturating_sub(self.assurance.at) <= policy.step_up
            && now >= self.assurance.at
    }

    /// A new passkey proof in the same session (step-up).
    pub const fn prove(&mut self, method: Method, now: i64) {
        self.assurance = Assurance { method, at: now };
    }
}

/// The end of an app session made from its Organization session at the handshake: never later
/// than its parent, which ends it anyway.
#[must_use]
pub fn app_session_expiry(parent: &OrgSession, policy: &SessionPolicy) -> i64 {
    parent.expires.min(parent.hard_end(policy))
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_797_500_000;

    #[test]
    fn a_session_lasts_fourteen_days_of_idleness_and_thirty_at_most() {
        let policy = SessionPolicy::default();
        let mut session = OrgSession::start(&policy, Method::Passkey, T0);
        assert_eq!(session.expires, T0 + 14 * DAY);
        assert_eq!(session.check(&policy, true, T0 + 14 * DAY - 1), Ok(()));
        assert_eq!(
            session.check(&policy, true, T0 + 14 * DAY),
            Err(SessionRefusal::Expired)
        );
        // Used every ten days, it still ends thirty days after sign-in.
        for day in [10, 20] {
            let now = T0 + day * DAY;
            let expires = session.touch(&policy, now).unwrap();
            session.expires = expires;
            session.touched = now;
        }
        assert_eq!(session.expires, T0 + 30 * DAY);
        assert_eq!(session.touch(&policy, T0 + 29 * DAY), None);
        assert_eq!(
            session.check(&policy, true, T0 + 30 * DAY),
            Err(SessionRefusal::Expired)
        );
    }

    #[test]
    fn the_end_moves_at_most_once_an_hour() {
        let policy = SessionPolicy::default();
        let session = OrgSession::start(&policy, Method::EmailCode, T0);
        assert_eq!(session.touch(&policy, T0 + 59 * MINUTE), None);
        assert_eq!(
            session.touch(&policy, T0 + HOUR),
            Some(T0 + HOUR + 14 * DAY)
        );
    }

    #[test]
    fn revocation_and_a_disabled_person_win() {
        let policy = SessionPolicy::default();
        let mut session = OrgSession::start(&policy, Method::Passkey, T0);
        assert_eq!(
            session.check(&policy, false, T0),
            Err(SessionRefusal::PersonDisabled)
        );
        session.revoked = true;
        assert_eq!(
            session.check(&policy, false, T0),
            Err(SessionRefusal::Revoked)
        );
    }

    #[test]
    fn a_sensitive_action_needs_a_passkey_of_less_than_five_minutes() {
        let policy = SessionPolicy::default();
        let mut session = OrgSession::start(&policy, Method::EmailCode, T0);
        assert!(!session.fresh_passkey(&policy, T0));
        session.prove(Method::Passkey, T0 + HOUR);
        assert!(session.fresh_passkey(&policy, T0 + HOUR + 5 * MINUTE));
        assert!(!session.fresh_passkey(&policy, T0 + HOUR + 5 * MINUTE + 1));
        assert!(!session.fresh_passkey(&policy, T0));
    }

    #[test]
    fn an_app_session_never_outlives_its_parent() {
        let policy = SessionPolicy::default();
        let session = OrgSession::start(&policy, Method::Passkey, T0);
        assert_eq!(app_session_expiry(&session, &policy), session.expires);
        for method in [Method::Passkey, Method::EmailCode, Method::Company] {
            assert_eq!(Method::parse(method.as_str()), Some(method));
        }
    }
}
