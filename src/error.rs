//! The one error type of the work the API and the command line share, with
//! the class of failure that decides an HTTP status.

use std::fmt;

/// The class of a failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorKind {
    /// The request was malformed: HTTP 400.
    BadRequest,
    /// The request was understood and refused: HTTP 403.
    Forbidden,
    /// No such project, discussion, event or card: HTTP 404.
    NotFound,
    /// The request cannot be served in the current state, such as a person's
    /// name that is not set yet: HTTP 409.
    Conflict,
    /// Something failed that the caller cannot fix: HTTP 500.
    Internal,
}

/// A failure, with a message for a person and, for a refused card write,
/// the reason as a short code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error {
    pub kind: ErrorKind,
    pub message: String,
    pub reason: Option<&'static str>,
}

impl Error {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            reason: None,
        }
    }

    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::BadRequest, message)
    }

    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Forbidden, message)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::NotFound, message)
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Conflict, message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Internal, message)
    }

    /// The same error, with a reason code.
    pub fn with_reason(mut self, reason: &'static str) -> Self {
        self.reason = Some(reason);
        self
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Error {}

impl From<crate::projects::RegistryError> for Error {
    fn from(e: crate::projects::RegistryError) -> Self {
        Self::internal(e.to_string())
    }
}

impl From<crate::config::NoConfigDir> for Error {
    fn from(e: crate::config::NoConfigDir) -> Self {
        Self::internal(e.to_string())
    }
}

impl From<crate::settings::SettingsError> for Error {
    fn from(e: crate::settings::SettingsError) -> Self {
        Self::internal(e.to_string())
    }
}

impl From<crate::discussion::Error> for Error {
    fn from(e: crate::discussion::Error) -> Self {
        Self::internal(e.to_string())
    }
}

/// The result of the shared work.
pub type Result<T, E = Error> = std::result::Result<T, E>;
