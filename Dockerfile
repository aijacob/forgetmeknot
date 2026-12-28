FROM node:24-slim
WORKDIR /app
COPY package.json LICENSE NOTICE ./
COPY src ./src
COPY models ./models
ENV FORGETMEKNOT_HOME=/data FORGETMEKNOT_CONTAINER=1
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 7433
CMD ["node", "src/cli.js", "app", "--host", "0.0.0.0"]
