FROM node:22-bookworm-slim
WORKDIR /app
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node server ./server
RUN mkdir /data && chown node:node /data
USER node
ENV VAULT_DATA_DIR=/data VAULT_HOST=0.0.0.0 PORT=8787
EXPOSE 8787
CMD ["node", "server/vault.mjs"]
