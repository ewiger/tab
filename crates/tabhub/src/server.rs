//! The TabHub HTTP API.
//!
//! Every endpoint but `/api/health` needs a signed-in person: a request
//! carries Supabase's access token as `Authorization: Bearer <token>`, and is
//! answered `401` without a valid one.

use std::sync::Arc;

use axum::extract::{FromRequestParts, Path, Query, State};
use axum::http::request::Parts;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use tabhub_store::{Name, Organization, Page, PersonId, Profile, Project, Slug, Store};

use crate::auth::Verifier;

/// The address `tabhub serve` listens on by default, beside a local `tab`
/// server on port 7340.
pub const DEFAULT_ADDR: &str = "127.0.0.1:7350";

/// What the handlers share.
#[derive(Clone)]
pub struct AppState {
    pub store: Store,
    pub verifier: Arc<Verifier>,
}

/// The body of `GET /api/health`. `mode` tells the UI it runs hosted.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Health {
    pub name: String,
    pub version: String,
    pub mode: String,
}

/// An error as the API answers it: a status and `{"error": "..."}`.
#[derive(Debug)]
pub struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }

    fn unauthorized(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, message)
    }

    fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut response = (
            self.status,
            Json(serde_json::json!({ "error": self.message })),
        )
            .into_response();
        if self.status == StatusCode::UNAUTHORIZED {
            response.headers_mut().insert(
                header::WWW_AUTHENTICATE,
                header::HeaderValue::from_static("Bearer"),
            );
        }
        response
    }
}

impl From<tabhub_store::Error> for ApiError {
    fn from(e: tabhub_store::Error) -> Self {
        use tabhub_store::Error as E;
        match e {
            E::NotFound => Self::new(StatusCode::NOT_FOUND, "not found"),
            E::Forbidden => Self::new(StatusCode::FORBIDDEN, "not allowed"),
            E::Taken(slug) => Self::new(StatusCode::CONFLICT, format!("{slug} is already taken")),
            // The details stay in the server's log, not in the answer.
            E::Database(e) => {
                eprintln!("tabhub: database: {e}");
                Self::new(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "the database is unavailable",
                )
            }
            E::Corrupt(what) => {
                eprintln!("tabhub: unreadable value in the database: {what}");
                Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal error")
            }
        }
    }
}

/// The signed-in person a request is made by.
pub struct Person(pub PersonId);

impl FromRequestParts<AppState> for Person {
    type Rejection = ApiError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let value = parts
            .headers
            .get(header::AUTHORIZATION)
            .ok_or_else(|| ApiError::unauthorized("sign in first"))?
            .to_str()
            .map_err(|_| ApiError::unauthorized("the authorization header is not text"))?;
        let token = value
            .strip_prefix("Bearer ")
            .ok_or_else(|| ApiError::unauthorized("the authorization is not a bearer token"))?;
        state
            .verifier
            .verify(token.trim())
            .await
            .map(Person)
            .map_err(|e| ApiError::unauthorized(e.to_string()))
    }
}

/// Where a listing starts.
#[derive(Debug, Deserialize)]
pub struct PageQuery {
    #[serde(default)]
    offset: i64,
}

#[derive(Debug, Deserialize)]
pub struct NewOrganization {
    slug: String,
    name: String,
}

#[derive(Debug, Deserialize)]
pub struct NewProject {
    slug: String,
    name: String,
    #[serde(default)]
    git_remote: Option<String>,
}

fn slug(s: &str) -> Result<Slug, ApiError> {
    Slug::parse(s).map_err(|e| ApiError::bad_request(e.to_string()))
}

fn name(s: &str) -> Result<Name, ApiError> {
    Name::parse(s).map_err(|e| ApiError::bad_request(e.to_string()))
}

async fn health() -> Json<Health> {
    Json(Health {
        name: "tabhub".to_owned(),
        version: env!("CARGO_PKG_VERSION").to_owned(),
        mode: "hub".to_owned(),
    })
}

async fn me(State(s): State<AppState>, Person(p): Person) -> Result<Json<Profile>, ApiError> {
    Ok(Json(s.store.profile(p).await?))
}

async fn organizations(
    State(s): State<AppState>,
    Person(p): Person,
    Query(q): Query<PageQuery>,
) -> Result<Json<Page<Organization>>, ApiError> {
    Ok(Json(s.store.organizations(p, q.offset).await?))
}

async fn create_organization(
    State(s): State<AppState>,
    Person(p): Person,
    Json(body): Json<NewOrganization>,
) -> Result<(StatusCode, Json<Organization>), ApiError> {
    let org = s
        .store
        .create_organization(p, &slug(&body.slug)?, &name(&body.name)?)
        .await?;
    Ok((StatusCode::CREATED, Json(org)))
}

async fn projects(
    State(s): State<AppState>,
    Person(p): Person,
    Query(q): Query<PageQuery>,
) -> Result<Json<Page<Project>>, ApiError> {
    Ok(Json(s.store.projects(p, q.offset).await?))
}

/// The longest Git remote a project may name.
const MAX_REMOTE_LEN: usize = 2048;

async fn create_project(
    State(s): State<AppState>,
    Person(p): Person,
    Path(org): Path<String>,
    Json(body): Json<NewProject>,
) -> Result<(StatusCode, Json<Project>), ApiError> {
    let remote = body
        .git_remote
        .as_deref()
        .map(str::trim)
        .filter(|r| !r.is_empty());
    if remote.is_some_and(|r| r.len() > MAX_REMOTE_LEN) {
        return Err(ApiError::bad_request("the Git remote is too long"));
    }
    let project = s
        .store
        .create_project(
            p,
            &slug(&org)?,
            &slug(&body.slug)?,
            &name(&body.name)?,
            remote,
        )
        .await?;
    Ok((StatusCode::CREATED, Json(project)))
}

/// The API's routes.
pub fn router(state: AppState) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/me", get(me))
        .route(
            "/api/organizations",
            get(organizations).post(create_organization),
        )
        .route("/api/organizations/{org}/projects", post(create_project))
        .route("/api/hub/projects", get(projects))
        .with_state(state)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::tests::{ada_token, test_keys};
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    /// A router whose store would connect on first use to a database that is
    /// not there, so a test that reaches the store fails loudly.
    fn app() -> Router {
        let store = Store::connect_lazy("postgres://nobody@127.0.0.1:1/none")
            .unwrap_or_else(|e| panic!("store: {e}"));
        router(AppState {
            store,
            verifier: Arc::new(Verifier::with_keys(test_keys())),
        })
    }

    async fn call(req: Request<Body>) -> (StatusCode, serde_json::Value) {
        let res = app()
            .oneshot(req)
            .await
            .unwrap_or_else(|e| panic!("call: {e}"));
        let status = res.status();
        let bytes = res
            .into_body()
            .collect()
            .await
            .unwrap_or_else(|e| panic!("body: {e}"))
            .to_bytes();
        let json = serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null);
        (status, json)
    }

    fn get(uri: &str, token: Option<&str>) -> Request<Body> {
        let mut b = Request::builder().uri(uri);
        if let Some(t) = token {
            b = b.header(header::AUTHORIZATION, format!("Bearer {t}"));
        }
        b.body(Body::empty())
            .unwrap_or_else(|e| panic!("request: {e}"))
    }

    #[tokio::test]
    async fn health_says_it_is_the_hub() {
        let (status, body) = call(get("/api/health", None)).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(body["name"], "tabhub");
        assert_eq!(body["mode"], "hub");
    }

    #[tokio::test]
    async fn a_request_without_a_token_is_unauthorized() {
        for uri in ["/api/me", "/api/organizations", "/api/hub/projects"] {
            let (status, body) = call(get(uri, None)).await;
            assert_eq!(status, StatusCode::UNAUTHORIZED, "{uri}");
            assert!(body["error"].is_string(), "{uri}");
        }
    }

    #[tokio::test]
    async fn a_request_with_a_bad_token_is_unauthorized() {
        let (status, _) = call(get("/api/me", Some("not.a.token"))).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
    }

    #[tokio::test]
    async fn a_valid_token_reaches_the_store() {
        // The store is unreachable here, so getting past authentication shows
        // up as the database being unavailable.
        let (status, _) = call(get("/api/me", Some(&ada_token()))).await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    }

    #[tokio::test]
    async fn an_invalid_slug_is_a_bad_request() {
        let req = Request::builder()
            .method("POST")
            .uri("/api/organizations")
            .header(header::AUTHORIZATION, format!("Bearer {}", ada_token()))
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"slug":"Not A Slug","name":"x"}"#))
            .unwrap_or_else(|e| panic!("request: {e}"));
        let (status, _) = call(req).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }
}
