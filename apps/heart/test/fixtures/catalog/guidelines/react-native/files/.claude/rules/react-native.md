---
paths:
  - "**/*.tsx"
metadata:
  boros-catalog: react-native@1.0.0
---

# React Native

- Read screen size with `useWindowDimensions`, never `Dimensions.get` at module level.
- Long or unbounded lists use `FlatList`/`FlashList`, not `ScrollView` with `map`.
- Platform differences go in `*.ios.tsx` / `*.android.tsx` files or `Platform.select`, not scattered conditionals.
- Respect safe areas on every screen.
- Test on both platforms before marking a UI card done; say which ones you could not run.
