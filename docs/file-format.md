# The `.piafexp` file format

A `.piafexp` file holds one PI AF analysis template of the Performance
Equation (expression) kind, in the layout that PI Builder-compatible exporters
write. AF Analysis Studio reads the whole file: header metadata, layout
markers, statements and comments. Nothing in it is JavaScript, SQL or C#.

## Example

```piafexp
// AnalysisRuleVariableMapping:
// TimeSeg||CombustionDashboard|Daily|Time;
// out1||CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting;
// out2||CombustionDashboard|Daily|Burner2GasFlowMainBurnerOvershooting;
// AnalysisOutputTime:
// TimeRule: Periodic
// TimeRuleConfigString: Offset=86340;Day=Sun, Mon, Tue, Wed, Thu, Fri, Sat
<br><br>
ST := '*-24h';
<br><br>
END := '*';
<br><br>
TimeSeg := 86400;//TimeEq('System|CurrentFurnacePhase',ST,END,"End")
out1 := TimeLT('Burner1|GasFlowError', ST, END, 'Burner1|GasFlowSP' * 0.01) / TimeSeg * 100;
out2 := TimeLT('Burner2|GasFlowError', ST, END, 'Burner2|GasFlowSP' * 0.01) / TimeSeg * 100;
<br>
```

The full example is `test/fixtures/representative.piafexp`.

## Regions

A file has these regions, in this order. Each one is optional.

| Region | Form | Meaning |
| --- | --- | --- |
| Variable mapping | `// AnalysisRuleVariableMapping:` then one `// variable\|\|output path;` line per mapping | Which assignment writes which output attribute. |
| Output time | `// AnalysisOutputTime: value` | The output time rule. The value may be empty. |
| Time rule | `// TimeRule: Periodic` | The scheduling kind (`Periodic`, `Natural`, …). Metadata, not an expression. |
| Time rule configuration | `// TimeRuleConfigString: Offset=86340;Day=Sun, Mon` | Raw scheduling configuration, kept exactly as written. Its `;` and `,` are not statement separators. |
| Layout | `<br>`, `<br><br>`, line breaks | Blank lines as PI Builder stores them. |
| Statements | `name := expression;` | Assignments evaluated in source order. |
| Comments | `// …`, `/* … */`, `/_ … _/` | Inactive text. |

### Variable mappings

```text
out1||CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting;
```

The assignment `out1` writes the output attribute
`CombustionDashboard|Daily|Burner1GasFlowMainBurnerOvershooting`. In this
section `||` is a separator, never a logical OR.

- Mappings keep their order.
- Each mapped variable should have an assignment (`mapping-missing-variable`).
- A variable mapped twice, or two variables writing the same output, is
  reported.
- Assignments without a mapping are valid intermediate variables.

### `<br>` markers

`<br>` outside quotes and comments is layout. Inside a quoted value or a
comment it is just text. The formatter keeps the markers unless
`piAnalysis.formatter.normalizeHtmlBreaks` is on, which collapses repeated
markers into one.

### Line endings

Exports often mix line endings: header lines end in CRLF and the expression
keeps the LF line breaks stored in AF. Every line ending is kept on a
round trip. The formatter keeps existing line breaks between statements and
uses the file's dominant line ending only for the breaks it adds.

## Statements and expressions

```text
ST := '*-24h';
out1 := TimeGT('Burner1|GasFlowError', ST, END, 0);
```

- `:=` assigns. `=` is a comparison.
- `;` ends a statement. A comment may follow it directly:
  `x := 1;// note`.
- A variable can use variables defined on earlier lines. Using one that is
  defined only later is reported (`variable-defined-later`).

### Quotes

Single and double quotes mean different things. The formatter never changes
one into the other.

| Form | Meaning |
| --- | --- |
| `'Burner1\|GasFlowError'` | An AF attribute reference. |
| `'*-24h'`, `'t'`, `'*'` | A PI time value. |
| `"Open"`, `"Running"` | A string, digital state, mode or option. |

A single-quoted value can be either an attribute or a time. The extension
decides from context, mainly the function argument it sits in (for example the
`starttime` argument of `TagAvg`), and marks each one as `resolved`,
`relative`, `ambiguous` or `unresolved`.

### Keywords and operators

`IF`, `THEN`, `ELSE`, `AND`, `OR`, `NOT` and `IN` are keywords in any casing.
They are not functions. `Mod` is an infix operator (`x Mod y`).

Precedence, from loosest to tightest:

1. `OR`
2. `AND`
3. comparisons (`=`, `<>`, `<`, `>`, `<=`, `>=`) and `IN`
4. `+`, `-`
5. `*`, `/`, `Mod`
6. `^` (right-associative: `2 ^ 3 ^ 2` is `2 ^ (3 ^ 2)`)
7. unary `NOT` and unary `-` (`-2 ^ 2` is `(-2) ^ 2`, `NOT a = b` is `(NOT a) = b`)
8. literals, variables, attribute references, calls, parentheses

`IF … THEN … ELSE …` is an expression and can appear anywhere a value can.
`ELSE IF` chains nest to the right.

### `IN`

```text
x In (9, 10)
x In (1...10)
x In (1.5..10)
```

The right side of `IN` is a set or an inclusive range. `..` and `...` are
range operators, never part of a number.

### `Exit()` and `NoOutput()`

Both need parentheses; a bare `Exit` or `NoOutput` is reported.
`Exit()` stops the evaluation. `NoOutput()` produces no value for the current
output and the evaluation continues.

### Operators from other languages

These are reported with the PI Analysis replacement:

| Written | Use |
| --- | --- |
| `==`, `===` | `=` |
| `!==` | `<>` |
| `!=` | `<>` (accepted, with a warning) |
| `&&`, `&` | `AND` |
| `\|\|`, `\|` (outside the mapping section) | `OR` |
| `!` | `NOT` |
| `=>` | `>=` |
| `=<` | `<=` |

## Comments

`// …` runs to the end of the line. `/* … */` and `/_ … _/` are block
comments. Text inside a comment never counts as a reference to a function,
variable or attribute, so a commented-out line never creates a dependency.
An unclosed block comment or quote is reported, and the rest of the file is
still read.
