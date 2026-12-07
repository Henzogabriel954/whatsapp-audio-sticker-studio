# Audio Sticker Studio (WhatsApp)

Aplicação web pessoal em **Node.js + Express + Baileys + FFmpeg** para montar, pré-visualizar em loop sincronizado e enviar **figurinhas com áudio (Audio Stickers)** para qualquer número de WhatsApp.

## Recursos

- **Estúdio Web com Preview ao Vivo:** upload de vídeo, GIF ou imagem, escolha entre áudio original do vídeo ou áudio separado (MP3/WAV/OGG), corte preciso de início e duração (0,5s a 10s), enquadramento **Inteiro** (`contain`) ou **Preenchido 1:1** (`cover`) e loop sincronizado em tempo real.
- **Conversão FFmpeg:**
  - `.webp`: `512×512`, animado em loop (`-loop 0`), redução adaptativa de FPS (10–15 fps) e qualidade (`-q:v`) para ficar abaixo de **500 KB**.
  - `.ogg`: `libopus`, mono (`-ac 1`), `48000 Hz`, `64k`, cortado exatamente na mesma duração (em milissegundos) dos frames `ANMF` do WebP gerado.
- **Patch Protobuf Baileys:** hook idempotente em `proto.Message.encode` (`protobufjs/minimal`) empacotando `Message -> tag 134 (FutureProofMessage) -> tag 1 (Message) -> tag 26 (StickerMessage + tag 26: AudioMessage)` e enviando via `relayMessage` mantendo `<enc mediatype="sticker">`.
- **Segurança:** proteção opcional por `ACCESS_PIN`, headers via `helmet`, rate limit por IP em `POST /api/send-audio-sticker` e limpeza automática dos arquivos temporários.

## Como rodar localmente

Pré-requisitos: **Node.js >= 20** (recomendado 22 LTS) e **FFmpeg / FFprobe** (com `libwebp` e `libopus`) no `PATH`.

```bash
cp .env.example .env
npm install
npm start
```

Acesse `http://localhost:3000` (ou `http://localhost:3000/api/qr`) e escaneie o QR Code com o WhatsApp (**Aparelhos conectados > Conectar aparelho**). A sessão fica salva em `./auth`.

## Como rodar com Docker / Portainer

```bash
docker compose up -d --build
```

- A sessão do WhatsApp persiste no volume nomeado `whatsapp_auth` montado em `/app/auth`.
- Para ativar PIN obrigatório de acesso, defina `REQUIRE_ACCESS_PIN=true` e `ACCESS_PIN=<seu-pin>` nas variáveis de ambiente da stack no Portainer.

## Validação no WhatsApp

> **Nota:** o WhatsApp Web normalmente não reproduz áudio de figurinhas. Faça a validação final abrindo a figurinha recebida no aplicativo **WhatsApp Mobile (Android ou iOS)**.
