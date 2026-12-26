// The board, from the frontmatter alone: every TabKanbanCard by column in flow
// order, then by priority. A card with a broken claim is left out here, and
// listed by types.hql.
from tab.kanban import columns, issues_in, verdict

issues = cards | filter(c => verdict(c) == "yes") | List

columns()
| flat_map(name => issues_in(issues, name)
    | map(c => { column: name, priority: c.header.priority, issue: c.title }))
| Table(columns = ["column", "priority", "issue"])
| format(as = Markdown)
