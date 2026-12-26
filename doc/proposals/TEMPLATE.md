---
type: TabAdrCard
status: drafted   # or accepted, rejected, deferred, withdrawn, superseded
created: YYYY-MM-DD
source: >-
  what this record was derived from, in plain text
---
# TAB-NNNN: <Title>

<!--
ADR-style proposal skeleton. Copy to doc/proposals/TAB-NNNN/index.hmd and
reserve the ID in doc/proposals/index.hmd first. Fill each section; delete the
guidance comments and any section that genuinely does not apply. House rules:
  - Do NOT create a sibling tracker. Work is tracked per thing that ships, in
    doc/status/, and those files are the only place it is tracked: not
    doc/memory/, not doc/wiki/, not this record. Add rows to whichever tracker
    owns the code, citing this proposal, and list those trackers in the
    Progress column of doc/proposals/index.hmd. See doc/wiki/tracking.hmd.
  - Never write progress into this record. A specification section says what
    the system MUST do, in the present tense, whether or not it is built yet.
  - Normative statements use RFC 2119 keywords in capitals: MUST, MUST NOT,
    SHOULD, MAY. Reserve them for real requirements; use plain prose for the
    rationale.
  - Pin critical values exactly (sizes with units, ports, formats). Never leave
    one "TBD" in an accepted record: an unknown value belongs under Open
    Questions.
  - Put wire formats, formulas, and step algorithms in ```text fences.
  - State a rule, then justify it in the next sentence.
  - Link shared workflow, build and style documents; do not paste them in.
  - A record is a COMPLETE TEXT. State plainly what the thing is and what it
    does. Do not thread the prose with identifiers, section numbers, or links
    to sibling proposals in place of saying the thing. Restate the constraint
    instead of citing where it lives. An identifier may follow a claim so a
    reader can find it; it may never BE the claim. Refer to another part of
    this record by its heading name, never by a number. Collect surviving
    pointers into one "See also" section at the end.
-->

## Companion notes
<!-- Optional. One bullet per sibling card, each saying what it covers. Omit if none. -->

- [`some-note.hmd`](some-note.hmd) — what this companion card defines.

## Abstract
One dense paragraph, present tense, stating *what changes*. No motivation, no selling.

## Motivation
Why the change is needed, and why now. Enumerate the concrete purposes:

- purpose one
- purpose two

## Goals
<!-- Optional. Delete if the Abstract already bounds scope. -->

- what this proposal sets out to guarantee

## Non-goals
<!-- Optional but recommended when scope is easy to over-read. -->

- what this proposal explicitly does NOT do

## Specification
Normative description of behavior and constants. Break it into subsections
titled by what they cover, not by number: a named heading survives an edit and
reads on its own. Open each with a one-line framing sentence, then state the
rules as bullets.

### <First rule area>
Framing sentence.

- Rule stated with MUST / SHOULD / MAY, then its rationale.

### <Second rule area>
Constants are pinned to exact values:

- identifier: `<identifier>`
- size: `16 MiB` (`16777216` bytes)

## Backwards Compatibility
What breaks, what stays compatible, and any migration requirements.

## Security Considerations
Threat-model changes, new attack surface, and mitigations. Include resource
bounds for any new surface that accepts input.

## Deployment / Activation
How the change rolls out, as an ordered list.

1. first step
2. second step

## Reference Implementation
The real files and modules to change, and the tests to add:

- `src/<module>.rs` for <what>
- `ui/src/<component>.tsx` for <what>

## Test Plan
Concrete coverage. Name the suites and commands.

```sh
cargo test
(cd ui && npm run build)
```

## Open Questions
Every unresolved decision, each phrased as a question. These MUST be answered
before Status moves from drafted to accepted. Mirror them in the owning
tracker under *Open questions*, which is where they are worked; this list is
the normative one.

- What exact value should `<constant>` take?

## See also

- pointers that survived the rule above

## Changelog
Dated bullets mirroring status transitions.

- YYYY-MM-DD: drafted
