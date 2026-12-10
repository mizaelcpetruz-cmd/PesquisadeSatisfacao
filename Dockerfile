FROM node:22-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci || npm install --no-audit --no-fund

COPY . .
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_PUBLISHABLE_KEY
ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL
ENV VITE_SUPABASE_PUBLISHABLE_KEY=$VITE_SUPABASE_PUBLISHABLE_KEY
RUN npm run build

FROM node:22-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=4046
ENV TRUST_PROXY=true
ENV TRUSTED_PROXY_HEADER=x-forwarded-for
ENV ZENVIA_WEBHOOK_REQUIRE_SIGNATURE=true

COPY package*.json ./
RUN (npm ci --omit=dev || npm install --omit=dev --no-audit --no-fund) && npm cache clean --force

COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/scripts ./scripts
RUN chown node:node /app

USER node

EXPOSE 4046

CMD ["npm", "run", "start"]
