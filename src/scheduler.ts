import 'dotenv/config';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  firefox,
  type BrowserContext,
  type Locator,
  type Page,
} from 'playwright';

const TIME_ZONE = 'America/Sao_Paulo';
const PORTAL_URL =
  process.env.PORTAL_URL ?? 'https://portalhoras.stefanini.com/index.html';
const ENTRY_URL = new URL('index.html', PORTAL_URL).href;
const PROFILE_DIR =
  process.env.PLAYWRIGHT_PROFILE_DIR ??
  path.join(process.cwd(), '.pw-firefox-profile');
const PUNCH_STATE_FILE = path.join(process.cwd(), '.punch-state.json');
const PORTAL_USERNAME = process.env.PORTAL_USERNAME?.trim();
const PORTAL_PASSWORD = process.env.PORTAL_PASSWORD;

const REMINDERS = [
  { time: '08:00', label: 'Entrada' },
  { time: '12:00', label: 'Saída para almoço' },
  { time: '13:00', label: 'Volta do almoço' },
  { time: '17:00', label: 'Saída' },
] as const;

type PunchDay = Record<string, string>;

interface PunchState {
  version: 1;
  days: Record<string, PunchDay>;
}

const clockFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: TIME_ZONE,
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const dateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

class NoOpenPagesError extends Error {
  constructor() {
    super('O Firefox fechou todas as abas do contexto persistente.');
    this.name = 'NoOpenPagesError';
  }
}

export function getDueReminder(now: Date): (typeof REMINDERS)[number] | undefined {
  const clockParts = Object.fromEntries(
    clockFormatter
      .formatToParts(now)
      .map(({ type, value }) => [type, value]),
  );
  const weekday = clockParts.weekday;

  if (weekday === 'Sat' || weekday === 'Sun') {
    return undefined;
  }

  const currentTime = `${clockParts.hour}:${clockParts.minute}`;
  return REMINDERS.find(({ time }) => time === currentTime);
}

const HOLIDAYS_FILE = path.join(process.cwd(), 'holidays.json');
let extraHolidays = new Set<string>();

// Feriados nacionais de data fixa (MM-DD), Lei 662/1949 e alterações.
const FIXED_NATIONAL_HOLIDAYS = [
  '01-01', // Confraternização Universal
  '04-21', // Tiradentes
  '05-01', // Dia do Trabalho
  '09-07', // Independência
  '10-12', // Nossa Senhora Aparecida
  '11-02', // Finados
  '11-15', // Proclamação da República
  '11-20', // Consciência Negra (Lei 14.759/2023)
  '12-25', // Natal
];

function easterSunday(year: number): Date {
  // Algoritmo de Meeus/Jones/Butcher (calendário gregoriano).
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

/** Data (YYYY-MM-DD) é feriado nacional ou está em holidays.json. */
export function isHoliday(
  date: string,
  extra: ReadonlySet<string> = extraHolidays,
): boolean {
  if (extra.has(date) || FIXED_NATIONAL_HOLIDAYS.includes(date.slice(5))) {
    return true;
  }
  const easter = easterSunday(Number(date.slice(0, 4)));
  const goodFriday = new Date(easter.getTime() - 2 * 24 * 60 * 60 * 1000);
  return goodFriday.toISOString().slice(0, 10) === date;
}

/** Dia útil: segunda a sexta e não feriado (horário de São Paulo). */
export function isWorkday(now: Date): boolean {
  const weekday = clockFormatter
    .formatToParts(now)
    .find(({ type }) => type === 'weekday')?.value;
  if (weekday === 'Sat' || weekday === 'Sun') {
    return false;
  }
  return !isHoliday(getLocalDate(now));
}

async function loadExtraHolidays(): Promise<Set<string>> {
  let contents: string;
  try {
    contents = await readFile(HOLIDAYS_FILE, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return new Set();
    }
    throw error;
  }
  const parsed: unknown = JSON.parse(contents);
  if (
    !Array.isArray(parsed) ||
    !parsed.every((d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))
  ) {
    throw new Error(
      `${HOLIDAYS_FILE} deve ser uma lista de datas "AAAA-MM-DD".`,
    );
  }
  return new Set(parsed as string[]);
}

const HOUR_MS = 60 * 60 * 1000;
const WORKDAY_MS = 8 * HOUR_MS;
// America/Sao_Paulo não tem horário de verão desde 2019.
const SAO_PAULO_OFFSET = '-03:00';

function atLocalTime(date: string, time: string): Date {
  return new Date(`${date}T${time}:00${SAO_PAULO_OFFSET}`);
}

/**
 * Horário efetivo de uma marcação já feita. Marcações informadas manualmente
 * (ex.: "manual-confirmed") assumem o horário previsto do lembrete.
 */
export function getPunchInstant(
  date: string,
  time: string,
  recordedAt: string,
): Date {
  const parsed = new Date(recordedAt);
  return Number.isNaN(parsed.getTime()) ? atLocalTime(date, time) : parsed;
}

/**
 * Usa os horários fixos de entrada e almoço; a saída é calculada para completar
 * 8h efetivamente trabalhadas, descontando o intervalo entre as marcações.
 */
export function getReminderDueAt(
  date: string,
  reminder: (typeof REMINDERS)[number],
  day: PunchDay,
): Date {
  const punch = (time: string) => getPunchInstant(date, time, day[time]);
  switch (reminder.time) {
    case '08:00':
      return atLocalTime(date, '08:00');
    case '12:00':
      return atLocalTime(date, '12:00');
    case '13:00':
      return atLocalTime(date, '13:00');
    default: {
      const morningWorked = Math.max(
        0,
        punch('12:00').getTime() - punch('08:00').getTime(),
      );
      return new Date(punch('13:00').getTime() + (WORKDAY_MS - morningWorked));
    }
  }
}

export function getNextPendingReminder(
  now: Date,
  day: PunchDay,
): (typeof REMINDERS)[number] | undefined {
  if (!isWorkday(now)) {
    return undefined;
  }

  const next = REMINDERS.find(({ time }) => !day[time]);
  if (!next) {
    return undefined;
  }

  const dueAt = getReminderDueAt(getLocalDate(now), next, day);
  return now.getTime() >= dueAt.getTime() ? next : undefined;
}

function getLocalDate(now: Date): string {
  return dateFormatter.format(now);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function savePunchState(state: PunchState): Promise<void> {
  const temporaryPath = `${PUNCH_STATE_FILE}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  await rename(temporaryPath, PUNCH_STATE_FILE);
}

async function loadPunchState(today: string): Promise<PunchState> {
  let contents: string;
  try {
    contents = await readFile(PUNCH_STATE_FILE, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }

    const state: PunchState = { version: 1, days: { [today]: {} } };
    await savePunchState(state);
    return state;
  }

  const parsed: unknown = JSON.parse(contents);
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.days)) {
    throw new Error(`Formato inválido em ${PUNCH_STATE_FILE}.`);
  }

  const days: Record<string, PunchDay> = {};
  for (const [date, value] of Object.entries(parsed.days)) {
    if (!isRecord(value)) {
      throw new Error(`Estado inválido para ${date} em ${PUNCH_STATE_FILE}.`);
    }

    const day: PunchDay = {};
    for (const [time, recordedAt] of Object.entries(value)) {
      if (
        !REMINDERS.some((reminder) => reminder.time === time) ||
        typeof recordedAt !== 'string'
      ) {
        throw new Error(`Marcação inválida para ${date} ${time}.`);
      }
      day[time] = recordedAt;
    }
    days[date] = day;
  }

  const state: PunchState = { version: 1, days };
  if (!state.days[today]) {
    state.days[today] = {};
    await savePunchState(state);
  }
  return state;
}

export async function dismissVisibleErrorDialog(page: Page): Promise<boolean> {
  const dialog = page.getByRole('alertdialog').filter({ hasText: /Erro/i });
  if (!(await dialog.isVisible())) {
    return false;
  }

  const okButton = dialog.getByRole('button', { name: /^Ok$/i });
  await okButton.waitFor({ state: 'visible', timeout: 10_000 });
  await okButton.click();
  await dialog.waitFor({ state: 'hidden', timeout: 10_000 });
  console.log('Modal de erro fechado pelo botão OK.');
  return true;
}

class SessionExpiredError extends Error {
  constructor(detail: string) {
    super(`Sessão do portal expirada ou recusada: ${detail}`);
    this.name = 'SessionExpiredError';
  }
}

/**
 * Detecta os avisos de sessão expirada do portal, em qualquer frame:
 * - painel `.msgErro` "Sua sessão expirou. Faça o login novamente";
 * - modal ExtJS "Erro" (ex.: "Não foram encontradas as informações dos perfis").
 * Retorna o texto do aviso, ou undefined se não houver nenhum visível.
 */
export async function getSessionExpiredMessage(
  page: Page,
): Promise<string | undefined> {
  for (const frame of page.frames()) {
    const candidates = [
      frame
        .locator('.msgErro .message')
        .filter({ hasText: /sess[ãa]o expirou|login novamente/i })
        .first(),
      frame.getByRole('alertdialog').filter({ hasText: /Erro/i }).first(),
    ];
    for (const candidate of candidates) {
      try {
        if (await candidate.isVisible()) {
          return (await candidate.innerText()).replace(/\s+/g, ' ').trim();
        }
      } catch {
        // Frame desanexado durante a navegação; tenta o próximo.
      }
    }
  }
  return undefined;
}

/**
 * Depois do clique em Efetuar Marcação, observa a página por alguns segundos.
 * Se o portal responder com sessão expirada/erro, a marcação NÃO foi aceita.
 */
export async function assertPunchNotRejected(
  page: Page,
  observeMs = 6_000,
): Promise<void> {
  const deadline = Date.now() + observeMs;
  while (Date.now() < deadline) {
    const message = await getSessionExpiredMessage(page);
    if (message) {
      await dismissVisibleErrorDialog(page).catch(() => false);
      throw new SessionExpiredError(message);
    }
    await delay(500);
  }
}

export async function acceptCookiePreferencesIfVisible(
  page: Page,
): Promise<boolean> {
  const dialog = page.getByRole('dialog').filter({
    hasText: /Aviso de cookies/i,
  });
  if (!(await dialog.isVisible())) {
    return false;
  }

  const confirmButton = dialog.getByRole('button', {
    name: /Confirmar preferências/i,
  });
  await confirmButton.waitFor({ state: 'visible', timeout: 10_000 });
  await confirmButton.click();
  await dialog.waitFor({ state: 'hidden', timeout: 10_000 });
  console.log('Preferências de cookies confirmadas.');
  return true;
}

export async function clickEnterPortalIfVisible(page: Page): Promise<boolean> {
  const signInButtons = [
    page.locator('#ext-125'),
    page.locator(
      'form.singleSignOn input[type="button"][value="Entrar no portal"]',
    ),
  ];

  for (const button of signInButtons) {
    if (await button.isVisible()) {
      await scrollIntoViewBestEffort(button);
      await button.click();
      console.log('“Entrar no portal” acionado; aguardando o portal carregar.');
      return true;
    }
  }

  return false;
}

export async function clickRegisterHereIfVisible(page: Page): Promise<boolean> {
  const registerButton = page.getByRole('button', { name: /Registre aqui/i });
  const registerLink = page.getByRole('link', { name: /Registre aqui/i });
  const registerInput = page.locator(
    'input[type="button"][value="Registre aqui"]',
  );
  const candidates = [registerButton, registerLink, registerInput];

  for (const candidate of candidates) {
    if (await candidate.isVisible()) {
      await scrollIntoViewBestEffort(candidate);
      await candidate.click();
      console.log('Botão “Registre aqui” acionado.');
      return true;
    }
  }

  return false;
}

export async function clickClockMuralImageIfVisible(
  page: Page,
): Promise<boolean> {
  const image = page.locator(
    '.item[title="Objeto 3321 - Relógio de Ponto Virtual"] .imgCt img.imgMural',
  );
  if (!(await image.isVisible())) {
    return false;
  }

  await scrollIntoViewBestEffort(image);
  await image.click();
  console.log('Imagem do Relógio de Ponto Virtual no mural acionada.');
  return true;
}

export async function getActivePage(
  context: BrowserContext,
  page: Page,
): Promise<Page> {
  const pages = context.pages().filter((candidate) => !candidate.isClosed());
  const activePage = pages.at(-1);
  if (!activePage) {
    throw new NoOpenPagesError();
  }

  for (const candidate of pages) {
    if (candidate !== activePage) {
      await candidate.close();
    }
  }

  if (activePage !== page) {
    console.log('Continuando na aba mais recente; as outras foram fechadas.');
  }

  return activePage;
}

export async function submitPortalCredentialsIfVisible(
  page: Page,
  username: string | undefined,
  password: string | undefined,
): Promise<boolean> {
  if (!username || !password) {
    return false;
  }

  const usernameField = page.locator('#ext-134');
  const passwordField = page.locator('#ext-133');
  if (!(await usernameField.isVisible()) || !(await passwordField.isVisible())) {
    return false;
  }

  await usernameField.fill(username);
  await passwordField.fill(password);
  await page.locator('#ext-131').click();
  return true;
}

export async function submitMicrosoftCredentialsIfVisible(
  page: Page,
  username: string | undefined,
  password: string | undefined,
  submitted = { username: false, password: false },
): Promise<'username' | 'password' | 'both' | false> {
  if (new URL(page.url()).hostname !== 'login.microsoftonline.com') {
    return false;
  }

  const usernameFields = [
    page.locator('input[name="loginfmt"]'),
    page.locator('#i0116'),
    page.locator('input[type="email"]'),
  ];
  const passwordFields = [
    page.locator('input[name="passwd"]'),
    page.locator('#i0118'),
    page.locator('input[type="password"]'),
  ];
  let usernameField: Locator | undefined;
  let passwordField: Locator | undefined;

  for (const field of usernameFields) {
    if (await field.isVisible()) {
      usernameField = field;
      break;
    }
  }
  for (const field of passwordFields) {
    if (await field.isVisible()) {
      passwordField = field;
      break;
    }
  }

  const fillUsername = Boolean(
    username && usernameField && !submitted.username,
  );
  const fillPassword = Boolean(
    password && passwordField && !submitted.password,
  );
  if (!fillUsername && !fillPassword) {
    return false;
  }

  if (fillUsername && usernameField && username) {
    await usernameField.fill(username);
  }
  if (fillPassword && passwordField && password) {
    await passwordField.fill(password);
  }

  const submitButton = page.locator('#idSIButton9');
  if (await submitButton.isVisible()) {
    await submitButton.click();
  } else {
    const activeField = fillPassword ? passwordField : usernameField;
    if (!activeField) {
      return false;
    }
    await activeField.press('Enter');
  }

  if (fillUsername && fillPassword) {
    return 'both';
  }
  return fillUsername ? 'username' : 'password';
}

export async function getVisibleMarkingControl(
  page: Page,
): Promise<Locator | undefined> {
  // O modal do relógio pode estar em um iframe e os ids ExtJS mudam a cada
  // carregamento, então procura em todos os frames por seletores estáveis.
  for (const frame of page.frames()) {
    const candidates = [
      frame.locator('#button-1040'),
      frame.locator('.buttonRelogioVirtual a, .punchButton a').first(),
      frame.getByRole('button', { name: /Efetuar Marca[çc][ãa]o/i }).first(),
      frame.getByText(/^\s*Efetuar Marca[çc][ãa]o\s*$/i).first(),
    ];
    for (const candidate of candidates) {
      try {
        if (await candidate.isVisible()) {
          return candidate;
        }
      } catch {
        // Frame desanexado durante a navegação; tenta o próximo.
      }
    }
  }

  return undefined;
}

/**
 * Rola até o elemento sem exigir que ele esteja "estável": o modal do relógio
 * ExtJS se redesenha continuamente (o horário fica atualizando), e o
 * scrollIntoViewIfNeeded do Playwright esperaria indefinidamente.
 */
export async function scrollIntoViewBestEffort(locator: Locator): Promise<void> {
  try {
    await locator.scrollIntoViewIfNeeded({ timeout: 5_000 });
  } catch {
    await locator
      .evaluate((element) => element.scrollIntoView({ block: 'center' }))
      .catch(() => undefined);
  }
}

export async function clickMarkingControlIfVisible(
  page: Page,
): Promise<boolean> {
  const control = await getVisibleMarkingControl(page);
  if (!control) {
    return false;
  }

  await scrollIntoViewBestEffort(control);
  try {
    await control.click({ timeout: 10_000 });
  } catch (error) {
    if ((error as Error).name !== 'TimeoutError') {
      throw error;
    }
    // O clique normal expirou esperando estabilidade (nenhum clique foi
    // enviado); clica sem as verificações de ação.
    console.log('Botão Efetuar Marcação não estabilizou; clicando sem esperar.');
    await control.click({ force: true, timeout: 10_000 });
  }
  console.log('“Efetuar Marcação” acionado no portal.');
  return true;
}

async function preparePortalSession(
  context: BrowserContext,
  initialPage: Page,
): Promise<Page> {
  let page = await getActivePage(context, initialPage);
  if (page.url() === 'about:blank') {
    await page.goto(ENTRY_URL, { waitUntil: 'domcontentloaded' });
  }

  const deadline = Date.now() + 5 * 60 * 1000;
  let signInClicked = false;
  let registerHereClicked = false;
  let clockImageClicked = false;
  let clockImageClickedAt = 0;
  let loginPrompted = false;
  let credentialsSubmitted = false;
  let microsoftUsernameSubmitted = false;
  let microsoftPasswordSubmitted = false;

  while (Date.now() < deadline) {
    page = await getActivePage(context, page);
    if (page.url() === 'about:blank') {
      await page.goto(ENTRY_URL, { waitUntil: 'domcontentloaded' });
    }

    if (await dismissVisibleErrorDialog(page)) {
      await page.goto(ENTRY_URL, { waitUntil: 'domcontentloaded' });
      signInClicked = false;
      registerHereClicked = false;
      clockImageClicked = false;
      credentialsSubmitted = false;
      microsoftUsernameSubmitted = false;
      microsoftPasswordSubmitted = false;
      continue;
    }

    const expiredMessage = await getSessionExpiredMessage(page);
    if (expiredMessage) {
      console.log(`Sessão expirada (“${expiredMessage}”); acessando o portal novamente.`);
      await page.goto(ENTRY_URL, { waitUntil: 'domcontentloaded' });
      signInClicked = false;
      registerHereClicked = false;
      clockImageClicked = false;
      credentialsSubmitted = false;
      microsoftUsernameSubmitted = false;
      microsoftPasswordSubmitted = false;
      await delay(1_000);
      continue;
    }

    if (await acceptCookiePreferencesIfVisible(page)) {
      continue;
    }

    if (new URL(page.url()).hostname === 'login.microsoftonline.com') {
      const submitted = await submitMicrosoftCredentialsIfVisible(
        page,
        PORTAL_USERNAME,
        PORTAL_PASSWORD,
        {
          username: microsoftUsernameSubmitted,
          password: microsoftPasswordSubmitted,
        },
      );
      if (submitted) {
        microsoftUsernameSubmitted ||= submitted !== 'password';
        microsoftPasswordSubmitted ||= submitted !== 'username';
        console.log('Credenciais de login Microsoft enviadas usando o .env.');
        await delay(500);
        continue;
      }

      if ((!PORTAL_USERNAME || !PORTAL_PASSWORD) && !loginPrompted) {
        console.log(
          'Configure PORTAL_USERNAME e PORTAL_PASSWORD no .env ou conclua o login manualmente.',
        );
        loginPrompted = true;
      }
      await delay(500);
      continue;
    }

    const usernameField = page.locator('#ext-134');
    const passwordField = page.locator('#ext-133');
    if (
      (await usernameField.isVisible()) &&
      (await passwordField.isVisible())
    ) {
      if (
        !credentialsSubmitted &&
        (await submitPortalCredentialsIfVisible(
          page,
          PORTAL_USERNAME,
          PORTAL_PASSWORD,
        ))
      ) {
        credentialsSubmitted = true;
        console.log('Login enviado usando as credenciais configuradas no .env.');
        signInClicked = true;
        await delay(250);
        continue;
      }

      if ((!PORTAL_USERNAME || !PORTAL_PASSWORD) && !loginPrompted) {
        console.log(
          'Configure PORTAL_USERNAME e PORTAL_PASSWORD no .env ou faça login manualmente.',
        );
        loginPrompted = true;
      }
      await delay(500);
      continue;
    }

    if (!signInClicked && (await clickEnterPortalIfVisible(page))) {
      signInClicked = true;
      await delay(250);
      continue;
    }

    if (
      !registerHereClicked &&
      (await clickRegisterHereIfVisible(page))
    ) {
      registerHereClicked = true;
      continue;
    }

    if (
      !clockImageClicked &&
      (await getVisibleMarkingControl(page))
    ) {
      clockImageClicked = true;
    }

    if (
      (!clockImageClicked || Date.now() - clockImageClickedAt > 20_000) &&
      !(await getVisibleMarkingControl(page)) &&
      (await clickClockMuralImageIfVisible(page))
    ) {
      clockImageClicked = true;
      clockImageClickedAt = Date.now();
      console.log('Aguardando o botão Efetuar Marcação ficar visível.');
      continue;
    }

    if (clockImageClicked) {
      if (await getVisibleMarkingControl(page)) {
        console.log('Efetuar Marcação está visível; preparando a página.');
        return page;
      }
    }

    if (
      !loginPrompted &&
      new URL(page.url()).origin !== new URL(ENTRY_URL).origin
    ) {
      console.log(
        'O portal abriu uma página de autenticação. Conclua o login manualmente.',
      );
      loginPrompted = true;
    }

    await delay(500);
  }

  throw new Error(
    'Tempo esgotado aguardando o login, a imagem do relógio no mural e a tela ' +
      'Efetuar Marcação. ' +
      'Verifique o acesso na janela do Firefox.',
  );
}

async function prepareVisibleMarkingPage(page: Page): Promise<void> {
  const deadline = Date.now() + 5 * 60 * 1000;
  while (Date.now() < deadline) {
    await dismissVisibleErrorDialog(page);
    const markingControl = await getVisibleMarkingControl(page);
    if (markingControl) {
      await dismissVisibleErrorDialog(page);
      await scrollIntoViewBestEffort(markingControl);
      return;
    }
    await delay(500);
  }
  throw new Error('Tempo esgotado aguardando Efetuar Marcação ficar visível.');
}

async function launchPortalContext(): Promise<BrowserContext> {
  return firefox.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    viewport: { width: 1280, height: 900 },
    // Fora do Windows o SSO (NTLM) do "Entrar no portal" não é automático e o
    // Firefox pediria usuário/senha em um diálogo nativo; responde com o .env.
    ...(PORTAL_USERNAME && PORTAL_PASSWORD
      ? { httpCredentials: { username: PORTAL_USERNAME, password: PORTAL_PASSWORD } }
      : {}),
  });
}

function isDayComplete(punchState: PunchState, now: Date): boolean {
  const day = punchState.days[getLocalDate(now)] ?? {};
  return REMINDERS.every(({ time }) => day[time]);
}

async function runSchedulerInContext(
  context: BrowserContext,
  punchState: PunchState,
): Promise<void> {
  let page = context.pages()[0];
  if (!page) {
    throw new NoOpenPagesError();
  }
  page = await getActivePage(context, page);

  page = await preparePortalSession(context, page);
  console.log(
    'Portal pronto em uma única aba. Cookies e sessão são mantidos no perfil Playwright.',
  );
  console.log(
    `Lembretes de segunda a sexta-feira (${TIME_ZONE}): ` +
      REMINDERS.map(({ time, label }) => `${time} ${label}`).join(' | '),
  );
  const today = getLocalDate(new Date());
  const completedToday = punchState.days[today];
  console.log(
    `Marcações já registradas hoje: ${
      REMINDERS.filter(({ time }) => completedToday[time])
        .map(({ label }) => label)
        .join(', ') || 'nenhuma'
    }.`,
  );

  let retryAfter = 0;
  let lastWaitMessage = '';
  while (true) {
    const now = new Date();
    const date = getLocalDate(now);
    const day = punchState.days[date] ?? (punchState.days[date] = {});
    const reminder = getNextPendingReminder(now, day);
    const upcoming = REMINDERS.find(({ time }) => !day[time]);
    if (!reminder && upcoming) {
      const dueAt = getReminderDueAt(date, upcoming, day);
      const message = `Próxima marcação: ${upcoming.label} às ${dueAt.toLocaleTimeString('pt-BR', { timeZone: TIME_ZONE })}.`;
      if (message !== lastWaitMessage) {
        console.log(message);
        lastWaitMessage = message;
      }
    }
    if (reminder) {
      if (Date.now() >= retryAfter) {
        console.log(
          `Pendente: ${reminder.label} (${reminder.time}); tentando registrar agora.`,
        );
        try {
          await page.bringToFront();
          // A página fica parada por horas entre marcações e a sessão expira
          // sem aviso; recarrega o portal para refazer o acesso antes de clicar.
          page = await getActivePage(context, page);
          await page.goto(ENTRY_URL, { waitUntil: 'domcontentloaded' });
          page = await preparePortalSession(context, page);
          await prepareVisibleMarkingPage(page);
          if (!(await clickMarkingControlIfVisible(page))) {
            throw new Error('Efetuar Marcação deixou de estar visível antes do clique.');
          }
          await assertPunchNotRejected(page);

          day[reminder.time] = new Date().toISOString();
          await savePunchState(punchState);
          retryAfter = 0;
          console.log(
            `${reminder.label} registrada no acompanhamento local. Restam: ${
              REMINDERS.filter(({ time }) => !day[time])
                .map(({ label }) => label)
                .join(', ') || 'nenhuma marcação prevista para hoje'
            }.`,
          );
          if (isDayComplete(punchState, now)) {
            console.log('Todas as marcações do dia concluídas; encerrando.');
            return;
          }
        } catch (error) {
          if (context.pages().every((candidate) => candidate.isClosed())) {
            throw new NoOpenPagesError();
          }
          if (error instanceof SessionExpiredError) {
            // Nada foi gravado; refaz o acesso e tenta de novo em seguida.
            retryAfter = Date.now() + 3_000;
            console.error(`${error.message}. Marcação não registrada; acessando o portal novamente.`);
            continue;
          }
          retryAfter = Date.now() + 30_000;
          console.error(
            'Não foi possível registrar a próxima marcação. O scheduler tentará ' +
              'novamente em 30 segundos:',
            error,
          );
        }
      }
    }

    await delay(5_000);
  }
}

async function runScheduler(): Promise<void> {
  extraHolidays = await loadExtraHolidays();
  const now = new Date();
  const punchState = await loadPunchState(getLocalDate(now));

  if (!isWorkday(now)) {
    console.log(`${getLocalDate(now)} não é dia útil (fim de semana ou feriado); nada a fazer.`);
    return;
  }
  if (isDayComplete(punchState, now)) {
    console.log('Todas as marcações de hoje já foram feitas; nada a fazer.');
    return;
  }

  while (true) {
    const context = await launchPortalContext();
    try {
      await runSchedulerInContext(context, punchState);
      await context.close();
      return;
    } catch (error) {
      await context.close().catch(() => undefined);
      if (error instanceof NoOpenPagesError) {
        console.error(
          'O Firefox fechou todas as abas. Reiniciando o contexto com o mesmo perfil.',
        );
      } else {
        console.error(
          'Falha ao preparar o portal; reiniciando o navegador em 30 segundos:',
          error,
        );
        await delay(29_000);
      }
      await delay(1_000);
    }
  }
}

async function printStatus(): Promise<void> {
  extraHolidays = await loadExtraHolidays();
  const now = new Date();
  const date = getLocalDate(now);
  const punchState = await loadPunchState(date);
  const day = punchState.days[date];
  const fmt = (d: Date) =>
    d.toLocaleTimeString('pt-BR', { timeZone: TIME_ZONE, hour: '2-digit', minute: '2-digit' });

  console.log(`Apontamentos de ${date}${isWorkday(now) ? '' : ' (não é dia útil)'}:`);
  for (const reminder of REMINDERS) {
    const recordedAt = day[reminder.time];
    if (recordedAt) {
      const at = getPunchInstant(date, reminder.time, recordedAt);
      const origin = recordedAt === at.toISOString() ? 'scheduler' : 'informado manualmente';
      console.log(`  [feito]    ${reminder.label.padEnd(18)} ${fmt(at)} (${origin})`);
      continue;
    }
    const previousDone = REMINDERS.slice(0, REMINDERS.indexOf(reminder)).every(({ time }) => day[time]);
    const when = previousDone ? `previsto para ${fmt(getReminderDueAt(date, reminder, day))}` : 'aguardando a anterior';
    console.log(`  [pendente] ${reminder.label.padEnd(18)} ${when}`);
  }
}

if (require.main === module && process.argv.includes('--status')) {
  printStatus().catch((error: unknown) => {
    console.error('Falha ao ler o status:', error);
    process.exitCode = 1;
  });
} else if (require.main === module) {
  runScheduler().catch((error: unknown) => {
    console.error('Falha ao iniciar o agendador:', error);
    process.exitCode = 1;
  });
}
