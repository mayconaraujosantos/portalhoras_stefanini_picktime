import assert from 'node:assert/strict';
import test from 'node:test';
import { firefox } from 'playwright';
import {
  acceptCookiePreferencesIfVisible,
  assertPunchNotRejected,
  getSessionExpiredMessage,
  clickClockMuralImageIfVisible,
  clickEnterPortalIfVisible,
  clickMarkingControlIfVisible,
  clickRegisterHereIfVisible,
  dismissVisibleErrorDialog,
  getActivePage,
  getDueReminder,
  getNextPendingReminder,
  getReminderDueAt,
  isHoliday,
  isWorkday,
  submitMicrosoftCredentialsIfVisible,
  submitPortalCredentialsIfVisible,
  getVisibleMarkingControl,
} from './scheduler';

test('identifica os quatro lembretes no horário de São Paulo', () => {
  const cases = [
    ['2026-11-16T11:00:00.000Z', 'Entrada'],
    ['2026-11-16T15:00:00.000Z', 'Saída para almoço'],
    ['2026-11-16T16:00:00.000Z', 'Volta do almoço'],
    ['2026-11-16T20:00:00.000Z', 'Saída'],
  ] as const;

  for (const [isoDate, expectedLabel] of cases) {
    assert.equal(getDueReminder(new Date(isoDate))?.label, expectedLabel);
  }
});

test('não agenda lembretes nos fins de semana nem fora dos horários configurados', () => {
  assert.equal(getDueReminder(new Date('2026-11-14T11:00:00.000Z')), undefined);
  assert.equal(getDueReminder(new Date('2026-11-16T11:01:00.000Z')), undefined);
});

test('recupera a próxima marcação vencida sem repetir as já concluídas', () => {
  const m = 'manual-confirmed';
  const lunch = new Date('2026-11-16T15:30:00.000Z');
  assert.equal(
    getNextPendingReminder(lunch, { '08:00': m })?.label,
    'Saída para almoço',
  );
  assert.equal(
    getNextPendingReminder(lunch, { '08:00': m, '12:00': m }),
    undefined,
  );

  const afternoon = new Date('2026-11-16T16:30:00.000Z');
  assert.equal(
    getNextPendingReminder(afternoon, { '08:00': m, '12:00': m })?.label,
    'Volta do almoço',
  );
});

test('usa almoço às 12h e 13h e recupera as etapas vencidas em sequência', () => {
  const m = 'manual-confirmed';
  const date = '2026-11-16';
  const out = { time: '12:00', label: 'Saída para almoço' } as const;
  const back = { time: '13:00', label: 'Volta do almoço' } as const;

  assert.equal(
    getReminderDueAt(date, out, { '08:00': m }).toISOString(),
    '2026-11-16T15:00:00.000Z',
  );
  assert.equal(
    getReminderDueAt(date, back, { '08:00': m, '12:00': m }).toISOString(),
    '2026-11-16T16:00:00.000Z',
  );

  const afterLunch = new Date('2026-11-16T17:30:00.000Z');
  assert.equal(getNextPendingReminder(afterLunch, { '08:00': m })?.label, out.label);
  assert.equal(
    getNextPendingReminder(afterLunch, {
      '08:00': m,
      '12:00': '2026-11-16T17:30:00.000Z',
    })?.label,
    back.label,
  );
});

test('reconhece feriados nacionais, Sexta-feira Santa e feriados extras', () => {
  assert.equal(isHoliday('2026-11-20', new Set()), true); // Consciência Negra
  assert.equal(isHoliday('2026-12-25', new Set()), true);
  assert.equal(isHoliday('2026-04-03', new Set()), true); // Sexta-feira Santa 2026
  assert.equal(isHoliday('2027-03-26', new Set()), true); // Sexta-feira Santa 2027
  assert.equal(isHoliday('2026-11-17', new Set()), false);
  assert.equal(isHoliday('2026-11-17', new Set(['2026-11-17'])), true);

  // 20/11/2026 é sexta-feira, mas feriado: nenhuma marcação.
  assert.equal(isWorkday(new Date('2026-11-20T12:00:00.000Z')), false);
  assert.equal(
    getNextPendingReminder(new Date('2026-11-20T12:00:00.000Z'), {}),
    undefined,
  );
  assert.equal(isWorkday(new Date('2026-11-17T12:00:00.000Z')), true);
  assert.equal(
    getNextPendingReminder(new Date('2026-11-17T11:00:00.000Z'), {})?.label,
    'Entrada',
  );
  assert.equal(
    getNextPendingReminder(new Date('2026-11-17T10:59:00.000Z'), {}),
    undefined,
  );
});

test('saída completa 8 horas trabalhadas usando as marcações reais', () => {
  const m = 'manual-confirmed';
  // 17:18 em São Paulo: a volta do almoço deve ser registrada imediatamente.
  const late = new Date('2026-11-16T20:18:00.000Z');
  assert.equal(
    getNextPendingReminder(late, { '08:00': m, '12:00': m })?.label,
    'Volta do almoço',
  );

  // Voltou às 17:20 após 4h de manhã: saída só às 21:20 (8h no total).
  const day = { '08:00': m, '12:00': m, '13:00': '2026-11-16T20:20:00.000Z' };
  assert.equal(
    getReminderDueAt('2026-11-16', { time: '17:00', label: 'Saída' }, day).toISOString(),
    '2026-11-17T00:20:00.000Z',
  );
  assert.equal(
    getNextPendingReminder(new Date('2026-11-17T00:19:00.000Z'), day),
    undefined,
  );
  assert.equal(
    getNextPendingReminder(new Date('2026-11-16T21:00:00.000Z'), day),
    undefined,
  );
  assert.equal(
    getNextPendingReminder(new Date('2026-11-17T00:20:00.000Z'), day)?.label,
    'Saída', // já é dia 17 em UTC, mas ainda 16/11 21:20 em SP
  );

  const lateStart = {
    '08:00': '2026-11-16T18:00:00.000Z',
    '12:00': '2026-11-16T18:01:00.000Z',
    '13:00': '2026-11-16T18:02:00.000Z',
  };
  assert.equal(
    getReminderDueAt(
      '2026-11-16',
      { time: '17:00', label: 'Saída' },
      lateStart,
    ).toISOString(),
    '2026-11-17T02:01:00.000Z',
  );
  assert.equal(
    getNextPendingReminder(new Date('2026-11-17T02:00:59.000Z'), lateStart),
    undefined,
  );
  assert.equal(
    getNextPendingReminder(new Date('2026-11-17T02:01:00.000Z'), lateStart)?.label,
    'Saída',
  );
});

test('fecha modal de erro pelo botão OK e continua na página', async () => {
  const browser = await firefox.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div role="alertdialog" aria-labelledby="error-title">
        <h2 id="error-title">Erro</h2>
        <p>Não foram encontradas as informações dos perfis.</p>
        <button onclick="this.closest('[role=alertdialog]').remove()">Ok</button>
      </div>
      <button>Relógio de Ponto Virtual</button>
    `);

    assert.equal(await dismissVisibleErrorDialog(page), true);
    assert.equal(await page.getByRole('alertdialog').count(), 0);
    assert.equal(
      await page.getByRole('button', { name: /Relógio de Ponto Virtual/i }).isVisible(),
      true,
    );
    assert.equal(await dismissVisibleErrorDialog(page), false);
  } finally {
    await browser.close();
  }
});

test('confirma preferências no modal de cookies e continua na página', async () => {
  const browser = await firefox.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div role="dialog" aria-labelledby="cookie-title">
        <h2 id="cookie-title">Aviso de cookies</h2>
        <input type="checkbox" class="checkOpcionais">
        <button onclick="this.closest('[role=dialog]').remove()">
          Confirmar preferências
        </button>
      </div>
      <button>Entrar no portal</button>
    `);

    assert.equal(await page.locator('.checkOpcionais').isChecked(), false);
    assert.equal(await acceptCookiePreferencesIfVisible(page), true);
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(
      await page.getByRole('button', { name: /Entrar no portal/i }).isVisible(),
      true,
    );
  } finally {
    await browser.close();
  }
});

test('clica no botão SSO Entrar no portal mapeado no README', async () => {
  const browser = await firefox.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <form class="fields" style="display:none">
        <input type="button" id="ext-131" value="Entrar no portal">
      </form>
      <form class="singleSignOn">
        <input type="button" id="ext-125" value="Entrar no portal"
          onclick="this.dataset.clicked = 'true'">
      </form>
    `);

    assert.equal(await clickEnterPortalIfVisible(page), true);
    assert.equal(
      await page.locator('#ext-125').getAttribute('data-clicked'),
      'true',
    );
    assert.equal(
      await page.locator('#ext-131').getAttribute('data-clicked'),
      null,
    );
  } finally {
    await browser.close();
  }
});

test('clica em Registre aqui apenas quando o botão está visível', async () => {
  const browser = await firefox.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <button onclick="
        this.remove();
        document.body.insertAdjacentHTML('beforeend', '<button>Efetuar Marcação</button>');
      ">Registre aqui</button>
    `);

    assert.equal(await clickRegisterHereIfVisible(page), true);
    assert.equal(
      await page.getByRole('button', { name: /Efetuar Marcação/i }).isVisible(),
      true,
    );
    assert.equal(await clickRegisterHereIfVisible(page), false);
  } finally {
    await browser.close();
  }
});

test('clica apenas na imagem do cartão do Relógio de Ponto Virtual', async () => {
  const browser = await firefox.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div class="item" title="Aviso geral">
        <div class="imgCt"><img class="imgMural" alt="Aviso"></div>
      </div>
      <div class="item" title="Objeto 3321 - Relógio de Ponto Virtual">
        <div class="imgCt">
          <img class="imgMural" alt="Relógio"
            onclick="this.dataset.clicked = 'true'">
        </div>
        <button>Efetuar Marcação</button>
      </div>
    `);

    assert.equal(await clickClockMuralImageIfVisible(page), true);
    assert.equal(
      await page
        .locator(
          '.item[title="Objeto 3321 - Relógio de Ponto Virtual"] img.imgMural',
        )
        .getAttribute('data-clicked'),
      'true',
    );
    assert.equal(
      await page.locator('.item[title="Aviso geral"] img.imgMural').getAttribute('data-clicked'),
      null,
    );
    assert.equal(
      await page.getByRole('button', { name: /Efetuar Marcação/i }).isVisible(),
      true,
    );
  } finally {
    await browser.close();
  }
});

test('localiza Efetuar Marcação pelo id mapeado no HTML', async () => {
  const browser = await firefox.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <a role="button" aria-hidden="false" id="button-1040">
        <span>Efetuar Marcação</span>
      </a>
    `);

    const control = await getVisibleMarkingControl(page);
    assert.ok(control);
    assert.equal(await control.getAttribute('id'), 'button-1040');
  } finally {
    await browser.close();
  }
});

test('clica em Efetuar Marcação apenas quando o controle está visível', async () => {
  const browser = await firefox.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <div id="ext-392">
        <a role="button" aria-hidden="false" id="button-1040"
          onclick="this.dataset.clicked = 'true'">
          <span>Efetuar Marcação</span>
        </a>
      </div>
    `);

    assert.equal(await clickMarkingControlIfVisible(page), true);
    assert.equal(
      await page.locator('#button-1040').getAttribute('data-clicked'),
      'true',
    );
    await page.locator('#ext-392').evaluate((element) => element.remove());
    assert.equal(await clickMarkingControlIfVisible(page), false);
  } finally {
    await browser.close();
  }
});

test('preenche o formulário do portal apenas com as credenciais fornecidas', async () => {
  const browser = await firefox.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <input id="ext-134">
      <input id="ext-133" type="password">
      <button id="ext-131" onclick="this.dataset.clicked = 'true'">Entrar</button>
    `);

    assert.equal(await submitPortalCredentialsIfVisible(page, '', 'secret'), false);
    assert.equal(await page.locator('#ext-134').inputValue(), '');
    assert.equal(
      await submitPortalCredentialsIfVisible(page, 'test@example.com', 'secret'),
      true,
    );
    assert.equal(await page.locator('#ext-134').inputValue(), 'test@example.com');
    assert.equal(await page.locator('#ext-133').inputValue(), 'secret');
    assert.equal(await page.locator('#ext-131').getAttribute('data-clicked'), 'true');
  } finally {
    await browser.close();
  }
});

test('preenche usuário e senha nas etapas de login SAML da Microsoft', async () => {
  const browser = await firefox.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('https://login.microsoftonline.com/**', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `
          <div id="form">
            <input id="i0116" name="loginfmt">
            <button type="button" id="idSIButton9">Next</button>
          </div>
        `,
      }),
    );
    await page.goto(
      'https://login.microsoftonline.com/example-tenant/saml2?SAMLRequest=test',
    );
    await page.locator('#idSIButton9').evaluate((button) => {
      button.addEventListener('click', () => {
        document.body.dataset.username =
          document.querySelector<HTMLInputElement>('#i0116')?.value ?? '';
        const form = document.querySelector('#form');
        if (!form) {
          throw new Error('Formulário de teste não encontrado.');
        }
        form.innerHTML = `
          <input id="i0118" name="passwd" type="password">
          <button type="button" id="idSIButton9">Sign in</button>
        `;
      });
    });

    const submitted = { username: false, password: false };
    const usernameResult = await submitMicrosoftCredentialsIfVisible(
      page,
      'user@example.com',
      'test-password',
      submitted,
    );
    assert.equal(usernameResult, 'username');
    submitted.username = true;
    assert.equal(
      await page.locator('body').getAttribute('data-username'),
      'user@example.com',
    );

    const passwordResult = await submitMicrosoftCredentialsIfVisible(
      page,
      'user@example.com',
      'test-password',
      submitted,
    );
    assert.equal(passwordResult, 'password');
    assert.equal(await page.locator('#i0118').inputValue(), 'test-password');
  } finally {
    await browser.close();
  }
});

test('não envia credenciais Microsoft fora do domínio de autenticação', async () => {
  const browser = await firefox.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <input id="i0116" name="loginfmt">
      <input id="i0118" name="passwd" type="password">
      <button id="idSIButton9">Sign in</button>
    `);

    assert.equal(
      await submitMicrosoftCredentialsIfVisible(
        page,
        'user@example.com',
        'test-password',
      ),
      false,
    );
    assert.equal(await page.locator('#i0116').inputValue(), '');
    assert.equal(await page.locator('#i0118').inputValue(), '');
  } finally {
    await browser.close();
  }
});

test('mantém apenas a aba mais recente e detecta quando todas fecham', async () => {
  const browser = await firefox.launch({ headless: true });
  try {
    const context = await browser.newContext();
    const firstPage = await context.newPage();
    const activePage = await context.newPage();

    assert.equal(await getActivePage(context, firstPage), activePage);
    assert.equal(firstPage.isClosed(), true);
    assert.equal(context.pages().length, 1);

    await activePage.close();
    await assert.rejects(
      getActivePage(context, activePage),
      /fechou todas as abas do contexto persistente/i,
    );
  } finally {
    await browser.close();
  }
});

test('detecta o painel de sessão expirada do portal', async () => {
  const browser = await firefox.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<div id="ok">Portal</div>');
    assert.equal(await getSessionExpiredMessage(page), undefined);

    await page.setContent(`
      <div class="x-autocontainer-innerCt"><div class="msgErro">
        <div class="message">Sua sessão expirou. Faça o login novamente</div>
        <div class="details" style="visibility: hidden;">User not logged or logged without database initialization</div>
      </div></div>
    `);
    assert.equal(
      await getSessionExpiredMessage(page),
      'Sua sessão expirou. Faça o login novamente',
    );
  } finally {
    await browser.close();
  }
});

test('marcação é recusada quando o portal responde com sessão expirada após o clique', async () => {
  const browser = await firefox.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<div id="root"></div>');
    await assertPunchNotRejected(page, 600); // nada aparece: aceita

    await page.evaluate(() => {
      setTimeout(() => {
        document.getElementById('root')!.innerHTML =
          '<div class="msgErro"><div class="message">Sua sessão expirou. Faça o login novamente</div></div>';
      }, 200);
    });
    await assert.rejects(assertPunchNotRejected(page, 2_000), {
      name: 'SessionExpiredError',
    });

    await page.setContent(`
      <div role="alertdialog"><h2>Erro</h2><p>Não foram encontradas as informações dos perfis.</p>
      <button onclick="this.closest('[role=alertdialog]').remove()">Ok</button></div>
    `);
    await assert.rejects(assertPunchNotRejected(page, 1_000), {
      name: 'SessionExpiredError',
    });
    assert.equal(await page.getByRole('alertdialog').count(), 0); // modal fechado
  } finally {
    await browser.close();
  }
});
