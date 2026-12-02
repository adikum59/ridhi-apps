# R-one's backend as one container (src/standalone.ts), for a plain server such as the DigitalOcean Droplet.
# Node 24 runs the TypeScript files directly. Since 2 Dec the server uses the database link (pg) and the durable queue
# (pg-boss), so the production packages are installed from package-lock.json (exact versions, no dev tools).
# Settings and secrets come from the server's .env at run time; none are built into the image.
FROM node:24-alpine

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY src ./src

ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
USER node
EXPOSE 8080
CMD ["node", "src/standalone.ts"]
