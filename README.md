# 📅 Organizador Semanal

Site para montar a **grade semanal** com a ajuda de uma **IA integrada** (Claude, da Anthropic),
com **meta diária de horas de estudo** escolhida pelo próprio usuário e **contas criadas por e-mail**.

![Tela do Organizador Semanal](screenshot.png)

## Funcionalidades

- **Contas por e-mail**: cadastro com nome, e-mail e senha. Um código de 6 dígitos é enviado
  para o e-mail e precisa ser confirmado antes de usar o site. Senhas guardadas com hash (scrypt)
  e sessões por cookie `HttpOnly`.
- **Esqueci minha senha**: na tela de login, a pessoa informa o e-mail e recebe um código de
  6 dígitos (vale 15 minutos) para criar uma nova senha. Ao trocar a senha, todas as sessões
  abertas em outros aparelhos são encerradas.
- **Grade semanal**: atividades de segunda a domingo, com horário e categoria
  (Estudo, Trabalho, Lazer, Saúde, Outro). Clique num espaço vazio da grade para criar uma
  atividade, ou numa atividade para editar, excluir ou marcar como concluída.
- **Meta diária de estudo**: cada usuário escolhe quantas horas por dia quer estudar.
  O painel mostra, para cada dia da semana, quanto estudo está **planejado** na grade e quanto já
  foi **concluído**. As marcações de "concluído" valem para a semana atual e recomeçam na
  semana seguinte.
- **Assistente de IA (opcional)**: um chat dentro do site que conhece sua grade e sua meta. Peça coisas como
  *"Trabalho de seg a sex das 9h às 18h, encaixe meus estudos à noite"*. A IA responde e
  **sugere** mudanças; nada muda na grade até você clicar em **Aplicar mudanças**.
  Sem a chave da API configurada, o chat fica escondido e o resto do site funciona normalmente.

## Como rodar

Requisitos: **Node.js 22.13 ou mais novo**.

```bash
npm install
cp .env.example .env   # depois edite o .env
npm start
```

Abra <http://localhost:3000>.

### Configuração (`.env`)

| Variável | Para que serve |
|---|---|
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Banco de dados na nuvem (Turso, plano grátis). **Se ficarem vazios**, os dados ficam no arquivo `data/organizador.db`. |
| `ANTHROPIC_API_KEY` | **Opcional.** Chave da API da Anthropic para o chat de IA (pago por uso). Sem ela, o chat não aparece. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` | Servidor de e-mail para enviar os códigos de confirmação (Gmail, Outlook, SendGrid, Brevo etc.). **Se `SMTP_HOST` ficar vazio**, o código aparece no terminal do servidor — útil para testar. |
| `COOKIE_SECURE` | Coloque `true` quando o site estiver publicado com HTTPS. |
| `PORT` | Porta do servidor (padrão 3000). |

> Para usar o Gmail, ative a verificação em duas etapas e crie uma "senha de app":
> `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`.

## Publicar de graça (Render + Turso + Gmail)

1. **Banco (Turso)**: crie uma conta em <https://turso.tech>, crie um banco e copie a
   **URL** (começa com `libsql://`) e um **token** (Create Token).
2. **E-mail (Gmail)**: ative a verificação em duas etapas na conta Google e crie uma
   **senha de app**.
3. **Site (Render)**: crie uma conta em <https://render.com> com o GitHub, clique em
   **New → Blueprint** e escolha este repositório. O arquivo `render.yaml` já configura tudo;
   o Render só vai pedir os valores: `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `SMTP_USER`
   (seu Gmail), `SMTP_PASS` (senha de app), `EMAIL_FROM` e, se quiser a IA, `ANTHROPIC_API_KEY`.
4. Pronto: o Render mostra o link do site (algo como `https://organizador-semanal.onrender.com`).

> No plano grátis do Render o site "dorme" após 15 minutos sem uso; a primeira visita depois
> disso demora cerca de 1 minuto para abrir. Os dados não se perdem, porque ficam no Turso.

## Estrutura

```
src/
  server.js   rotas da API (contas, grade, meta, IA) e servidor web
  auth.js     senhas, sessões, códigos de confirmação e de redefinição de senha
  mailer.js   envio de e-mail (nodemailer)
  ai.js       integração com o Claude (respostas estruturadas em JSON)
  db.js       banco de dados (Turso na nuvem, ou arquivo local data/organizador.db)
public/
  index.html, style.css, app.js   interface do site
```

## Sobre a IA

O assistente usa o modelo `claude-opus-5-5` com **saída estruturada**: a IA sempre devolve uma
mensagem de texto + listas de atividades para adicionar/remover (e, se você pedir, uma nova
meta). O servidor valida tudo antes de gravar. Também está ativado o *fallback* automático do
lado da API: se o modelo principal recusar um pedido, a API tenta outro modelo sozinha.
