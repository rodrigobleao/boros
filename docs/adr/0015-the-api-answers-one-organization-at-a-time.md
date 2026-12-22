# 0015. The API answers one organization at a time

Status: set aside by record 0022. boros has one owner, and the roles and the trail of an organization
are kept on the branch `newBoros-later`.

## Context

Until phase 4 boros was a command line on the machine of its owner, and whoever could run it could do
everything. An API is reached by people and programs of several organizations at once. Three things had
to be decided before the first route: how a caller says who it is, what it may then do, and how the
work of one organization is kept from another.

## Decision

- **A caller is a principal of one organization.** It proves who it is with a token. The token is 256
  random bits, shown once when it is made. boros keeps its digest and compares in constant time. Nobody
  belongs to two organizations: a second one is a second token.
- **Three roles, each one a superset of the one before.** A viewer reads, a requester also asks for
  work, an admin also reads the trail. A grant gives a role in one project or in all of them. What
  reaches across the organization, such as the trail, needs a grant on all of them. The rule is a pure
  function of the kernel, with properties: nothing is ever allowed in another organization.
- **The store reads one organization.** Events carry their organization and project in columns, and
  every query of the API names the organization of the caller. What belongs to another one is answered
  as not found, exactly like what does not exist.
- **The trail is two lists, in the order they were recorded.** The commands say who asked what and
  what came of it, also when it was refused. The events say what happened. Both are exported as lines
  of JSON, a page at a time.
- **A request may be sent twice.** With a key chosen by the client, the same request from the same
  caller is the same command on the same stream.
- **The document of the API is made from the list of routes** that the server answers from, so it cannot
  describe what the server does not do.
- **boros listens on the machine it runs on** unless told otherwise, and speaks plain HTTP. Encryption
  and a public address belong to a proxy in front of it.

## Consequences

- Who may call is one port, `Access`. Tokens in a file are its first adapter. Sign-in through the
  identity provider of a company, and passkeys for people, are other adapters of the same port and are
  not built yet.
- A token may have a date, after which it works no more, and is taken away before that by removing its
  line from the file. Rotation comes with the adapter that needs it.
- The name of a stream is unique in the whole store. A caller that picks a name already used by
  another organization is told there is a conflict, which reveals that the name exists. A name per
  organization closes that, and changes the key of every stream.
- There is no limit to how often a caller may call. Behind a proxy that is the job of the proxy.
- Budgets and policy are still one for the whole installation. Layers of them, by organization,
  project and person, are not built yet.
