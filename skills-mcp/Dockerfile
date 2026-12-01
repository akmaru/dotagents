# dotagents の skill を焼き込んだ、skill 配信サーバーのイメージ（ADR 0030）。
# ビルドのコンテキストは dotagents のルート: docker build -f skills-mcp/Dockerfile .
# 何をコンテキストに入れるかは、ルートの .dockerignore が絞る

# 配る skill を選び出し、/skills/<name>/ に集める。symlink・__pycache__・バイナリはここで除く
FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016 AS select
RUN pip install --no-cache-dir pyyaml==6.0.4
WORKDIR /src
COPY apm.yml ./
COPY packages ./packages
COPY skills-mcp/select_skills.py ./
RUN python select_skills.py /src /skills

FROM node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS deps
WORKDIR /app
COPY skills-mcp/package.json skills-mcp/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
LABEL org.opencontainers.image.source=https://github.com/akmaru/dotagents \
      org.opencontainers.image.description="dotagents の skill を MCP で配るサーバー" \
      org.opencontainers.image.licenses=MIT
ARG VERSION=0.0.0
ENV NODE_ENV=production \
    SKILLS_DIR=/skills \
    PORT=8080 \
    SERVER_VERSION=${VERSION}
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY skills-mcp/package.json skills-mcp/server.mjs ./
COPY --from=select /skills /skills
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
