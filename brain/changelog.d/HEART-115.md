### Changed
- A fang proves its work before the pull request: its report maps every acceptance criterion to a test (or says why
  none can cover it), and it runs only the tests of the modules it touched. The heart checks that the named tests are
  in the tree, runs lint and typecheck of the touched packages again, and sends the fang back until both pass. The map
  goes to the pull request body and to the reviewer, who checks it (HEART-115).
