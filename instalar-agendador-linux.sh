#!/usr/bin/env bash
# Instala (ou remove, com --remover) o agendamento Linux via systemd --user:
#   ponto-stefanini.service  -> roda iniciar-ponto.sh
#   ponto-stefanini.timer    -> seg-sex 07:55 (horário de São Paulo)
# O timer só fica ativo com a sessão gráfica aberta (como no Windows, "usuário
# logado"); se o login acontecer depois das 07:55, roda assim que logar.
set -euo pipefail

UNIT=ponto-stefanini
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
PROJ="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"

if [ "${1:-}" = "--remover" ]; then
  systemctl --user disable --now "$UNIT.timer" 2>/dev/null || true
  rm -f "$UNIT_DIR/$UNIT.service" "$UNIT_DIR/$UNIT.timer"
  systemctl --user daemon-reload
  echo "Agendamento removido."
  exit 0
fi

NODE_BIN="$(command -v node || true)"
if [ -z "$NODE_BIN" ]; then
  echo "node não encontrado no PATH. Instale o Node (ou ative o nvm) e rode de novo." >&2
  exit 1
fi
NODE_DIR="$(dirname "$NODE_BIN")"

chmod +x "$PROJ/iniciar-ponto.sh"
mkdir -p "$UNIT_DIR"

cat > "$UNIT_DIR/$UNIT.service" <<EOF
[Unit]
Description=Ponto Stefanini (marcações automáticas)
After=graphical-session.target
PartOf=graphical-session.target

[Service]
Type=simple
WorkingDirectory=$PROJ
Environment=PATH=$NODE_DIR:/usr/local/bin:/usr/bin:/bin
ExecStart=$PROJ/iniciar-ponto.sh
# O scheduler pode ficar rodando o expediente inteiro.
TimeoutStartSec=0
EOF

cat > "$UNIT_DIR/$UNIT.timer" <<EOF
[Unit]
Description=Ponto Stefanini - seg a sex 07:55
PartOf=graphical-session.target

[Timer]
OnCalendar=Mon..Fri *-*-* 07:55:00 America/Sao_Paulo
Persistent=true
Unit=$UNIT.service

[Install]
WantedBy=graphical-session.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now "$UNIT.timer"
echo "Agendamento instalado. Próxima execução:"
systemctl --user list-timers "$UNIT.timer" --no-pager
