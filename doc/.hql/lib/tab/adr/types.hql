// Which cards are a TabAdrCard: every card that claims to be one, and every
// proposal that does not yet, with what is wrong with each broken claim.
// The template is left out: its date is a placeholder.
import regex
from tab.adr import claims, problems, verdict

cards
| filter(c => c.path != "proposals/TEMPLATE.md")
| filter(c => claims(c) or regex.is_match(c.path, "^proposals/TAB-[0-9]{4}/index\\.hmd$"))
| sort(by = c => c.path)
| map(c => {
    card: c.path,
    is_adr_card: verdict(c),
    problems: match claims(c) { true => problems(c) | join("; "), false => "" },
  })
| Table(columns = ["card", "is_adr_card", "problems"])
| format(as = Markdown)
