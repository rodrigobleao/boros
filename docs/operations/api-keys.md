# API keys

An AI paid by API key (`authKind: apiKey`) keeps its key in the macOS Keychain. The key never reaches a runtime, the
settings, the state database, the logs, the transcripts or a worktree ([ADR 0031](../adr/0031-ai-list-and-routing.md)).
The runtime calls a proxy of the heart on `127.0.0.1` with a token of its session, and the proxy puts the key in.

## Add an API key AI

1. Add the entry to the AI catalogue (`ais` in the settings) with `authKind: apiKey` and its endpoint:

   ```yaml
   - id: opencode-sonnet-key
     runtime: acp
     model: anthropic/claude-sonnet-5-5
     family: anthropic
     authKind: apiKey
     capabilities: { toolUse: true, contextWindow: 200000, reasoning: true, sandbox: true, web: false, resume: true }
     endpoint:
       baseUrl: https://api.anthropic.com   # the only place the key is sent, over HTTPS
       urlEnv: ANTHROPIC_BASE_URL           # where the runtime reads its base URL: it gets the proxy's
       tokenEnv: ANTHROPIC_API_KEY          # where the runtime reads its key: it gets the session's token
   ```

   An `apiKey` entry without `endpoint` is refused. `baseUrl` must be `https://`, without credentials or a query.
2. On the Mac, run `boros key set <id>` and paste the key when asked. It is not echoed, and it goes straight to the
   login Keychain (service `boros-api-key`, account `<id>`) through `security`'s stdin, never its arguments. Run it
   again to replace a key. To remove one: `security delete-generic-password -s boros-api-key -a <id>`.
3. On the AI page, open Routing and put the entry in the matrix where it should play.

## How a session uses the key

- When a session starts on the entry, the heart gives its runtime two variables: `urlEnv` holds the proxy's URL
  (`http://127.0.0.1:<port>`) and `tokenEnv` a random token valid for that session only. The ACP runtime keeps the
  token out of the terminals the agent opens.
- The runtime sends the token where the key would go (`x-api-key`, `Authorization: Bearer`, `api-key` or
  `x-goog-api-key`). The proxy finds the session, reads the key from the Keychain, puts it in the same header and
  forwards the request over HTTPS to `baseUrl` plus the request's path. It follows no redirect.
- A request with no token, an unknown token or the token of an ended session gets `401` and is never forwarded.
- The token is revoked when the session ends (or moves to another AI).
- The proxy starts with the heart on an ephemeral port of the loopback. ACP sessions already reach the loopback
  (Seatbelt allows it), and `NO_PROXY` keeps their calls to it off the domain proxy.

## When it fails

A missing key, a Keychain that cannot be read, a proxy that did not start or a key the provider refuses (`401`/`403`)
fails the turn for availability (`auth`): the entry rests for `routing.cooldownMinutes` and the work moves to the next
AI of its chain.

| Symptom | What to do |
|---|---|
| `error: no API key for <id> in the Keychain` | `boros key set <id>` |
| `the Keychain could not be read` | Unlock the login Keychain; if macOS asks, allow `security` to read the item |
| The provider refuses the key | Check it in the provider's console, then `boros key set <id>` again |
| `the heart's API key proxy is not running` | Read the heart log for `the API key proxy did not start`, then restart the heart |
