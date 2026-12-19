# MICRO-X 本地/内网静态服务容器（EXT-E-07）
# 构建：docker build -t micro-x:1.0.0 .
# 运行：docker run --rm -p 8765:8765 micro-x:1.0.0  然后访问 http://localhost:8765/
# 注意：摄像头 getUserMedia 需要 localhost 或 HTTPS；远程访问请在前面加 HTTPS 反向代理。
FROM node:22-alpine
WORKDIR /app
COPY server.js package.json ./
COPY assets ./assets
COPY models ./models
COPY vendor ./vendor
COPY index.html manifest.webmanifest sw.js ./
COPY docs ./docs
COPY THIRD_PARTY_NOTICES.md CHANGELOG.md README.md ./
# server.js 默认监听 127.0.0.1；容器内需要监听 0.0.0.0 时由 compose/反代转发，或用下方覆盖命令
EXPOSE 8765
ENV MICROX_HOST=0.0.0.0
CMD ["node", "server.js", "8765"]
