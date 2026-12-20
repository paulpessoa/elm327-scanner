# Textos da nuvem (rascunho)

Textos das telas de conta, envio, compartilhamento, fila e erros. Status: rascunho para revisão do Paul. O modo ao vivo
e os tokens já estão implementados, e os textos da tela podem diferir dos daqui.

Regras de uso:

- Termos fixos: "conta", "nuvem", "envio" (o que sobe), "Meus envios", "Fila de envio", "compartilhar", "link".
- Os textos entre chaves (`{nome}`, `{e-mail}`) são preenchidos pelo app.
- Textos marcados com (2a), (2b), (3) ou (4) indicam a fase do plano a que pertencem. (3) é o modo ao vivo (`docs/ao-vivo-mcp.md`, fase 3); (4) é o token para agentes e a tela de tokens (fase 4). As fases 3 e 4 já estão implementadas.
- Textos do modo ao vivo e de tokens usam "Ao vivo", "token" e "agente". Nunca "streaming" ou "API" nas telas. "MCP" só aparece como subtítulo de Conectar agente, para quem já conhece o termo.
- O termo é pedido na hora da ação que precisa dele (enviar, ligar o Ao vivo, gerar token), numa folha curta, e a ação segue sozinha depois do aceite. VIN e GPS começam sempre desmarcados.
- O aviso de retenção (12 meses) só vai ao ar depois que o cron da fase 2a existir.

| Chave | Texto para |
|---|---|
| entrar.titulo | (sem título: a tela já se chama Minha conta) |
| entrar.explica | Sem conta, tudo fica só neste aparelho. |
| entrar.email.rotulo | Seu e-mail |
| entrar.email.enviar | Enviar código |
| entrar.codigo.titulo | (sem título) |
| entrar.codigo.explica | Código enviado para {e-mail}. Veja também o spam. |
| entrar.codigo.errado | Código incorreto. Confira os números e tente de novo. |
| entrar.codigo.reenviar | Reenviar código |
| entrar.codigo.reenviado | Código enviado de novo. Use sempre o último que chegou. |
| entrar.sucesso | (sem recado: a tela mostra "Entrou como {e-mail}". Vindo de Conectar agente, volta para lá.) |
| sair | Sair da conta |
| consentimento.titulo | Antes de continuar |
| consentimento.finalidade | O que você enviar fica na sua conta, para rever e compartilhar por link. |
| consentimento.vin.rotulo | Incluir o VIN (identifica o carro) |
| consentimento.vin.ajuda | (dentro do rótulo) |
| consentimento.gps.rotulo | Incluir a localização (GPS) |
| consentimento.gps.ajuda | (sem ajuda: o rótulo basta) |
| consentimento.mudar | Desmarcados, não saem do aparelho. Dá para mudar depois. |
| consentimento.retencao (2a) | Envios sem acesso por 12 meses são apagados. Você pode apagar tudo antes, em Minha conta. |
| consentimento.aceitar | Aceitar e continuar |
| consentimento.agora_nao | Agora não |
| consentimento.sem_aceitar | (sem texto: ver, baixar e apagar os dados ficam sempre disponíveis em Minha conta) |
| consentimento.itens | Lista de três: "O que você enviar fica na sua conta, para rever e compartilhar por link." / "Ao vivo: as leituras sobem enquanto você dirige e o servidor apaga em 48 horas. O VIN nunca vai." / "Um agente só lê se você criar um token para ele." |
| consentimento.recusado.enviar | Sem aceitar o termo, nada é enviado. |
| consentimento.recusado.token (4) | Sem aceitar o termo, não dá para gerar o token. |
| consentimento.recusado.ao_vivo (3) | Sem aceitar o termo, o ao vivo não liga. |
| consentimento.pendente | Falta aceitar o termo para enviar. Botão: "Ver o termo". |
| enviar.botao | Enviar para a nuvem |
| enviar.titulo | Enviar {nome} |
| enviar.explica | Uma cópia vai para a nuvem. O original continua neste aparelho. |
| enviar.tipo.log | Log de comunicação |
| enviar.tipo.trip | Viagem gravada |
| enviar.tipo.report | Relatório |
| enviar.limite.log | O log pode ter até 2.000 linhas. |
| enviar.limite.item | Este envio passa de 20 MB, o limite por item. Ele não pode ser enviado. |
| enviar.limite.conta | Você chegou ao limite da conta (200 envios ou 100 MB). Apague um envio antes de enviar outro. |
| enviar.muitos | Você enviou muitas coisas em pouco tempo. Espere um minuto e tente de novo. |
| enviado | Enviado. Você encontra em Meus envios. |
| meus.titulo | Meus envios |
| meus.vazio | Nenhum envio ainda. Em Viagens, abra uma viagem gravada e toque em "Enviar para a nuvem". Botão: "Ir para Viagens". |
| meus.status.enviado | Na nuvem |
| meus.status.fila | Aguardando envio |
| meus.status.erro | Não enviado |
| meus.compartilhar | Compartilhar |
| meus.apagar | Apagar envio |
| meus.apagar.confirma | Apagar {nome} da nuvem? Os links dele param de funcionar. Isso não pode ser desfeito. A cópia neste aparelho continua aqui. |
| meus.apagar.feito | Envio apagado da nuvem. |
| compartilhar.titulo | Compartilhar {nome} |
| compartilhar.validade | Link válido por |
| compartilhar.validade.1 | 1 dia |
| compartilhar.validade.7 | 7 dias |
| compartilhar.validade.30 | 30 dias |
| compartilhar.vin.rotulo | Mostrar o VIN no link |
| compartilhar.gps.rotulo | Mostrar a localização no link |
| compartilhar.escondidos | Por padrão, o VIN e a localização ficam escondidos no link. |
| compartilhar.criar | Criar link |
| compartilhar.copiar | Copiar link |
| compartilhar.aviso | Copie o link agora. Ele aparece só uma vez. Quem tiver o link vê o envio até a data escolhida ou até você revogar. |
| compartilhar.revogar | Revogar link |
| compartilhar.revogar.confirma | Revogar este link? Quem tiver o endereço não consegue mais abrir o envio. |
| compartilhar.revogar.feito | Link revogado. Ele não abre mais. |
| link.invalido.titulo | Este link não está disponível |
| link.invalido.texto | Ele pode ter vencido, ter sido revogado ou estar digitado errado. Peça um link novo para quem enviou. |
| link.carregando | Abrindo o envio |
| link.rodape | Esta página não aparece em buscadores. VIN e localização ficam escondidos, a não ser que quem enviou tenha liberado. |
| fila.titulo | Fila de envio |
| fila.vazia | A fila só aparece quando há algo esperando. |
| fila.aguardando | Aguardando conexão. Vai ser enviado quando o aparelho voltar a ficar online. |
| fila.tentando | Enviando |
| fila.proxima | Nova tentativa em {tempo}. |
| fila.falhou | Não foi possível enviar este item. Toque em "Tentar de novo" ou apague o envio. |
| fila.tentar | Tentar de novo |
| fila.recusado | O servidor recusou este item (tamanho ou formato). Não vamos tentar de novo sozinhos. Apague o envio e gere outro. |
| offline.banner | Sem conexão. Suas gravações continuam salvas neste aparelho. |
| offline.fila | Os envios ficam na fila e saem quando a conexão voltar. |
| erro.rede | Não conseguimos falar com o servidor. Verifique a conexão e tente de novo. |
| erro.sessao | Sua sessão venceu. Entre de novo para continuar enviando. |
| erro.servidor | Algo deu errado do nosso lado. Tente de novo daqui a pouco. |
| erro.limite_pedidos | Muitas ações seguidas. Espere um minuto. |
| baixar.titulo | Baixar meus dados |
| baixar.explica | O arquivo traz tudo que guardamos da sua conta: envios, consentimentos e links. |
| baixar.botao | Baixar arquivo |
| apagar.titulo | Apagar minha conta e meus dados |
| apagar.explica | Apagamos da nuvem seus envios, seus links, seu consentimento, suas sessões ao vivo, seus tokens e os dados da sua conta no app, e você sai. O seu e-mail de login pode continuar guardado no serviço de autenticação (Neon Auth). Isso não pode ser desfeito. As gravações deste aparelho continuam aqui. |
| apagar.botao | Apagar conta e dados |
| apagar.cancelar | Manter minha conta |
| apagar.feito | Seus dados foram apagados da nuvem e você saiu da conta. Os arquivos deste aparelho continuam aqui. |
| local.exportar (2b) | Exportar gravações |
| local.importar (2b) | Importar gravações |
| local.mudou_endereco (3) | Este endereço não guarda sua conta nem seus envios. Eles ficam no endereço principal: {endereço}. Para levar suas gravações daqui, use Exportar gravações. |
| ao_vivo.titulo (3) | Modo ao vivo |
| ao_vivo.explica (3) | Com o modo ao vivo ligado, o app envia para a nuvem, a cada poucos segundos, o que mudou no carro. Ele desliga sozinho quando a viagem termina. O histórico completo continua indo só no fim da viagem. |
| ao_vivo.exige_conta (3) | Para usar o modo ao vivo, entre na sua conta. Sem conta, ele não liga. |
| ao_vivo.consentimento (3) | Para o modo ao vivo, aceite a versão 2 do termo. O termo explica o que sai do aparelho e por quanto tempo fica guardado. |
| ao_vivo.ligar (3) | Ligar modo ao vivo |
| ao_vivo.desligar (3) | Desligar modo ao vivo |
| ao_vivo.ativo (3) | Ao vivo: enviando agora. Os valores aparecem na nuvem em poucos segundos. |
| ao_vivo.sem_rede (3) | Sem conexão. O app guarda o que é urgente neste aparelho e envia quando a conexão voltar. |
| ao_vivo.encerrado (3) | O modo ao vivo foi desligado. {motivo} |
| ao_vivo.motivo.fim_viagem (3) | A viagem terminou. |
| ao_vivo.motivo.usuario (3) | Você desligou. |
| ao_vivo.motivo.parado (3) | O aparelho ficou sem dados por um tempo. |
| ao_vivo.motivo.limite (3) | Chegou ao limite de 4 horas. Ligue de novo se quiser continuar. |
| ao_vivo.vin.aviso (3) | O VIN não entra no modo ao vivo. Ele só vai para a nuvem em envios, se você ligar a opção. |
| tokens.titulo (4) | Conectar agente (subtítulo: MCP · só leitura) |
| tokens.explica (4) | Um token deixa um agente, como o Claude Code, ler o seu carro. Ele só lê. Você escolhe a validade e pode revogar quando quiser. |
| tokens.criar (4) | Gerar token |
| tokens.nome.rotulo (4) | Nome |
| tokens.validade.rotulo (4) | Vale por |
| tokens.validade.7 (4) | 7 dias |
| tokens.validade.30 (4) | 30 dias |
| tokens.validade.90 (4) | 90 dias |
| tokens.gps.rotulo (4) | Permitir a localização (GPS) para este agente |
| tokens.gps.ajuda (4) | Desligado por padrão. Só tem efeito se você também aceitou a localização no termo. |
| tokens.limite (4) | Você já tem 5 tokens ativos. Revogue um antes de criar outro. |
| tokens.copiar (4) | Copiar (copia só o token). Segundo botão: Copiar comando |
| tokens.aviso (4) | Copie agora: aparece só uma vez. Trate como senha. |
| tokens.nao_liberado (4) | O ao vivo ainda não foi liberado para esta conta. |
| ao_vivo.faixa (3) | Botão "Ao vivo" no topo, com o estado ao lado: "Desligado", "Desligado, conecte o adaptador", "Ligando…", "Enviando", "Sem conexão, tentando", "Adaptador caiu, para em 2 min". |
| tokens.lista.ativo (4) | Válido até {data}. Último uso: {tempo}. |
| tokens.lista.nunca (4) | Ainda não foi usado. |
| tokens.lista.expirado (4) | Venceu em {data}. |
| tokens.lista.revogado (4) | Revogado em {data}. |
| tokens.revogar (4) | Revogar token |
| tokens.revogar.confirma (4) | Revogar o token "{nome}"? O agente que usa ele perde o acesso em até 1 minuto. Os envios não são apagados. |
| tokens.revogar.feito (4) | Token revogado. Ele não funciona mais. |
| tokens.aviso_seguranca (4) | Trate o token como uma senha. Não cole em e-mail, print ou conversa. |
| termo.v2.titulo (4) | Termo atualizado (versão 2) |
| termo.v2.explica (4) | O termo agora cobre o modo ao vivo e o acesso de agentes por token. Para enviar à nuvem ou ligar o modo ao vivo, aceite de novo. |
| termo.v2.aceitar (4) | Aceitar a versão 2 |
| termo.v2.recusar (4) | Agora não |
| erro.live_disabled (3) | O modo ao vivo não está disponível para a sua conta agora. Seus envios continuam funcionando. |
| erro.live_quota (3) | Você usou o tempo de modo ao vivo de hoje. Ele volta amanhã. |
| erro.gps_not_allowed (3) | A localização não está liberada no seu termo. Aceite o termo com localização para enviar. |
| erro.vin_not_allowed (3) | O VIN não pode ir para o modo ao vivo. Tire o VIN deste envio. |
