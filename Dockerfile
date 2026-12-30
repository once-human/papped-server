FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
RUN mkdir /data && chown node /data
USER node
ENV PAPPED_DATA=/data HOST=0.0.0.0 PORT=8080 PAPPED_PROXIED=1
VOLUME /data
EXPOSE 8080
HEALTHCHECK CMD wget -qO- http://127.0.0.1:8080/health || exit 1
CMD ["node", "src/main.js"]
