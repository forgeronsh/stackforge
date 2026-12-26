//! The phone of a person, where the urgent messages of the apps reach them: a number they gave
//! and proved with the code it received. No app sees it.

use rusqlite::{OptionalExtension as _, params};

use crate::store::{CODE_ATTEMPTS, MemberError, Members, SIGN_IN_CODE_TTL};
use crate::token::{fingerprint, new_code};

impl Members {
    /// The number a person proved; `None` when they gave none, or left.
    ///
    /// # Errors
    /// When the store fails.
    pub fn phone_of(&self, person: &str) -> Result<Option<String>, MemberError> {
        Ok(self
            .conn
            .query_row(
                "SELECT phone FROM person WHERE id = ?1 AND disabled = 0",
                params![person],
                |row| row.get(0),
            )
            .optional()?
            .flatten())
    }

    /// The code to send to the number a person gives as theirs; `None` when they asked for too
    /// many in the last hour. A new code replaces the last one.
    ///
    /// # Errors
    /// When the store fails.
    pub fn phone_code(
        &self,
        person: &str,
        phone: &str,
        now: i64,
    ) -> Result<Option<String>, MemberError> {
        if !self.may_send_code(&format!("phone:{person}"), now)? {
            return Ok(None);
        }
        let code = new_code()?;
        self.conn.execute(
            "INSERT OR REPLACE INTO phone_code (person, phone, code_sha256, expires) VALUES (?1, ?2, ?3, ?4)",
            params![person, phone, fingerprint(&code), now.saturating_add(SIGN_IN_CODE_TTL)],
        )?;
        Ok(Some(code))
    }

    /// Keeps the number once its code is given back; false when the code is wrong or too old.
    ///
    /// # Errors
    /// When the store fails.
    pub fn prove_phone(&self, person: &str, code: &str, now: i64) -> Result<bool, MemberError> {
        // The code of a number is that of its last request: right, in time, within 5 tries.
        let proved = self.conn.execute(
            "UPDATE person SET phone = (SELECT phone FROM phone_code WHERE person = ?1)
             WHERE id = ?1 AND EXISTS (SELECT 1 FROM phone_code WHERE person = ?1
               AND code_sha256 = ?2 AND expires > ?3 AND attempts < ?4)",
            params![person, fingerprint(code.trim()), now, CODE_ATTEMPTS],
        )? > 0;
        self.conn.execute(
            if proved {
                "DELETE FROM phone_code WHERE person = ?1"
            } else {
                "UPDATE phone_code SET attempts = attempts + 1 WHERE person = ?1"
            },
            params![person],
        )?;
        Ok(proved)
    }

    /// # Errors
    /// When the store fails.
    pub fn forget_phone(&self, person: &str) -> Result<(), MemberError> {
        self.conn
            .execute("DELETE FROM phone_code WHERE person = ?1", params![person])?;
        self.conn.execute(
            "UPDATE person SET phone = NULL WHERE id = ?1",
            params![person],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use sf_core::access::SessionPolicy;

    use super::*;

    #[test]
    fn a_number_is_kept_once_its_code_is_given_back() {
        let members = Members::memory(SessionPolicy::default()).unwrap();
        let ada = members
            .add_person("ada@acme.fr", Some("Ada"), false, 1)
            .unwrap();
        let phone = || members.phone_of(&ada).unwrap();
        let ask = |now| members.phone_code(&ada, "+33612345678", now).unwrap();
        let prove = |code: &str, now| members.prove_phone(&ada, code, now).unwrap();

        let old = ask(10).unwrap();
        assert!(!prove(&old, 10 + SIGN_IN_CODE_TTL), "too old");
        let code = ask(20).unwrap();
        let wrong = if code == "000000" { "000001" } else { "000000" };
        assert!(!prove(wrong, 21));
        assert_eq!(phone(), None);
        assert!(prove(&code, 22));
        assert!(!prove(&code, 23), "used up");
        assert_eq!(phone().as_deref(), Some("+33612345678"));

        let burnt = ask(30).unwrap();
        for _ in 0..CODE_ATTEMPTS {
            assert!(!prove(if burnt == wrong { "000002" } else { wrong }, 31));
        }
        assert!(!prove(&burnt, 32));
        assert!(ask(33).is_some() && ask(34).is_some());
        assert_eq!(ask(35), None, "five codes an hour");
        members.forget_phone(&ada).unwrap();
        assert_eq!(phone(), None);
    }
}
