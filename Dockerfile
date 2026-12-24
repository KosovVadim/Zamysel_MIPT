FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN ONNXRUNTIME_NODE_INSTALL=skip npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY scripts ./scripts
COPY migrations ./migrations
COPY demo ./demo
RUN mkdir -p /var/lib/zamysel/data /var/lib/zamysel/files /var/lib/zamysel/models \
    && chown -R node:node /var/lib/zamysel \
    && chmod 700 /var/lib/zamysel/data /var/lib/zamysel/files
USER node
ENV HOST=0.0.0.0 PORT=3000 DATA_DIR=/var/lib/zamysel/data \
    FILES_DIR=/var/lib/zamysel/files MODELS_DIR=/var/lib/zamysel/models
EXPOSE 3000
CMD ["node", "src/server.ts"]
