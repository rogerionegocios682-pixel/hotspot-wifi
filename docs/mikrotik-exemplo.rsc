# Hotspot Wi-Fi Herculano Gestor — exemplo MikroTik RouterOS 7
# TROQUE os valores marcados com <> antes de importar. Sem senhas reais aqui.
# Importar: WinBox > Files (arraste o arquivo) > New Terminal: /import file-name=mikrotik-exemplo.rsc

# 1) Walled garden: libera o domínio do sistema antes do login
/ip hotspot walled-garden
add dst-host=<SEU-DOMINIO> action=allow comment="Hotspot Herculano Gestor"

# 2) Perfil de usuário do hotspot (tempo de sessão)
/ip hotspot user profile
add name=clientes session-timeout=3h shared-users=1

# 3) Usuário compartilhado que a página cativa usa para liberar a internet
#    (a identificação do cliente é o cadastro na página, não este usuário)
/ip hotspot user
add name=cliente password=<TROQUE-ESTA-SENHA> profile=clientes comment="Liberacao pos-cadastro"

# 4) Página de login do hotspot redirecionando para a página cativa da loja:
#    edite hotspot/login.html com um redirect para:
#    https://<SEU-DOMINIO>/c/<TOKEN-DA-LOJA>?link-login-only=$(link-login-only)&dst=$(link-orig)
#
#    Exemplo de login.html mínimo:
#    <html><head><meta http-equiv="refresh"
#      content="0;url=https://<SEU-DOMINIO>/c/<TOKEN-DA-LOJA>?link-login-only=$(link-login-only)&dst=$(link-orig)">
#    </head><body>Redirecionando...</body></html>
