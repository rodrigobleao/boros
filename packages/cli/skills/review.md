Read the change as the person who will have to live with it. The checks of the project already ran on it, so leave out what a formatter, a linter, a type checker or the tests would say, and leave out preferences of naming and style.

Look for what those checks cannot see:

- The change does not do what it was meant to do, or does only a part of it.
- A case that the code gets wrong: an empty input, a boundary, an error that is swallowed, two things that happen at once.
- A test that would still pass if the code were wrong, or behavior that changed and has no test.
- A line under a comment that starts with `// unobservable:`. The comment says that no test can see the line go wrong, and for that it was let through unchecked. Read each one in the change: when a test could tell the line from a wrong one, the comment is not true, and that is a finding.
- Something that leaves the project weaker: a secret in the code, input that is trusted without being checked, a check that was removed or loosened so that the change would pass.
- Work beyond what was asked that changes behavior nobody asked to change.

A first review is the only reading of the whole change: a later one checks what the first one found, and looks no further. So in a first review name every problem you can show. When the same mistake appears in several places, give it as one finding that lists every place.

A finding needs evidence that someone else can check: a command you ran and what it printed, or the lines that contradict each other, with their file and line. A doubt that you cannot show is not a finding, so leave it out. Give at most ten findings, the most serious first.

You cannot change files here. To try something out, run it in a way that writes nothing in this folder.
