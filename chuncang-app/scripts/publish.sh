#!/bin/sh
# 一键发布：把 chuncang/index.html 上传到 GitHub 仓库并更新 Pages
# 用法：sh chuncang-app/scripts/publish.sh
# token 会提示你粘贴，不回显、不进命令历史、不落盘

set -e

DIR=$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)
cd "$DIR"

NODE="$HOME/.local/bin/node"
if [ ! -x "$NODE" ]; then
  NODE=$(command -v node || true)
fi
if [ -z "$NODE" ] || [ ! -x "$NODE" ]; then
  echo "找不到 node。请先确认已安装，或手动指定路径。"
  exit 1
fi

if [ -z "${GITHUB_TOKEN:-}" ]; then
  printf "粘贴 GitHub token（输入时不显示）："
  stty -echo
  read -r GITHUB_TOKEN
  stty echo
  echo
fi

if [ -z "$GITHUB_TOKEN" ]; then
  echo "没有输入 token，已退出。"
  exit 1
fi

GITHUB_TOKEN="$GITHUB_TOKEN" "$NODE" chuncang-app/scripts/publish.mjs
