//! TabHub's domain model.
//!
//! The core has no dependency on a particular agent runtime, communication
//! provider, or knowledge storage backend. Those sit behind the knowledge and
//! communication interfaces, which later crates implement.

#![forbid(unsafe_code)]

/// The version of the core, as the workspace declares it.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Whether a member is a person or an agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MemberKind {
    Human,
    Agent,
}

/// The identity of a participant in a project: a human or an agent.
///
/// An agent's member identity is independent of the runtime that executes
/// it. An agent that ran through one runtime and resumes through another is
/// the same member, with the same roles and the same access to knowledge.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct MemberId(String);

/// A running instance of an agent. Agent Relay or the runtime owns it, and
/// TabHub only displays it.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct RuntimeSessionId(String);

/// A context for collaborative work on one subject, owned by TabHub. It can
/// outlive every runtime session that took part in it.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct CollaborationSessionId(String);

macro_rules! string_id {
    ($t:ty) => {
        impl $t {
            /// Wraps an identifier.
            pub fn new(id: impl Into<String>) -> Self {
                Self(id.into())
            }

            /// The identifier as text.
            pub fn as_str(&self) -> &str {
                &self.0
            }
        }
    };
}

string_id!(MemberId);
string_id!(RuntimeSessionId);
string_id!(CollaborationSessionId);

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn identities_keep_their_text() {
        assert_eq!(MemberId::new("architect").as_str(), "architect");
        assert_eq!(RuntimeSessionId::new("claude-12").as_str(), "claude-12");
        assert_eq!(
            CollaborationSessionId::new("spec-review").as_str(),
            "spec-review"
        );
    }
}
