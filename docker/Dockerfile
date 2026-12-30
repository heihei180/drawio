# syntax=docker/dockerfile:1
# =============================================================================
# Production image built FROM SOURCE on the server (docker build):
#   stage "build"   : Node 22 + JDK 8 + Ant -> deletes committed *.min.js and
#                     rebuilds the frontend from src/main/webapp/js/diagramly
#                     with `ant app`, installs backend production deps
#   stage "runtime" : Node 22 slim, contains rebuilt webapp + server; on start
#                     runs idempotent `npm run init-db` then the Node server
#
# Usage (from repo root on the server):
#   docker build -f docker/Dockerfile -t drawio:latest .
#   docker run -d --name drawio --network host \
#     --env-file /etc/drawio/server.env \
#     -e WEBAPP_DIR=/app/webapp drawio:latest
# (or publish -p 8080:8080 instead of --network host and set DB_HOST etc.)
# =============================================================================

FROM node:22-bookworm-slim AS build
COPY --from=eclipse-temurin:8-jdk-jammy /opt/java/openjdk /opt/java/openjdk
ENV JAVA_HOME=/opt/java/openjdk
ENV PATH="/opt/java/openjdk/bin:${PATH}"
RUN apt-get update \
	&& apt-get install -y --no-install-recommends ant \
	&& rm -rf /var/lib/apt/lists/*
ENV ANT_OPTS="-Dfile.encoding=UTF-8"
WORKDIR /src
COPY . .
# Never trust committed bundles: remove them and rebuild everything from source
RUN rm -f \
		src/main/webapp/js/app.min.js \
		src/main/webapp/js/viewer.min.js \
		src/main/webapp/js/viewer-static.min.js \
		src/main/webapp/js/extensions.min.js \
		src/main/webapp/js/orgchart.min.js \
		src/main/webapp/js/shapes-14-6-5.min.js \
	&& cd etc/build && ant app \
	&& cd /src/server && npm ci --omit=dev --no-audit --no-fund

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app/server
COPY --from=build /src/server /app/server
COPY --from=build /src/src/main/webapp /app/webapp
ENV WEBAPP_DIR=/app/webapp
ENV PORT=8080
EXPOSE 8080
CMD ["sh", "-c", "node src/init-db.js && exec node src/index.js"]
