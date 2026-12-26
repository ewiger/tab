//! Verifying the access tokens Supabase Auth signs.
//!
//! TabHub trusts a request only when it carries an access token that Supabase
//! signed with one of the project's asymmetric signing keys. The public keys
//! come from Supabase's JWKS endpoint. A token naming a key the server does not
//! know makes it fetch the keys again, at most once in [`REFRESH_EVERY`], so
//! that a key rotation is picked up without letting a stream of bad tokens
//! hammer Supabase.

use std::time::{Duration, Instant};

use crate::store::PersonId;
use jsonwebtoken::jwk::JwkSet;
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header};
use serde::Deserialize;
use tokio::sync::RwLock;

/// The audience Supabase gives the tokens of signed-in people.
pub const AUDIENCE: &str = "authenticated";

/// The shortest time between two fetches of the signing keys.
pub const REFRESH_EVERY: Duration = Duration::from_secs(30);

/// Why a token was refused.
#[derive(Debug, thiserror::Error)]
pub enum AuthError {
    #[error("the token is malformed: {0}")]
    Malformed(String),
    #[error("the token is signed with {0:?}, which TabHub does not accept")]
    Algorithm(Algorithm),
    #[error("the token names no signing key")]
    NoKeyId,
    #[error("the token names an unknown signing key")]
    UnknownKey,
    #[error("the token is invalid: {0}")]
    Invalid(String),
    #[error("could not fetch the signing keys: {0}")]
    Fetch(String),
}

#[derive(Debug, Deserialize)]
struct Claims {
    sub: uuid::Uuid,
}

struct Keys {
    set: JwkSet,
    fetched: Option<Instant>,
}

/// Verifies access tokens against a set of public signing keys.
pub struct Verifier {
    keys: RwLock<Keys>,
    /// Where the keys are fetched from; `None` for a fixed set.
    jwks_url: Option<String>,
    http: reqwest::Client,
}

impl Verifier {
    /// A verifier over a fixed set of keys, which never fetches.
    pub fn with_keys(set: JwkSet) -> Self {
        Self {
            keys: RwLock::new(Keys { set, fetched: None }),
            jwks_url: None,
            http: reqwest::Client::new(),
        }
    }

    /// A verifier over the keys of the Supabase project at `supabase_url`,
    /// fetched now from its JWKS endpoint.
    pub async fn for_supabase(supabase_url: &str) -> Result<Self, AuthError> {
        let url = format!(
            "{}/auth/v1/.well-known/jwks.json",
            supabase_url.trim_end_matches('/')
        );
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| AuthError::Fetch(e.to_string()))?;
        let set = fetch(&http, &url).await?;
        if set.keys.is_empty() {
            return Err(AuthError::Fetch(format!(
                "{url} lists no signing keys; give the local stack one with \
                 `supabase gen signing-key --algorithm ES256`"
            )));
        }
        Ok(Self {
            keys: RwLock::new(Keys {
                set,
                fetched: Some(Instant::now()),
            }),
            jwks_url: Some(url),
            http,
        })
    }

    /// The person a token names, if the token is valid.
    pub async fn verify(&self, token: &str) -> Result<PersonId, AuthError> {
        let header = decode_header(token).map_err(|e| AuthError::Malformed(e.to_string()))?;
        // Only asymmetric algorithms: a token signed with a shared secret is
        // refused, whatever its key id says.
        if !matches!(header.alg, Algorithm::ES256 | Algorithm::RS256) {
            return Err(AuthError::Algorithm(header.alg));
        }
        let kid = header.kid.ok_or(AuthError::NoKeyId)?;
        let key = match self.key(&kid).await {
            Some(key) => key,
            None => {
                self.refresh().await?;
                self.key(&kid).await.ok_or(AuthError::UnknownKey)?
            }
        };
        let mut validation = Validation::new(header.alg);
        validation.set_audience(&[AUDIENCE]);
        validation.set_required_spec_claims(&["exp", "sub", "aud"]);
        let data = decode::<Claims>(token, &key, &validation)
            .map_err(|e| AuthError::Invalid(e.to_string()))?;
        Ok(PersonId::new(data.claims.sub))
    }

    async fn key(&self, kid: &str) -> Option<DecodingKey> {
        let keys = self.keys.read().await;
        let jwk = keys.set.find(kid)?;
        DecodingKey::from_jwk(jwk).ok()
    }

    /// Fetches the keys again, unless they were fetched within
    /// [`REFRESH_EVERY`] or the set is fixed.
    async fn refresh(&self) -> Result<(), AuthError> {
        let Some(url) = &self.jwks_url else {
            return Ok(());
        };
        let mut keys = self.keys.write().await;
        if keys.fetched.is_some_and(|t| t.elapsed() < REFRESH_EVERY) {
            return Ok(());
        }
        keys.fetched = Some(Instant::now());
        keys.set = fetch(&self.http, url).await?;
        Ok(())
    }
}

async fn fetch(http: &reqwest::Client, url: &str) -> Result<JwkSet, AuthError> {
    http.get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| AuthError::Fetch(e.to_string()))?
        .json::<JwkSet>()
        .await
        .map_err(|e| AuthError::Fetch(e.to_string()))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use jsonwebtoken::{EncodingKey, Header, encode};
    use serde_json::json;

    /// A P-256 key made for these tests and used nowhere else.
    const TEST_KEY: &str = "-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgxpuoeB9AC8cz/0s7
v37EIPCc1vmfdJLUuFO7w6IZY+qhRANCAAQ3RozEDTBfTFMiWFGdypByDlnj9iXn
d6JP7aMLBoNL/8y61QMfdCBDjvlTxJCmokTUufJZSdIpcqaKPOxe3aP9
-----END PRIVATE KEY-----";
    pub(crate) const TEST_KID: &str = "test-key";
    pub(crate) const ADA: &str = "11111111-1111-1111-1111-111111111111";

    pub(crate) fn test_keys() -> JwkSet {
        serde_json::from_value(json!({ "keys": [{
            "kty": "EC", "crv": "P-256", "alg": "ES256", "use": "sig", "kid": TEST_KID,
            "x": "N0aMxA0wX0xTIlhRncqQcg5Z4_Yl53eiT-2jCwaDS_8",
            "y": "zLrVAx90IEOO-VPEkKaiRNS58llJ0ilypoo87F7do_0"
        }]}))
        .unwrap_or_else(|e| panic!("test keys: {e}"))
    }

    pub(crate) fn now() -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0)
    }

    pub(crate) fn token(claims: serde_json::Value, kid: Option<&str>) -> String {
        let mut header = Header::new(Algorithm::ES256);
        header.kid = kid.map(str::to_owned);
        let key = EncodingKey::from_ec_pem(TEST_KEY.as_bytes())
            .unwrap_or_else(|e| panic!("test key: {e}"));
        encode(&header, &claims, &key).unwrap_or_else(|e| panic!("encode: {e}"))
    }

    pub(crate) fn ada_token() -> String {
        token(
            json!({ "sub": ADA, "aud": AUDIENCE, "exp": now() + 600, "role": "authenticated" }),
            Some(TEST_KID),
        )
    }

    #[tokio::test]
    async fn a_valid_token_names_its_person() {
        let v = Verifier::with_keys(test_keys());
        let person = v.verify(&ada_token()).await;
        assert_eq!(
            person.map(|p| p.uuid().to_string()).ok(),
            Some(ADA.to_owned())
        );
    }

    #[tokio::test]
    async fn an_expired_token_is_refused() {
        let v = Verifier::with_keys(test_keys());
        let t = token(
            json!({ "sub": ADA, "aud": AUDIENCE, "exp": now() - 3600 }),
            Some(TEST_KID),
        );
        assert!(matches!(v.verify(&t).await, Err(AuthError::Invalid(_))));
    }

    #[tokio::test]
    async fn a_token_for_another_audience_is_refused() {
        let v = Verifier::with_keys(test_keys());
        let t = token(
            json!({ "sub": ADA, "aud": "anon", "exp": now() + 600 }),
            Some(TEST_KID),
        );
        assert!(matches!(v.verify(&t).await, Err(AuthError::Invalid(_))));
    }

    #[tokio::test]
    async fn a_token_for_an_unknown_key_is_refused() {
        let v = Verifier::with_keys(test_keys());
        let t = token(
            json!({ "sub": ADA, "aud": AUDIENCE, "exp": now() + 600 }),
            Some("other"),
        );
        assert!(matches!(v.verify(&t).await, Err(AuthError::UnknownKey)));
        let t = token(
            json!({ "sub": ADA, "aud": AUDIENCE, "exp": now() + 600 }),
            None,
        );
        assert!(matches!(v.verify(&t).await, Err(AuthError::NoKeyId)));
    }

    #[tokio::test]
    async fn a_token_signed_with_a_shared_secret_is_refused() {
        let v = Verifier::with_keys(test_keys());
        let mut header = Header::new(Algorithm::HS256);
        header.kid = Some(TEST_KID.to_owned());
        let t = encode(
            &header,
            &json!({ "sub": ADA, "aud": AUDIENCE, "exp": now() + 600 }),
            &EncodingKey::from_secret(b"super-secret-jwt-token-with-at-least-32-characters-long")
                .unwrap_or_else(|e| panic!("secret: {e}")),
        )
        .unwrap_or_else(|e| panic!("encode: {e}"));
        assert!(matches!(
            v.verify(&t).await,
            Err(AuthError::Algorithm(Algorithm::HS256))
        ));
    }

    #[tokio::test]
    async fn garbage_is_malformed() {
        let v = Verifier::with_keys(test_keys());
        assert!(matches!(
            v.verify("not.a.token").await,
            Err(AuthError::Malformed(_))
        ));
    }
}
