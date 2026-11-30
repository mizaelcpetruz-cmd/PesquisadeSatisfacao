#!/usr/bin/env sh
set -eu

docker build -t petruz-satisfacao:latest .

docker run -d \
  --name PesquisaSatisfacao \
  --restart unless-stopped \
  --user node \
  --env-file .env \
  -e NODE_ENV=production \
  -e PORT=4046 \
  -p 4046:4046 \
  petruz-satisfacao:latest
