# Hotspot Wi-Fi — Herculano Gestor

Sistema de captação de clientes pelo Wi-Fi da loja: página cativa pede
nome, WhatsApp e data de nascimento com consentimento LGPD, libera a
internet e alimenta o painel da loja para promoções e aniversários no
WhatsApp.

## Rodar local

```bash
npm start          # http://localhost:4177
npm test           # 21 testes do fluxo completo
```

Primeiro acesso: aba **Acesso Master** cria a senha do Rogerio
(`rogerionegocios682@gmail.com`). Lojas se cadastram em **Nova loja**,
nascem pendentes e o master ativa no Painel Master.

## O que tem

- Página cativa pública por loja (`/c/<token>`): logo, cor e boas-vindas
  configuráveis, máscara/validação de WhatsApp, nascimento, consentimento
  registrado com data/hora, cupom se for aniversário no dia, botão de
  liberação MikroTik quando o roteador informa `link-login-only`.
- Painel da loja: indicadores, link do hotspot, contatos com busca e
  filtros (aniversário hoje/mês), exportação CSV, campanhas de promoção e
  aniversário com modelos `{nome} {loja} {cupom}`, envio assistido por
  `wa.me`, histórico e marcação de enviados.
- Aniversário: fila do dia com cupom configurável, gerada em um toque.
- API oficial do WhatsApp Business: configuração por loja (Phone Number
  ID, token, template aprovado) e disparo por template; sem configuração,
  o sistema não promete disparo automático.
- Segurança: senhas com hash scrypt, sessões assinadas, isolamento por
  loja testado, contatos nunca públicos, descadastro por link assinado,
  só quem consentiu entra em campanha.
- Rede da loja (hotspot privado): em Configurações, estando no Wi-Fi da
  loja, **vincular esta rede** captura o IP público da loja e liga a trava:
  página do cliente e cadastro só funcionam nessa rede; em outro Wi-Fi/4G
  aparece "conecte no Wi-Fi da loja". Suporta mais de um IP, faixa local/
  gateway (MikroTik/UniFi), remoção e renovação (vínculo vale 180 dias).
  Sem vínculo confirmado nada é bloqueado; painel sempre acessível ao dono.
- Roteador: guia MikroTik/UniFi/roteador comum em `docs/guia-roteador.md`
  e exemplo `docs/mikrotik-exemplo.rsc` sem senhas reais.

## Para publicar (próximo passo, com aval)

Hoje os dados ficam em `data.json` local (API testável). Para produção
multi-lojas, o passo é publicar como os outros sistemas (Vercel) trocando
o arquivo por banco compartilhado em tabela própria — **sem tocar** nos
bancos do TurismoOS/JC Emp/PDV. Variáveis: `HOTSPOT_SECRET` forte e a
conexão do banco escolhido. Depois: configurar o roteador da loja piloto
e, se quiser disparo automático, abrir a conta Meta Business/WhatsApp API
com número dedicado e template aprovado.
