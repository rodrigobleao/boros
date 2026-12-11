# Updating

- **boros itself:** releases reach the heart without you. By hand: `boros upgrade`. Best done when no card is running (`bask` first): cards that were running go
  back to Ready after the restart (see [crash and restart](crash-and-restart.md)). The same happens after a crash or a
  reboot.
- **The prey:** `git pull` in `~/Dev/boros-prey` (or let boros change it through `boros-prey` cards, which
  always need your approval). `boros doctor` validates it.
- **A project's prey items:** `evolve` in the project chat. boros shows what changed in each adopted item and
  plans a card per update you accept.
