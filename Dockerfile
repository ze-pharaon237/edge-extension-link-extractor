# Dev image: Node only, no project code baked in (the project is bind-mounted).
FROM node:26-alpine

# node_modules lives in a named volume mounted here. Creating the folder in the
# image, owned by "node" (uid 1000), makes Docker give the new volume the same owner.
RUN mkdir -p /app/node_modules && chown node:node /app/node_modules

USER node
WORKDIR /app
