FROM node:22-alpine

WORKDIR /app

# Install only the packages declared for runtime. The current single package
# manifest also declares the mobile/web dependencies, so they remain installed
# until the project is split into separate frontend and backend manifests.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# The API imports these shared, framework-independent action declarations.
COPY --chown=node:node server/private-server.mjs ./server/private-server.mjs
COPY --chown=node:node src/services/assistantActions.js ./src/services/assistantActions.js

USER node
ENV NODE_ENV=production
EXPOSE 4173

CMD ["node", "server/private-server.mjs"]
