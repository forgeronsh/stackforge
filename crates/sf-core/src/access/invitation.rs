//! Invitations: a member with `members.write` invites an address into teams; the mail carries a
//! one-time token (the store keeps its sha256). Seven days, one use, for that address only.

/// How long an invitation waits: seven days, the time of a week-end and a holiday.
pub const DEFAULT_TTL: i64 = 7 * 24 * 60 * 60;

/// Where an invitation stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InvitationStatus {
    Pending,
    Accepted,
    Revoked,
    Expired,
}

impl InvitationStatus {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Accepted => "accepted",
            Self::Revoked => "revoked",
            Self::Expired => "expired",
        }
    }
}

/// Why an invitation cannot be accepted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InvitationRefusal {
    AlreadyAccepted,
    Revoked,
    Expired,
    /// The person signing in proved another address than the one invited.
    OtherAddress,
}

impl InvitationRefusal {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::AlreadyAccepted => "already_accepted",
            Self::Revoked => "revoked",
            Self::Expired => "expired",
            Self::OtherAddress => "other_address",
        }
    }
}

/// An invitation, as the store keeps it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Invitation {
    pub email: String,
    pub created: i64,
    pub expires: i64,
    pub accepted: Option<i64>,
    pub revoked: bool,
}

impl Invitation {
    #[must_use]
    pub fn new(email: &str, now: i64) -> Self {
        Self {
            email: normalize_email(email),
            created: now,
            expires: now.saturating_add(DEFAULT_TTL),
            accepted: None,
            revoked: false,
        }
    }

    #[must_use]
    pub const fn status(&self, now: i64) -> InvitationStatus {
        if self.accepted.is_some() {
            InvitationStatus::Accepted
        } else if self.revoked {
            InvitationStatus::Revoked
        } else if now >= self.expires {
            InvitationStatus::Expired
        } else {
            InvitationStatus::Pending
        }
    }

    /// Whether the person who proved `email` at `now` may accept it.
    ///
    /// # Errors
    /// Why not.
    pub fn check_accept(&self, email: &str, now: i64) -> Result<(), InvitationRefusal> {
        match self.status(now) {
            InvitationStatus::Accepted => Err(InvitationRefusal::AlreadyAccepted),
            InvitationStatus::Revoked => Err(InvitationRefusal::Revoked),
            InvitationStatus::Expired => Err(InvitationRefusal::Expired),
            InvitationStatus::Pending if normalize_email(email) != self.email => {
                Err(InvitationRefusal::OtherAddress)
            }
            InvitationStatus::Pending => Ok(()),
        }
    }
}

/// An address as the directory compares it: trimmed, lowercase. The local part is
/// case-sensitive in theory and never in practice.
#[must_use]
pub fn normalize_email(email: &str) -> String {
    email.trim().to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_797_500_000;

    #[test]
    fn waits_seven_days_for_its_address() {
        let invitation = Invitation::new(" Camille@Example.com ", T0);
        assert_eq!(invitation.email, "camille@example.com");
        assert_eq!(invitation.status(T0), InvitationStatus::Pending);
        assert_eq!(invitation.check_accept("CAMILLE@example.com", T0), Ok(()));
        assert_eq!(
            invitation.check_accept("other@example.com", T0),
            Err(InvitationRefusal::OtherAddress)
        );
        assert_eq!(
            invitation.check_accept("camille@example.com", T0 + DEFAULT_TTL),
            Err(InvitationRefusal::Expired)
        );
    }

    #[test]
    fn is_used_once_and_can_be_revoked() {
        let mut invitation = Invitation::new("a@b.c", T0);
        invitation.revoked = true;
        assert_eq!(
            invitation.check_accept("a@b.c", T0),
            Err(InvitationRefusal::Revoked)
        );
        invitation.accepted = Some(T0);
        assert_eq!(invitation.status(T0), InvitationStatus::Accepted);
        assert_eq!(
            invitation.check_accept("a@b.c", T0),
            Err(InvitationRefusal::AlreadyAccepted)
        );
    }
}
