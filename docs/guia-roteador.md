# Guia do roteador — Hotspot Wi-Fi Herculano Gestor

A página cativa de cada loja é `https://SEU-DOMINIO/c/<token-da-loja>`
(o link aparece no painel, em Início). Troque `SEU-DOMINIO` pelo domínio
onde o sistema estiver publicado (ex.: projeto na Vercel).

## Opção 1 — MikroTik (recomendado para loja)

Pré-requisito: MikroTik com RouterOS 7, rede de clientes separada
(ex.: `192.168.50.0/24` na interface do Wi-Fi de clientes).

1. WinBox → **IP → Hotspot → Hotspot Setup** na interface dos clientes,
   rede `192.168.50.0/24`, pool de IPs, DNS do roteador, sem login por
   usuário/senha do MikroTik (quem cadastra é a nossa página).
2. **IP → Hotspot → Server Profiles**: no perfil criado, em
   **Login** marque apenas `HTTP PAP` e `Cookie` se for usar o login do
   MikroTik; para liberar direto após o cadastro, use um usuário
   compartilhado `cliente` (ver `mikrotik-exemplo.rsc`) — a página cativa
   recebe `link-login-only` e mostra o botão **Liberar internet**.
3. **Walled Garden** (liberar antes do login): permita o domínio do
   sistema, senão a página cativa não abre:
   `/ip hotspot walled-garden add dst-host=SEU-DOMINIO action=allow`
4. Redirecione a página de login do hotspot para a página cativa:
   edite `login.html` do hotspot (Files → hotspot) para redirecionar a
   `https://SEU-DOMINIO/c/<token>?link-login-only=$(link-login-only)&dst=$(link-orig)`.
5. Tempo de sessão: **IP → Hotspot → User Profiles**, `session-timeout`
   de 2h–4h é um bom equilíbrio (renova o contato sem irritar).
6. Teste: conecte um celular na rede, cadastre nome/WhatsApp/nascimento,
   toque em **Liberar internet** e confirme que navega; confira o contato
   no painel da loja.

Arquivo de exemplo comentado: `mikrotik-exemplo.rsc` (sem senhas reais —
troque os valores marcados antes de importar).

## Opção 2 — UniFi (Ubiquiti)

Controller → Settings → Guest Control → ative o Guest Portal e use
**External Portal Server** apontando para o domínio do sistema, com a URL
da loja `/c/<token>`. Libere o domínio em Pre-Authorization Access.
A liberação pós-cadastro usa a API do controller (etapa de integração
futura; hoje o cliente cadastra e a rede de convidados pode ficar aberta
com tempo limite, usando a página só para captação).

## Opção 3 — Roteador comum (sem página cativa)

Roteadores domésticos não têm portal cativo. Alternativas práticas:
- QR Code na mesa/balcão apontando para o link `/c/<token>` com a chamada
  "Cadastre-se e receba promoções e presente de aniversário" (capta igual,
  só não bloqueia a internet).
- Trocar por um MikroTik hAP ax² / RB750Gr3 ou UniFi — custo único e o
  hotspot passa a liberar a internet só após o cadastro.

## WhatsApp

- **Envio assistido (já funciona):** no painel, cada campanha gera o link
  `wa.me` com a mensagem pronta; a loja toca em Enviar e confirma no
  WhatsApp. Bom para dezenas de contatos.
- **API oficial (disparo automático):** exige conta Meta Business, número
  dedicado (não pode ser o WhatsApp comum em uso), verificação da empresa
  e template de marketing aprovado. Com isso, preencha em Configurações o
  Phone Number ID, o token e o nome do template; o botão "Disparar pela
  API oficial" passa a aparecer. Custo por conversa de marketing conforme
  tabela da Meta.
- Nunca dispare para quem não consentiu; o sistema só inclui quem aceitou
  e remove quem descadastrou (link de descadastro na tela de sucesso).
