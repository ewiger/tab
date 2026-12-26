// What Tab reads of a vault's boards, as data: the columns, and every card
// that claims to be a TabKanbanCard, in the board's order, with what is wrong
// with a broken claim. A card whose column is not one of the board's comes
// last. `tab` carries this program and the module inside its binary, and runs
// them with `hql`.
from tab.kanban import board_columns, claims, columns, issues_in, problems

claimed = cards | filter(c => claims(c)) | List
placed = columns() | flat_map(name => issues_in(claimed, name)) | List
unplaced = claimed
    | filter(c => not (columns() | any(name => c.header.column == name)))
    | sort(by = c => c.path)
    | List

{
    columns: board_columns() | map(c => { name: c.name, description: c.description }) | List,
    issues: [placed, unplaced]
        | flat_map(part => part)
        | map(c => {
            path: c.path,
            title: c.title,
            column: c.header.column,
            priority: c.header.priority,
            opened: c.header.opened,
            problems: problems(c),
          })
        | List,
}
