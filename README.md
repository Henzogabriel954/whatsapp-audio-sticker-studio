# HStick — Audio Sticker Studio (WhatsApp)

Aplicação web em **Node.js + Express + Baileys + FFmpeg** com estúdio público e painel administrativo em portas separadas para montar, pré-visualizar em loop sincronizado e enviar **figurinhas com áudio (Audio Stickers)** no WhatsApp.

## Portas e arquitetura

- **Site público (`PORT=3000` / host `3090`):**
  - Estúdio de figurinhas **HStick** com preview ao vivo (corte de tempo, áudio original/separado, enquadramento `Inteiro` ou `Preenchido 1:1` arrastável).
  - Cadastro de usuário com confirmação real no WhatsApp via botões clicáveis **Sim / Não** (com fallback por texto `SIM`/`NAO`, ou alternável por `VERIFICATION_MESSAGE_MODE=buttons|text|poll`).
  - Limite diário padrão de **2 figurinhas/dia** por conta (`America/Sao_Paulo`, redefinido à meia-noite).
  - Destino travado exclusivamente no número verificado da conta autenticada.
- **Painel administrativo isolado (`ADMIN_PORT=3001` / host `3091`):**
  - Protegido por `ACCESS_PIN` (`REQUIRE_ACCESS_PIN=true`).
  - Pareamento do bot WhatsApp (QR Code, reconectar e desconectar).
  - Gestão de contas: alterar limite diário individual, zerar uso de hoje, bloquear/ativar e excluir contas, além de acompanhar verificações pendentes e histórico.

## Conversão e envio Baileys

- `.webp`: `512×512`, animado em loop (`-loop 0`), redução adaptativa de FPS (10–15 fps) e qualidade (`-q:v`) para permanecer abaixo de **500 KB**.
- `.ogg`: `libopus`, mono (`-ac 1`), `48000 Hz`, `64k`, cortado na mesma duração em milissegundos dos frames `ANMF` do WebP.
- Patch idempotente em `proto.Message.encode` (`protobufjs/minimal`): `Message -> tag 134 -> tag 1 -> tag 26 (StickerMessage + tag 26: AudioMessage)`.

## Como rodar localmente

Pré-requisitos: **Node.js >= 20** (recomendado 22 LTS) e **FFmpeg / FFprobe** (`libwebp` + `libopus`) no `PATH`.

```bash
cp .env.example .env
npm install
npm start
```

- Estúdio público: `http://localhost:3000`
- Painel administrativo (QR e contas): `http://localhost:3001`

## Docker / Portainer

```bash
docker compose up -d --build
```

- Sessão do WhatsApp persiste em `whatsapp_auth` (`/app/auth`) e contas/cotas em `whatsapp_data` (`/app/data`).
- Configure `REQUIRE_ACCESS_PIN=true`, `ACCESS_PIN=<seu-pin>` e opcionalmente `VERIFICATION_MESSAGE_MODE=buttons` (`text` ou `poll`) nas variáveis de ambiente da stack no Portainer.

## Validação no WhatsApp

> **Nota:** o WhatsApp Web normalmente não reproduz áudio de figurinhas. Faça a validação final abrindo a figurinha recebida no aplicativo **WhatsApp Mobile (Android ou iOS)**.
