### Added
- Fang protocol: status `report_bug` files a bug found mid-run at once, deduplicated; with `"blocks": "card"` or
  `"everything"` it is a critical fix based on the default branch, and the fang keeps its work, yields its slot and is
  resumed after the fix ends. With every slot taken, one critical fix runs in an express slot; a fix for a bug that
  blocks everything pauses one low-priority fang at a turn boundary when the express slot is taken (HEART-65).
