# ==================================================================
# pi-like-os 接線 MCP server：讓 AI 在虛擬麵包板上接線
#
# build context 是 repo 根目錄（要用 sim/static 的幾何與電路求解器，跟網頁同一份）：
#   docker build -f mcp/Dockerfile .
# 只會送進 mcp/Dockerfile.dockerignore 允許的檔案。
#
# 容器只是常駐著，不開 port。AI 用戶端用 docker exec 在裡面啟動 MCP server（stdio）：
#   docker exec -i pi-like-os-mcp-1 node /opt/pisim/mcp/server.mjs
# ==================================================================
FROM node:24.22.1-trixie-slim@sha256:89c5244bc22a9bc3287d89ebc7e49b9cb5bb84cd40e6175ac3421d5a9f68b95a

WORKDIR /opt/pisim/mcp

# 套件版本由 package-lock.json 固定
COPY mcp/package.json mcp/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force

# 保持 ../sim/static 的相對位置，跟 repo 裡一樣
COPY sim/static/board.js sim/static/circuit.js sim/static/i18n.js sim/static/lesson.js /opt/pisim/sim/static/
COPY mcp/*.mjs ./

# 杜邦線庫存存在 /data（docker-compose 用 volume 保存）；用一般使用者執行
RUN mkdir -p /data && chown node:node /data
USER node
ENV PISIM_WS_URL=ws://sim:8000/ws \
    PISIM_MCP_DATA=/data

CMD ["sleep", "infinity"]
