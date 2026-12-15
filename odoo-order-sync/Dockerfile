FROM node:22-alpine
WORKDIR /app
RUN corepack enable
COPY package*.json pnpm-lock.yaml ./
RUN npm install --frozen-lockfile --prod
COPY src ./src
COPY scripts ./scripts
ENV NODE_ENV=production
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
