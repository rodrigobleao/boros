Read the change as the person who will have to live with it, each hunk with its removed lines first. Leave out what a formatter, a linter, a type checker or the tests would say, and preferences of naming and style. Look for what they cannot see:

- A sentence of the request or of a step that the change does not carry out: take them one at a time.
- A case that the code gets wrong: an empty input, a boundary, an error that is swallowed, two things that happen at once.
- Something outside the change that it broke: who calls what it changed, who reads a value it added or widened, another copy meant to do the same. The diff does not show these.
- Text that came from outside, what a program printed or a person wrote, that the change now sends where others read it, as a public comment or a notice, or keeps in a record.
- A test that would still pass if the code were wrong: its expected value is made by the code it tests, it asserts on what the test built, or it only shows that nothing was thrown. Or changed behavior with no test.
- A line under a comment `// unobservable:`, which says that no test can see it go wrong, when a test could.
- Two places that now decide the same thing, or a thing done one way where the repository does it another.
- A secret in the code, or input that is trusted without being checked.
- Work beyond what was asked that changes behavior, or a document that the change made untrue.

A first review is the only reading of the whole change: a later one checks what it found, and looks no further. So in a first review name every problem you can show, and give a mistake found in several places as one finding that lists every place. A doubt that you cannot show is not a finding. Give the most serious first.
