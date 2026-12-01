# R-one's backend as one container (src/standalone.ts), for a plain server such as the DigitalOcean Droplet.
# Node 24 runs the TypeScript files directly, and the server start uses only Node's own modules (the Firebase
# packages are for the Google version, src/index.ts), so nothing is installed and the image stays small.
# Settings and secrets come from the server's .env at run time; none are built into the image.
FROM node:24-alpine

WORKDIR /app
COPY package.json ./
COPY src ./src

ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
USER node
EXPOSE 8080
CMD ["node", "src/standalone.ts"]
