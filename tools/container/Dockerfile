# The image that the gates of boros run in when boros works on itself.
#
# A gate in a container has no network, so the image holds everything a check needs: the tools of
# the project and every package that the lockfile names, for the system of the image. A change that
# brings a package the image does not hold fails its gate until the owner builds the image again,
# which is the moment the owner decides what code comes in.
#
#   docker build --file tools/container/Dockerfile --tag boros-checks:local .
#
# And in the file of the project, for its gates to run in it:
#
#   "container": {
#     "image": "boros-checks:local",
#     "user": "node",
#     "prepare": [["pnpm", "install", "--frozen-lockfile", "--offline", "--store-dir", "/opt/boros/store"]]
#   }
#
# The base is named by its content, like the actions of the pipelines.
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202

# git for the tests that make repositories, and ps for the ones that follow processes.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends ca-certificates git procps \
  && rm -rf /var/lib/apt/lists/*

RUN npm install --global pnpm@12.26.0

# The packages of the lockfile, fetched once into a store that the user of the checks owns.
RUN mkdir -p /opt/boros && chown node:node /opt/boros
USER node
COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml /opt/boros/
RUN cd /opt/boros && pnpm fetch --store-dir /opt/boros/store
