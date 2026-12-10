# Servidor de salas do Arena Clash

Programa pequeno (Node.js 18+, **sem dependências**) que liga os dois celulares da mesma sala pelo código de 4 dígitos.
Ele não entende o jogo: só repassa as mensagens de um jogador ao outro.

## Testar no computador
```
cd server
node relay_server.js      # ouve na porta 8080
node test_relay.js        # teste automático (cria sala, entra, troca mensagens, desconecta)
```

## Publicar de graça (Render)
1. Suba este repositório no GitHub (a pasta `server/` já vem nele).
2. No site render.com: **New → Blueprint** e escolha o repositório (usa o `render.yaml` da raiz) — ou **New → Web Service**
   com *Root Directory* `server`, *Build Command* vazio e *Start Command* `node relay_server.js`.
3. Quando terminar, o Render mostra o endereço, por exemplo `https://arena-clash-relay.onrender.com`.
4. No jogo: **SALA → SERVIDOR** e cole o mesmo endereço trocando `https://` por `wss://`
   (ex.: `wss://arena-clash-relay.onrender.com`) → **SALVAR**.
   Se você der exatamente o nome `arena-clash-relay` ao serviço e o nome estiver livre, já funciona sem digitar nada
   (é o endereço padrão em `scripts/net_client.gd`).

Observações: no plano gratuito do Render o servidor "dorme" sem uso; a primeira conexão pode levar até ~1 minuto
(o jogo espera até 40 s). Qualquer outro serviço que rode Node.js (Fly.io, Railway, VPS) também serve; para usar sem HTTPS
(rede local) o endereço é `ws://IP:8080`.

Protocolo (JSON): `create`, `join`, `relay`, `leave`, `ping` → `created`, `joined`, `peer_joined`, `peer_left`, `relay`, `error`, `pong`.
