// Which cards are a TabKanbanCard: every card that claims to be one, and every
// issue card that does not yet, with what is wrong with each broken claim.
from tab.kanban import claims, problems, verdict

cards
| filter(c => claims(c) or c.path.starts_with("issues/0") or c.path.starts_with("issues/archive/0"))
| sort(by = c => c.path)
| map(c => {
    card: c.path,
    is_kanban_card: verdict(c),
    problems: match claims(c) { true => problems(c) | join("; "), false => "" },
  })
| Table(columns = ["card", "is_kanban_card", "problems"])
| format(as = Markdown)
