FROM node:20-alpine

WORKDIR /app

COPY package*.json ./
RUN npm install --omit=dev

COPY . .

ENV PORT=8410
EXPOSE 8410

CMD ["node", "server.js"]
