# Agendador de apontamentos Stefanini

Agendador local que abre o portal de horas no Firefox e faz as marcações
pendentes durante o expediente. Ele roda em Windows e Linux com agendamento
automático; no macOS, pode ser iniciado manualmente.

> O agendador registra as marcações no portal usando o horário real do clique.
> Ele não consulta o histórico do portal nem confirma independentemente que
> cada ponto foi persistido. Confira os registros no portal.

## Como o apontamento é feito

Em dias úteis, no fuso `America/Sao_Paulo`, o programa segue esta ordem:

1. Aguarda a entrada a partir das 08:00.
2. Registra a saída para almoço às 12:00.
3. Registra a volta do almoço às 13:00.
4. Registra a saída quando completar 8 horas efetivamente trabalhadas,
   descontando o intervalo entre saída e volta do almoço.

Se um horário já passou e a marcação ainda está pendente, o agendador tenta
fazê-la assim que possível, em sequência. Por exemplo, depois das 13:00, se as
duas marcações de almoço estiverem pendentes, tenta primeiro a saída e depois
a volta. Os horários não são retroativos: o estado local guarda o horário real
do clique e a saída é calculada com base nesses horários.

O programa não inicia marcações em fins de semana nem em feriados nacionais.
Datas adicionais — como feriados locais, férias ou emendas — podem ser
informadas em `holidays.json`:

```json
["2027-02-08", "2027-02-09"]
```

### Fluxo no navegador

O Firefox é aberto em uma sessão persistente. O agendador:

1. Confirma o aviso de cookies, quando exibido.
2. Aciona **Entrar no portal** e aguarda o carregamento.
3. Aciona **Registre aqui**, se estiver visível.
4. Abre o cartão **Relógio de Ponto Virtual** e aguarda **Efetuar Marcação**.
5. Antes de cada marcação, prepara novamente a página para recuperar uma sessão
   expirada. Se o portal rejeitar a tentativa, não grava o ponto localmente e
   tenta novamente.

Se o portal exigir MFA ou outra verificação, conclua-a manualmente na janela
do Firefox. Mantenha o usuário conectado à sessão gráfica enquanto o
agendador estiver rodando.

## Requisitos

- Node.js LTS e npm.
- Conexão com a internet para acessar o portal e instalar dependências.
- Firefox instalado pelo Playwright (o navegador baixado pelo Playwright é
  usado pelo agendador).
- Uma sessão gráfica aberta: o navegador é visível e não roda em modo
  headless.

## Configuração inicial

Na pasta do projeto, crie o arquivo local de credenciais a partir do modelo:

**PowerShell**

```powershell
Copy-Item .env.example .env
notepad .env
```

**Linux/macOS**

```bash
cp .env.example .env
```

Preencha `.env` com suas credenciais, sem compartilhá-lo:

```dotenv
PORTAL_USERNAME=seu.usuario@empresa.com
PORTAL_PASSWORD=sua-senha
```

O `.env` está no `.gitignore`; não coloque credenciais no código nem em
arquivos versionados. O arquivo `.pw-firefox-profile/` guarda cookies e a
sessão do navegador.

## Instalação por sistema operacional

### Windows

No PowerShell, na pasta do projeto:

```powershell
npm install
npm run install:firefox
npm run build
npm test
```

Para executar manualmente:

```powershell
npm start
```

Para iniciar automaticamente:

1. Abra o **Agendador de Tarefas** do Windows e crie uma tarefa.
2. Configure um gatilho de segunda a sexta-feira às **07:55**.
3. Configure a ação para iniciar `cmd.exe` com o argumento
   `/c "C:\caminho\do\projeto\iniciar-ponto.cmd"`.
4. No campo **Iniciar em**, informe a pasta do projeto.
5. Selecione **Executar somente quando o usuário estiver conectado**, pois o
   Firefox precisa abrir na sessão gráfica.

O script `iniciar-ponto.cmd` usa `C:\nvm4w\nodejs` no `PATH` e também procura o
Node no `PATH` do sistema. Se o Node estiver instalado em outro local e não
for encontrado pela tarefa, ajuste o `PATH` no script ou configure o caminho
do Node no Windows.

### Linux

Instale as dependências npm, o Firefox do Playwright e as bibliotecas do
sistema necessárias. Em distribuições Debian/Ubuntu:

```bash
npm install
npx playwright install --with-deps firefox
npm run build
npm test
```

O comando `--with-deps` pode pedir a senha de administrador para instalar
bibliotecas do sistema. Em outras distribuições, instale os pré-requisitos do
Firefox conforme a documentação do Playwright e execute
`npm run install:firefox`.

Para executar manualmente:

```bash
npm start
```

Para instalar o timer de usuário do systemd, com a sessão gráfica iniciada:

```bash
./instalar-agendador-linux.sh
```

O timer roda de segunda a sexta às **07:55** (horário de São Paulo). Ele
depende da sessão gráfica do usuário. Se a versão ou o caminho do Node mudar,
execute o instalador novamente para atualizar o serviço.

Comandos úteis:

```bash
systemctl --user start ponto-stefanini.service
systemctl --user stop ponto-stefanini.timer
systemctl --user start ponto-stefanini.timer
systemctl --user list-timers ponto-stefanini.timer
journalctl --user -u ponto-stefanini.service
./instalar-agendador-linux.sh --remover
```

### macOS

O projeto pode ser executado manualmente no macOS com Node.js e npm:

```bash
npm install
npm run install:firefox
npm run build
npm test
npm start
```

O repositório não inclui um instalador de agendamento automático para macOS.
Para uso automatizado, configure um mecanismo do sistema que execute
`npm start` em uma sessão gráfica, com o usuário conectado.

## Comandos comuns

```bash
npm run build    # compila TypeScript para dist/
npm test         # compila e executa os testes
npm start        # inicia o agendador
npm run status   # mostra o estado local de hoje
```

`npm run status` e `npm start` precisam que o projeto tenha sido compilado com
`npm run build`.

## Dashboard estático

Para carregar o estado automaticamente, inicie o servidor local:

```bash
npm run dashboard
```

Abra `http://127.0.0.1:4173` no navegador. O painel lê
`.punch-state.json` ao abrir, relê o arquivo a cada 30 segundos e quando a aba
volta ao foco. Também oferece **Atualizar do agendador** para leitura imediata.
O servidor só escuta em `127.0.0.1` e expõe apenas o dashboard e a rota local
de leitura do estado; não serve `.env` nem outros arquivos do projeto. Encerre
com `Ctrl+C`.

Nas células sem marcação, o painel mostra o horário previsto. Se o horário já
passou, indica que está vencido e que o agendador tentará registrar assim que
estiver ativo. A previsão da saída considera as horas efetivamente trabalhadas
e as marcações já registradas.

Se a porta padrão estiver ocupada, escolha outra porta antes de iniciar:

```powershell
$env:DASHBOARD_PORT = "4174"
npm run dashboard
```

No Linux/macOS, use `DASHBOARD_PORT=4174 npm run dashboard` e abra
`http://127.0.0.1:4174`.

Também é possível abrir [dashboard.html](./dashboard.html) diretamente e
selecionar o JSON manualmente. Navegadores bloqueiam o acesso automático a
arquivos locais quando uma página é aberta com `file://`.

## Estado, logs e ajustes

- `.punch-state.json`: estado local das marcações. É atualizado após o clique
  no portal e não é sincronizado com o histórico do portal.
- `logs/scheduler-AAAA-MM-DD.log`: saída do iniciador automático no Windows e
  Linux.
- `.pw-firefox-profile/`: perfil persistente do Firefox, incluindo cookies e
  sessão.
- `PORTAL_URL`: substitui o endereço padrão do portal, se necessário.
- `PLAYWRIGHT_PROFILE_DIR`: substitui o diretório do perfil do Firefox.

Se fizer uma marcação real manualmente no portal, atualize o estado local para
que o agendador não tente repeti-la. Não registre no estado marcações que não
foram feitas; o programa não verifica os registros diretamente no portal.
