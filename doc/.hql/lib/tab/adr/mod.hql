/// The proposals' type: what makes a card of the vault a decision record, read
/// from its frontmatter.
module tab.adr

import core
import doc

/// Where a record stands, and what that means.
type AdrStatus = {
    name        : String
    description : String
}

/// The statuses of a record. This is the one place they are listed.
fn adr_statuses() : List<AdrStatus> = [
    AdrStatus(name = "drafted", description = "Written, with open questions still listed."),
    AdrStatus(name = "accepted", description = "Every open question answered, and the design frozen."),
    AdrStatus(name = "rejected", description = "Considered and not adopted."),
    AdrStatus(name = "deferred", description = "Set aside for now, and may return."),
    AdrStatus(name = "withdrawn", description = "Retracted by its author."),
    AdrStatus(name = "superseded", description = "Replaced by a later proposal, which it names."),
]

/// The names of the statuses.
fn statuses() : List<String> = adr_statuses() | map(s => s.name) | List

/// The name of a status.
trait Status : Validator { }

impl Status for String {
    fn validate(self) : Bool = statuses().contains(self)
}

/// The frontmatter of a proposal.
///
/// The type is open: a card may carry other fields. `type: TabAdrCard` is the
/// author's claim, and the rules are what the claim has to live up to. Read it
/// with `validate(TabAdrCard)`, or with `verdict` below: a type pattern in a
/// `match` checks the fields and not the rules.
type TabAdrCard : DataContract = {
    type           : String
    status         : Status
    created        : Date
    source         : String
    superseded_by? : String

    require type == "TabAdrCard" as claims_the_type
    require status == "superseded" => superseded_by? as superseded_names_its_successor
}

/// Whether a card says it is a proposal, true or not.
fn claims(card: Card) : Bool = card.header.type == "TabAdrCard"

/// Everything that keeps a card from being a `TabAdrCard`, in words. Empty for
/// a card that is one.
fn problems(card: Card) : List<String> =
    match card.header | validate(TabAdrCard) {
        ok(_) => [],
        err(e) => e.violations | map(v => v.message) | List,
    }

/// Whether a card is a `TabAdrCard`: `yes`; `broken`, when it claims to be one
/// and is not; or `no`, when it makes no claim.
fn verdict(card: Card) : String = match claims(card) {
    false => "no",
    true => match problems(card).size() == 0 {
        true => "yes",
        false => "broken",
    },
}
