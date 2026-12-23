#!/usr/bin/env bash
# Iniciado pelo timer systemd (ponto-stefanini.timer) de segunda a sexta.
# Equivalente Linux do iniciar-ponto.cmd.
# O scheduler encerra sozinho em fins de semana, feriados e após a saída.
set -u
cd "$(dirname "$(readlink -f "$0")")" || exit 1

# Sob o systemd o PATH não inclui o nvm; tenta carregá-lo se o node não estiver no PATH.
if ! command -v node >/dev/null 2>&1; then
  export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
  # shellcheck disable=SC1091
  [ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh" >/dev/null 2>&1
fi

mkdir -p logs
HOJE="$(TZ=America/Sao_Paulo date +%F)"
LOG="logs/scheduler-$HOJE.log"

if ! command -v node >/dev/null 2>&1; then
  echo "$(date -Is) node não encontrado no PATH" >> "$LOG"
  exit 1
fi

# O Firefox abre visível: sem sessão gráfica não há como rodar.
if [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then
  echo "$(date -Is) sem sessão gráfica (DISPLAY/WAYLAND_DISPLAY vazios)" >> "$LOG"
  exit 1
fi

exec node dist/scheduler.js >> "$LOG" 2>&1
