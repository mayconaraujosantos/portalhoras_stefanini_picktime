# Agendador de lembretes de ponto

O programa segue esta ordem documentada em `README.md`: confirma o aviso de
cookies quando aparece, aciona **Entrar no portal** (`#ext-125`) e espera o
portal carregar; clica em **Registre aqui**, se estiver visível; depois clica
na imagem `.imgCt img.imgMural` do cartão **Objeto 3321 - Relógio de Ponto
Virtual** e aguarda **Efetuar Marcação**. Só uma aba do portal fica aberta.

Nos dias úteis, faz as quatro marcações em sequência (horário de São Paulo),
recuperando em sequência as marcações vencidas e calculando a saída para fechar
8 horas efetivamente trabalhadas:

- Entrada — a partir das 08:00
- Saída para almoço — às 12:00 ou assim que possível se esse horário já passou
- Volta do almoço — às 13:00 ou assim que possível se esse horário já passou
- Saída — quando completar 8 horas, descontando o intervalo entre a saída e a
  volta do almoço

Marcações informadas manualmente como `"manual-confirmed"` no
`.punch-state.json` assumem o horário previsto (08:00, 12:00, 13:00). Para usar
o horário real, informe um ISO, por exemplo `"2026-11-16T11:05:00.000Z"`.

Quando uma marcação ficar pendente por indisponibilidade, o scheduler tenta
registrá-la assim que a conexão voltar, usando o horário real do clique. Ele
mantém o progresso diário em `.punch-state.json`, para não repetir as marcações
que já registrou.

Esse arquivo acompanha cliques feitos pelo scheduler e marcações manuais que
forem informadas nele; não consulta o histórico do portal. Se você registrar
uma marcação manualmente, atualize o estado local para evitar repetição. O
registro salvo após um clique é o horário do envio pelo navegador, não uma
confirmação independente do portal.

## Execução automática (Agendador de Tarefas do Windows)

A tarefa **Ponto Stefanini** roda `iniciar-ponto.cmd` de segunda a sexta às
07:55 (com o usuário logado, pois o Firefox abre visível). O scheduler:

- encerra imediatamente em fins de semana e feriados;
- encerra sozinho depois de registrar a saída;
- grava os logs em `logs\scheduler-AAAA-MM-DD.log`.

Feriados nacionais (fixos e Sexta-feira Santa) são calculados automaticamente.
Feriados municipais/estaduais, Carnaval, Corpus Christi, emendas e férias vão
em `holidays.json`, por exemplo: `["2027-02-08", "2027-02-09"]`.

Comandos úteis (PowerShell):

```powershell
Start-ScheduledTask -TaskName "Ponto Stefanini"     # rodar agora
Disable-ScheduledTask -TaskName "Ponto Stefanini"   # pausar (férias)
Enable-ScheduledTask -TaskName "Ponto Stefanini"
Unregister-ScheduledTask -TaskName "Ponto Stefanini" -Confirm:$false
```

## Execução automática (Linux, systemd)

No Linux o equivalente é um timer do systemd de usuário, que roda
`iniciar-ponto.sh` de segunda a sexta às 07:55 (horário de São Paulo), com o
mesmo comportamento e os mesmos logs em `logs/scheduler-AAAA-MM-DD.log`.

```bash
npm install && npm run install:firefox && npm run build
./instalar-agendador-linux.sh            # instala e ativa o timer
./instalar-agendador-linux.sh --remover  # remove
```

O timer fica preso à sessão gráfica (o Firefox abre visível): só dispara com o
usuário logado e, se o login acontecer depois das 07:55, roda assim que a
sessão abrir (`Persistent=true`). O instalador grava no serviço o caminho do
`node` atual (ex.: nvm); se trocar de versão do Node, rode-o de novo.

Comandos úteis:

```bash
systemctl --user start ponto-stefanini.service    # rodar agora
systemctl --user stop ponto-stefanini.timer       # pausar (férias)
systemctl --user start ponto-stefanini.timer      # retomar
systemctl --user list-timers ponto-stefanini.timer
journalctl --user -u ponto-stefanini.service
```

## Credenciais e sessão

Copie `.env.example` para `.env` e preencha `PORTAL_USERNAME` e
`PORTAL_PASSWORD`. O `.env` é ignorado pelo Git; não coloque credenciais no
código nem as envie pelo chat. O programa usa essas variáveis tanto no
formulário do portal quanto nas etapas de usuário e senha do login SAML da
Microsoft. Caso a organização exija MFA ou outra verificação adicional, conclua
essa etapa manualmente na janela do Firefox. A sessão Playwright persistente
(`.pw-firefox-profile`) guarda os cookies entre execuções.

## Executar

```powershell
npm install
npm run install:firefox
npm test
npm start
```

Mantenha o processo `npm start` em execução durante o expediente. Se houver
várias marcações pendentes, ele as trata em sequência; cada uma fica registrada
com o horário real em que foi clicada.
Se precisar trocar o endereço do portal ou o diretório do perfil Playwright,
defina `PORTAL_URL` ou `PLAYWRIGHT_PROFILE_DIR` no `.env`.
