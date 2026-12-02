FROM node:22-alpine

WORKDIR /app

# 零外部依赖，直接拷贝源码即可运行，构建极快且完全离线可用
COPY package.json ./
COPY src ./src
COPY public ./public

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8090 \
    CONTENT_DIR=/content \
    DATA_DIR=/data

EXPOSE 8090

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8090/api/health || exit 1

CMD ["node", "src/server.js"]
