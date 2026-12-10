### Changed
- Defaults: `runtimes.<runtime>.plan` (""), the subscription plan. Changing it clears that runtime's quota readings
  and notes "plan or limits changed" in the digest. Head rules: a quota window may read "unknown since <time>" when
  its last reading expired (FIX-90).
