FROM node:20-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
ENV ONNXRUNTIME_NODE_INSTALL_CUDA=skip
RUN npm ci --omit=dev
COPY . .

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV AUTO_MONITOR=1
ENV SKIP_REPUB=1
EXPOSE 10000

CMD ["node", "server.js"]
