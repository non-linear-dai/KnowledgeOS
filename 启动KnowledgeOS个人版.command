#!/bin/bash
cd "$(dirname "$0")" || exit 1
bash scripts/personal.sh || { echo "启动失败，请检查提示。按回车退出"; read -r _; exit 1; }
