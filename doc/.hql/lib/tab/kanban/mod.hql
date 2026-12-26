/// The Kanban board's types: what makes a card of the vault an issue on the
/// board, read from its frontmatter.
module tab.kanban

import core
import doc

/// A column of the board, and what an issue in it is.
type BoardColumn = {
    name        : String
    description : String
}

/// The board's columns, in flow order. This is the one place they are listed.
fn board_columns() : List<BoardColumn> = [
    BoardColumn(name = "backlog", description = "Captured, not yet prioritized."),
    BoardColumn(name = "todo", description = "Prioritized and ready to work on."),
    BoardColumn(name = "doing", description = "Being worked on."),
    BoardColumn(name = "done", description = "Completed."),
]

/// The names of the board's columns, in flow order.
fn columns() : List<String> = board_columns() | map(c => c.name) | List

/// The name of a column of the board.
trait Column : Validator { }

impl Column for String {
    fn validate(self) : Bool = columns().contains(self)
}

/// The frontmatter of an issue on the board.
///
/// The type is open: it states the fields the board needs, and a card may
/// carry any others. `type: TabKanbanCard` is the author's claim, and the
/// rules are what the claim has to live up to.
///
/// Read it with `validate(TabKanbanCard)`, or with `verdict` below. A type
/// pattern in a `match` checks the fields and not the rules, so it would
/// accept a column that does not exist.
type TabKanbanCard : DataContract = {
    type      : String
    column    : Column
    opened    : Date
    priority? : Int

    require type == "TabKanbanCard" as claims_the_type
    require priority? >= 1 as priority_from_one
    require column != "done" => priority? as open_issue_has_priority
}

/// The issues of one column, in the board's order: by priority, then by path.
/// A card with no
/// priority comes last. Done issues have none, and run newest first.
fn issues_in(cards: List<Card>, column: String) : List<Card> = match column == "done" {
    true => cards
        | filter(c => c.header.column == column)
        | sort(by = (a, b) => compare(b.path.split("/").last().unwrap_or(""), a.path.split("/").last().unwrap_or("")))
        | List,
    false => cards
        | filter(c => c.header.column == column)
        | sort(by = c => c.path)
        | sort(by = c => match c.header.priority { some(Int p) => p, _ => 1000000000 })
        | List,
}

/// Whether a card says it is an issue on the board, true or not.
fn claims(card: Card) : Bool = card.header.type == "TabKanbanCard"

/// Everything that keeps a card from being a `TabKanbanCard`, in words.
/// Empty for a card that is one.
fn problems(card: Card) : List<String> =
    match card.header | validate(TabKanbanCard) {
        ok(_) => [],
        err(e) => e.violations | map(v => v.message) | List,
    }

/// Whether a card is a `TabKanbanCard`: `yes`; `broken`, when it claims to be
/// one and is not; or `no`, when it makes no claim.
fn verdict(card: Card) : String = match claims(card) {
    false => "no",
    true => match problems(card).size() == 0 {
        true => "yes",
        false => "broken",
    },
}
