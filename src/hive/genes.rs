//! A genome's genes: the rows of the first Markdown table in its body whose
//! header has a `Gene` column.

use serde::Serialize;

use crate::hive::frontmatter::says_yes;

/// One gene, as a row of its genome's table.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Gene {
    /// The text of the `Gene` cell, with each wikilink reduced to its label,
    /// else its heading, else its page.
    pub name: String,
    /// The `Contract` cell, or empty.
    pub contract: String,
    /// Whether the `Active` cell starts with `yes`; `None` without the
    /// column.
    pub active: Option<bool>,
    /// Whether the `Expressed` cell starts with `yes`; `None` without the
    /// column.
    pub expressed: Option<bool>,
    /// The `Record` cell, or empty.
    pub record: String,
}

/// Where each known column sits in a table.
#[derive(Debug, Default)]
struct Columns {
    gene: Option<usize>,
    contract: Option<usize>,
    active: Option<usize>,
    expressed: Option<usize>,
    record: Option<usize>,
}

impl Columns {
    fn of(header: &[String]) -> Self {
        let mut columns = Self::default();
        for (i, cell) in header.iter().enumerate() {
            let name = cell.trim_matches(|c: char| c == '*' || c == '_' || c.is_whitespace());
            let slot = match name.to_lowercase().as_str() {
                "gene" => &mut columns.gene,
                "contract" => &mut columns.contract,
                "active" => &mut columns.active,
                "expressed" => &mut columns.expressed,
                "record" => &mut columns.record,
                _ => continue,
            };
            slot.get_or_insert(i);
        }
        columns
    }
}

/// Whether a line is a table's delimiter row, such as `|---|:--:|`.
fn is_delimiter(line: &str) -> bool {
    let line = line.trim();
    line.contains('-')
        && line
            .chars()
            .all(|c| matches!(c, '|' | '-' | ':' | ' ' | '\t'))
        && split_cells(line).iter().all(|cell| {
            let cell = cell.trim().trim_matches(':');
            !cell.is_empty() && cell.chars().all(|c| c == '-')
        })
}

/// A table row's cells. A `|` inside a code span or a wikilink, or escaped
/// as `\|`, does not split.
fn split_cells(line: &str) -> Vec<String> {
    let line = line.trim();
    let line = line.strip_prefix('|').unwrap_or(line);
    let mut cells = Vec::new();
    let mut cell = String::new();
    let mut code = false;
    let mut link = 0usize;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\\' if chars.peek() == Some(&'|') => {
                cell.push('|');
                chars.next();
            }
            '`' => {
                code = !code;
                cell.push(c);
            }
            '[' if !code && chars.peek() == Some(&'[') => {
                link += 1;
                cell.push_str("[[");
                chars.next();
            }
            ']' if !code && link > 0 && chars.peek() == Some(&']') => {
                link -= 1;
                cell.push_str("]]");
                chars.next();
            }
            '|' if !code && link == 0 => cells.push(std::mem::take(&mut cell)),
            _ => cell.push(c),
        }
    }
    if !cell.trim().is_empty() {
        cells.push(cell);
    }
    cells.into_iter().map(|c| c.trim().to_owned()).collect()
}

/// A wikilink's inside, reduced to its label, else its heading, else its
/// page.
fn reduce_link(inner: &str) -> &str {
    if let Some((_, label)) = inner.split_once('|') {
        return label.trim();
    }
    match inner.split_once('#') {
        Some((page, heading)) => {
            let heading = heading.trim().trim_start_matches('^');
            if heading.is_empty() {
                page.trim()
            } else {
                heading
            }
        }
        None => inner.trim(),
    }
}

/// A cell's text with every wikilink reduced.
fn reduce(cell: &str) -> String {
    let mut out = String::new();
    let mut rest = cell;
    while let Some(start) = rest.find("[[") {
        let Some(len) = rest.get(start + 2..).and_then(|after| after.find("]]")) else {
            break;
        };
        let before = rest.get(..start).unwrap_or_default();
        out.push_str(before.strip_suffix('!').unwrap_or(before));
        out.push_str(reduce_link(
            rest.get(start + 2..start + 2 + len).unwrap_or_default(),
        ));
        rest = rest.get(start + 4 + len..).unwrap_or_default();
    }
    out.push_str(rest);
    out.trim().to_owned()
}

/// The genes of a genome's body. A body without a table that has a `Gene`
/// column has none.
pub fn parse_genes(body: &str) -> Vec<Gene> {
    let lines: Vec<&str> = body.lines().collect();
    let mut fence: Option<&str> = None;
    let mut i = 0;
    while i < lines.len() {
        let line = lines.get(i).copied().unwrap_or_default();
        let trimmed = line.trim_start();
        if let Some(open) = fence {
            if trimmed.starts_with(open) {
                fence = None;
            }
            i += 1;
            continue;
        }
        if let Some(open) = ["```", "~~~"].into_iter().find(|f| trimmed.starts_with(f)) {
            fence = Some(open);
            i += 1;
            continue;
        }
        let next = lines.get(i + 1).copied().unwrap_or_default();
        if !(line.contains('|') && is_delimiter(next)) {
            i += 1;
            continue;
        }
        let columns = Columns::of(&split_cells(line));
        let mut end = i + 2;
        while lines
            .get(end)
            .is_some_and(|row| row.contains('|') && !row.trim().is_empty())
        {
            end += 1;
        }
        if let Some(gene) = columns.gene {
            let rows = lines.get(i + 2..end).unwrap_or_default();
            return rows
                .iter()
                .filter_map(|row| gene_of(&columns, gene, &split_cells(row)))
                .collect();
        }
        i = end;
    }
    Vec::new()
}

fn gene_of(columns: &Columns, gene: usize, cells: &[String]) -> Option<Gene> {
    let cell = |column: Option<usize>| column.and_then(|i| cells.get(i)).map(String::as_str);
    let name = reduce(cell(Some(gene))?);
    if name.is_empty() {
        return None;
    }
    let flag = |column: Option<usize>| column.map(|i| cells.get(i).is_some_and(|t| says_yes(t)));
    Some(Gene {
        name,
        contract: cell(columns.contract).unwrap_or_default().to_owned(),
        active: flag(columns.active),
        expressed: flag(columns.expressed),
        record: cell(columns.record).unwrap_or_default().to_owned(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_first_table_with_a_gene_column_is_read() {
        let body = "\
| A | B |
|---|---|
| 1 | 2 |

```
| Gene | Active |
|---|---|
| fenced | yes |
```

| Gene | Contract | Active | Expressed | Record |
|:---|---|:-:|---|---|
| [[tab#Identity]] | One member, kept apart | yes | yes | TAB-0001 |
| [[tab#Hive|The hive]] | Shown and checked | yes | no | TAB-0008 |
| [[relay]] | Live `a|b` delivery | no, deferred | no | TAB-0006 |

| Gene | Active |
|---|---|
| later | yes |
";
        let genes = parse_genes(body);
        let names: Vec<&str> = genes.iter().map(|g| g.name.as_str()).collect();
        assert_eq!(names, ["Identity", "The hive", "relay"]);
        assert_eq!(genes[0].active, Some(true));
        assert_eq!(genes[1].expressed, Some(false));
        assert_eq!(genes[2].active, Some(false));
        assert_eq!(genes[2].contract, "Live `a|b` delivery");
        assert_eq!(genes[0].record, "TAB-0001");
    }

    #[test]
    fn missing_columns_read_as_null_or_empty() {
        let genes = parse_genes("| Gene |\n|---|\n| [[g#Founding idea]] |\n");
        assert_eq!(
            genes,
            [Gene {
                name: "Founding idea".into(),
                contract: String::new(),
                active: None,
                expressed: None,
                record: String::new(),
            }]
        );
    }

    #[test]
    fn a_body_without_a_gene_table_has_no_genes() {
        assert!(parse_genes("# Title\n\n| A |\n|---|\n| x |\n").is_empty());
        assert!(parse_genes("").is_empty());
    }
}
